// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";
import { secretFileEncryptionRequired, storageEncryptionRequired } from "@omnesis/core";
import { z } from "zod";
import { readDesktopInstall } from "./bootstrap.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import { probeDesktopRemoteHealth } from "./remote-protection.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopUpdateMetadata } from "./update-plan.js";

const generation = z.number().int().nonnegative().max(1_000_000);
const remoteHealth = z.object({
  status: z.literal("ok"),
  storageProtection: z.object({ version: z.literal(1), atRest: z.literal("encrypted") }),
  compat: z.object({ schema: generation, ws: generation }),
});
const excluded = new Set([
  "models",
  "logs",
  "backups",
  "runtime-owner",
  "gateway-owner",
  "collector-owner",
]);

export interface DesktopUpdateObservation {
  mode: "home" | "joined";
  observed: { mainDbVersion: number; configVersion: number; remoteWsVersion?: number };
  backupBytes: number;
  freeBytes: number;
}

/**
 * What an update must know about the library before it backs it up and switches code.
 *
 * A home library is observed from durable state, never from a running gateway: an update is
 * prepared exactly when the library may be held for a new application whose runtime does not start
 * against it, so no gateway need be there to ask. `current` is the metadata of the runtime the
 * library last ran, which the caller binds to the active runtime record; that runtime cannot have
 * written a schema newer than its own, so its store versions bound everything on disk, and they are
 * the versions its gateway reports on `/health`. Protection is the predicate every managed start
 * requires: both encryption markers, without which a home runtime refuses to open the stores. A
 * connected Mac keeps no library, so it is observed through its home gateway, whose protocol the new
 * version must speak.
 */
export async function observeDesktopUpdate(
  profile: DesktopProfile,
  current: DesktopUpdateMetadata,
  signal: AbortSignal,
): Promise<DesktopUpdateObservation> {
  const install = await readDesktopInstall(profile);
  if (!install || install.phase !== "configured")
    throw new DesktopUpdateFailure("UPDATE_SETUP_REQUIRED");
  let remoteWsVersion: number | undefined;
  if (install.mode === "home") {
    if (
      !secretFileEncryptionRequired(profile.configDir) ||
      !storageEncryptionRequired(profile.configDir)
    )
      throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNPROTECTED");
  } else {
    let probed: unknown;
    try {
      probed = await probeDesktopRemoteHealth(profile, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw Object.assign(new DesktopUpdateFailure("UPDATE_HOME_UNREACHABLE"), { cause: error });
    }
    const live = remoteHealth.safeParse(probed);
    if (!live.success) throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNPROTECTED");
    remoteWsVersion = live.data.compat.ws;
  }
  const backupBytes = await measureLibrary(profile.configDir, signal);
  const filesystem = await statfs(profile.configDir, { bigint: true });
  const available = filesystem.bavail * filesystem.bsize;
  if (available < 0n || available > BigInt(Number.MAX_SAFE_INTEGER))
    throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNMEASURABLE");
  return {
    mode: install.mode,
    observed: {
      mainDbVersion: install.mode === "home" ? current.compat.stores.mainDb.version : 0,
      configVersion: current.compat.stores.config.version,
      ...(remoteWsVersion === undefined ? {} : { remoteWsVersion }),
    },
    backupBytes,
    freeBytes: Number(available),
  };
}

/** Bytes the recovery snapshot copies: the library without its rebuildable or owner folders. */
async function measureLibrary(root: string, signal: AbortSignal): Promise<number> {
  let bytes = 0;
  let entries = 0;
  async function visit(directory: string, top = false): Promise<void> {
    for (const name of await readdir(directory)) {
      signal.throwIfAborted();
      if (top && excluded.has(name)) continue;
      if (++entries > 200_000) throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNMEASURABLE");
      const path = join(directory, name),
        info = await lstat(path);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) await visit(path);
      else if (info.isFile()) bytes += info.size;
      else throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNMEASURABLE");
      if (!Number.isSafeInteger(bytes))
        throw new DesktopUpdateFailure("UPDATE_LIBRARY_UNMEASURABLE");
    }
  }
  await visit(root, true);
  return bytes;
}
