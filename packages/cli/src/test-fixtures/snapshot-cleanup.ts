// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withDesktopInstallLease } from "../desktop/bootstrap.js";
import { desktopProfile } from "../desktop/environment.js";
import { desktopRootIdentity } from "../desktop/retirement.js";
import { acquireDesktopRuntimeLeases } from "../desktop/runtime-leases.js";
import { registerVerifiedDesktopSnapshot } from "../desktop/snapshot-retention.js";
import { prepareDesktopSnapshotCleanupLocked } from "../desktop/snapshot-retention-prepare.js";
import { desktopSnapshotCleanupBinding } from "../desktop/snapshot-retention-request.js";
import { writeDesktopActiveRuntime } from "../desktop/update-active.js";
import { createDesktopUpdateSnapshot } from "../desktop/update-snapshot.js";
import { writeDesktopUpdateState, type DesktopUpdateState } from "../desktop/update-state.js";

const homes: string[] = [];
const signal = () => new AbortController().signal;

export async function removeSnapshotCleanupFixtures(): Promise<void> {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
}

/** A library with two verified recovery copies, the older of which was reviewed for removal. */
export async function snapshotCleanupFixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-snapshot-cleanup-")));
  homes.push(home);
  const profile = desktopProfile(home);
  await mkdir(profile.configDir, { recursive: true, mode: 0o700 });
  await withDesktopInstallLease(profile, signal(), async () => {});
  await mkdir(`${profile.configDir}.bootstrap`, { recursive: true, mode: 0o700 });
  await writeFile(
    join(`${profile.configDir}.bootstrap`, "process-authority.json"),
    JSON.stringify({
      version: 3,
      owner: "omnesis-desktop",
      instance: profile.instance,
      secretService: profile.secretService,
    }),
    { mode: 0o600 },
  );
  const root = (await desktopRootIdentity(profile))!,
    states: DesktopUpdateState[] = [];
  for (let index = 0; index < 2; index++) {
    const operationId = randomUUID(),
      leases = await acquireDesktopRuntimeLeases(profile, { expectedRoot: root, signal: signal() });
    let backup;
    try {
      backup = await createDesktopUpdateSnapshot(profile, {
        operationId,
        leases,
        signal: signal(),
      });
    } finally {
      leases.release();
    }
    const state: DesktopUpdateState = {
      format: 1,
      owner: "omnesis-desktop",
      instance: profile.instance,
      secretService: profile.secretService,
      operationId,
      phase: "resumed",
      mode: "home",
      oldEpoch: "a".repeat(64),
      candidateEpoch: "b".repeat(64),
      oldVersion: "1.2.2",
      candidateVersion: "1.2.3",
      artifactSha256: "c".repeat(64),
      root,
      backup,
    };
    await withDesktopInstallLease(profile, signal(), async () => {
      await writeDesktopUpdateState(profile, state);
      await writeDesktopActiveRuntime(profile, state.oldEpoch, state.oldVersion);
      await registerVerifiedDesktopSnapshot(profile, state, signal());
    });
    states.push(state);
  }
  const selected = states[0]!,
    epoch = states[1]!.oldEpoch;
  const plan = await withDesktopInstallLease(profile, signal(), () =>
    prepareDesktopSnapshotCleanupLocked(
      profile,
      { snapshotId: selected.operationId, currentEpoch: epoch },
      signal(),
    ),
  );
  const request = {
    version: 1 as const,
    profile,
    snapshotId: selected.operationId,
    expectedBinding: desktopSnapshotCleanupBinding(profile, plan),
  };
  return { profile, request, epoch, selected };
}
