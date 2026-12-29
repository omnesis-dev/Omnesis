// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { desktopPlatform, desktopText } from "./platform/index.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import type { DesktopInstall } from "./bootstrap.js";
import type { DesktopState } from "./coordinator.js";
import type { CoordinatorDependencies } from "./coordinator-runtime.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopRetirement } from "./retirement.js";

type Operations = Pick<
  CoordinatorDependencies,
  | "readRetirement"
  | "readInstall"
  | "resumeRetirement"
  | "updateBlocked"
  | "restoreBlocked"
  | "runtimeReplaced"
>;

export async function readDesktopLifecycleBlock(
  profile: DesktopProfile,
  operations: Operations,
  close: () => Promise<void>,
): Promise<DesktopState | null> {
  const record = await operations.readRetirement(profile);
  if (record) {
    await close();
    return retiredState(record, await recorded(profile, operations));
  }
  if (await operations.updateBlocked(profile)) {
    await close();
    if (await operations.restoreBlocked(profile))
      return {
        phase: "waiting",
        pending: "restore",
        message: "Finish restoring your backup before starting this library.",
      };
    return desktopPlatform.codeOwner === "installer" && operations.runtimeReplaced()
      ? {
          phase: "waiting",
          pending: "relaunch",
          message: new DesktopUpdateFailure("UPDATE_RELAUNCH").message,
        }
      : {
          phase: "waiting",
          pending: "update",
          message:
            desktopPlatform.codeOwner === "installer"
              ? new DesktopUpdateFailure("UPDATE_OLDER_APPLICATION").message
              : "Finish updating Omnesis before starting this library.",
        };
  }
  return null;
}

export async function resumeKeptDesktopLibrary(
  profile: DesktopProfile,
  options: { signal: AbortSignal; expectedMode?: "home" | "joined" },
  operations: Operations,
  close: () => Promise<void>,
): Promise<DesktopState | null> {
  if (await operations.updateBlocked(profile))
    return readDesktopLifecycleBlock(profile, operations, close);
  const retirement = await operations.readRetirement(profile);
  if (!retirement) return null;
  if (retirement.mode !== "keep-data" || retirement.phase !== "complete")
    return retiredState(retirement, await recorded(profile, operations));
  if (
    options.expectedMode &&
    (await operations.readInstall(profile))?.mode !== options.expectedMode
  )
    return {
      phase: "error",
      retired: true,
      retirement: { mode: retirement.mode, phase: retirement.phase },
      message: "This library already has a home. Reconnect using its existing role.",
    };
  await operations.resumeRetirement(profile, options.signal);
  options.signal.throwIfAborted();
  return null;
}

/** What is still recorded of a removed installation. An erase leaves nothing, or something unreadable. */
const recorded = (profile: DesktopProfile, operations: Operations) =>
  operations.readInstall(profile).catch(() => null);

function retiredState(record: DesktopRetirement, install: DesktopInstall | null): DesktopState {
  let message = "Removal has not finished. Finish removing Omnesis before starting it again.";
  if (record.phase === "keyCleanupPending")
    message = desktopText(
      "Your local data was erased, but its Keychain cleanup still needs attention. Finish removal before starting Omnesis again.",
    );
  else if (record.phase === "complete")
    message =
      record.mode === "keep-data"
        ? desktopText(
            "Omnesis has stopped on this Mac. Your encrypted library was kept. Choose Look again to use it again.",
          )
        : "Your local Omnesis data and its protection key have been removed. You can now remove the app.";
  return {
    phase: "waiting",
    ...(install ? { mode: install.mode } : {}),
    retired: true,
    retirement: { mode: record.mode, phase: record.phase },
    message,
  };
}

/** Only a content-free allowlisted remote code becomes native remediation text. */
export function desktopStorageProtectionFailure(error: unknown): DesktopState | null {
  if (
    !(error instanceof Error) ||
    !("code" in error) ||
    error.code !== "STORAGE_PROTECTION_REQUIRED"
  )
    return null;
  return {
    phase: "error",
    mode: "joined",
    encrypted: false,
    message: desktopText(
      "The library on the computer that keeps it isn't encrypted. Turn on encrypted storage there, then connect this Mac.",
    ),
  };
}
