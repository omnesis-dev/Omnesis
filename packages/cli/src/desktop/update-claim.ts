// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  desktopRuntimeMayFollow,
  desktopSourceDevelopment,
  readCurrentDesktopMetadata,
  readDesktopActiveRuntime,
  writeDesktopActiveRuntime,
} from "./update-active.js";
import { withDesktopInstallLease } from "./bootstrap.js";
import { desktopRestoreBlocked } from "./restore-intent.js";
import {
  verifyDesktopRestoreActivation,
  type DesktopRestoreActivation,
} from "./restore-activation.js";
import { desktopRootIdentity, readDesktopRetirement, sameDesktopRoot } from "./retirement.js";
import { verifyDesktopUpdateSnapshot } from "./update-snapshot.js";
import {
  desktopRuntimeEpoch,
  desktopUpdateEpochDisposition,
  readDesktopUpdateState,
  writeDesktopUpdateState,
} from "./update-state.js";
import type { DesktopProfile } from "./environment.js";

/** Caller owns runtime-owner. Record the migration boundary BEFORE spawning code that can open stores. */
export async function claimDesktopUpdateEpoch(
  profile: DesktopProfile,
  signal: AbortSignal,
  epoch: string | null = desktopRuntimeEpoch(),
  restoreActivation?: DesktopRestoreActivation,
): Promise<boolean> {
  return withDesktopInstallLease(profile, signal, async () => {
    if (await readDesktopRetirement(profile)) return false;
    const restoring = await desktopRestoreBlocked(profile);
    if (restoring) {
      if (
        !restoreActivation ||
        restoreActivation.epoch !== epoch ||
        !(await verifyDesktopRestoreActivation(profile, restoreActivation, {
          mode: "pending",
          signal,
        }))
      )
        return false;
    }
    const claimRestore = () =>
      !restoring ||
      verifyDesktopRestoreActivation(profile, restoreActivation!, { mode: "claim", signal });
    const state = await readDesktopUpdateState(profile);
    const active = await readDesktopActiveRuntime(profile);
    if (!state) {
      if (active && !(await desktopRuntimeMayFollow(active, epoch))) return false;
      if (epoch === null)
        return active === null && desktopSourceDevelopment() && (await claimRestore());
      const current = await readCurrentDesktopMetadata();
      if (!(await claimRestore())) return false;
      await writeDesktopActiveRuntime(profile, epoch, current.productVersion);
      return true;
    }
    const admission = desktopUpdateEpochDisposition(state, epoch);
    if (admission === "block") return false;
    if (epoch === null) return false;
    const changingCandidate =
      epoch === state.candidateEpoch &&
      ["quiesced", "backed-up", "installer-opened", "candidate-started"].includes(state.phase);
    const restoringPrevious = epoch === state.oldEpoch && state.phase === "resumed";
    if (
      active &&
      active.epoch !== epoch &&
      !(changingCandidate && active.epoch === state.oldEpoch) &&
      !(restoringPrevious && active.epoch === state.candidateEpoch)
    )
      return false;
    if (admission === "allow") {
      if (!(await claimRestore())) return false;
      await writeDesktopActiveRuntime(
        profile,
        epoch,
        epoch === state.oldEpoch ? state.oldVersion : state.candidateVersion,
      );
      return true;
    }
    if (!sameDesktopRoot(await desktopRootIdentity(profile), state.root))
      throw new Error("The managed library folder changed before update activation");
    if (state.backup)
      await verifyDesktopUpdateSnapshot(profile, {
        operationId: state.operationId,
        manifestSha256: state.backup.manifestSha256,
        signal,
      });
    signal.throwIfAborted();
    if (!(await claimRestore())) return false;
    await writeDesktopUpdateState(profile, { ...state, phase: "candidate-started" });
    await writeDesktopActiveRuntime(profile, epoch, state.candidateVersion);
    return true;
  });
}
