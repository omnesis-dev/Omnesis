// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test as vitestTest, vi } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { desktopProfile } from "./environment.js";
import { desktopRootIdentity } from "./retirement.js";
import {
  writeDesktopUpdateState,
  readDesktopUpdateState,
  type DesktopUpdateState,
} from "./update-state.js";
import { desktopUpdateSnapshotPath } from "./update-snapshot.js";
import { desktopRestoreReserveBytes } from "./restore-capacity.js";
import { finishDesktopUpdateSnapshot } from "./update-data-operation.js";
import { desktopEpochMayStart } from "./update-admission.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-update-capacity-")));
  homes.push(home);
  const profile = desktopProfile(home),
    signal = new AbortController().signal;
  await mkdir(profile.configDir, { recursive: true, mode: 0o700 });
  await mkdir(`${profile.configDir}.bootstrap`, { mode: 0o700 });
  await writeFile(
    join(profile.configDir, "omnesis.json"),
    JSON.stringify({ gateway: { minFreeDiskMb: 7 } }),
    { mode: 0o600 },
  );
  await writeFile(join(profile.configDir, "omnesis.db"), "fictional encrypted fixture store", {
    mode: 0o600,
  });
  const state: DesktopUpdateState = {
    format: 1,
    owner: "omnesis-desktop",
    instance: profile.instance,
    secretService: profile.secretService,
    operationId: randomUUID(),
    handoffVersion: 2,
    phase: "stopping",
    mode: "home",
    oldEpoch: "a".repeat(64),
    candidateEpoch: "b".repeat(64),
    oldVersion: "1.0.0",
    candidateVersion: "1.0.1",
    artifactSha256: "c".repeat(64),
    root: (await desktopRootIdentity(profile))!,
    backup: null,
  };
  await writeDesktopUpdateState(profile, state);
  const reserve = await desktopRestoreReserveBytes(profile);
  const stop = vi.fn(async () => true);
  return { profile, state, signal, reserve, stop };
}

test("update host rechecks disk pressure after stopping the daemon", async () => {
  const f = await fixture();
  const available = vi.fn(async () => f.reserve - 1n);
  await expect(
    finishDesktopUpdateSnapshot(f.profile, f.state.operationId, f.signal, {
      authorize: () => {},
      stop: f.stop,
      available,
    }),
  ).rejects.toThrow("write reserve");
  expect(f.stop).toHaveBeenCalled();
  expect(available).toHaveBeenCalledWith(f.profile);
  expect(await readDesktopUpdateState(f.profile)).toEqual(f.state);
  expect(await desktopEpochMayStart(f.profile, f.state.oldEpoch)).toBe(false);
  await expect(
    realpath(desktopUpdateSnapshotPath(f.profile, f.state.operationId)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("only the configured write reserve is required, regardless of library growth", async () => {
  const f = await fixture();
  await writeFile(join(f.profile.configDir, "added-store"), Buffer.alloc(8192), { mode: 0o600 });
  expect(f.reserve).toBe(7n * 1024n * 1024n);
  const result = await finishDesktopUpdateSnapshot(f.profile, f.state.operationId, f.signal, {
    authorize: () => {},
    stop: f.stop,
    available: async () => f.reserve,
  });
  expect(result).toMatchObject({ phase: "quiesced", backup: null });
  await expect(
    realpath(desktopUpdateSnapshotPath(f.profile, f.state.operationId)),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

test("an interrupted legacy stop cannot silently switch to a snapshot-free handoff", async () => {
  const f = await fixture();
  delete f.state.handoffVersion;
  await writeDesktopUpdateState(f.profile, f.state);
  await expect(
    finishDesktopUpdateSnapshot(f.profile, f.state.operationId, f.signal, {
      authorize: () => {},
      stop: f.stop,
    }),
  ).rejects.toThrow("Resume");
  expect(f.stop).not.toHaveBeenCalled();
});

test("cancelled capacity measurement keeps the candidate fenced", async () => {
  const f = await fixture(),
    controller = new AbortController();
  await expect(
    finishDesktopUpdateSnapshot(f.profile, f.state.operationId, controller.signal, {
      authorize: () => {},
      stop: f.stop,
      available: async () => {
        controller.abort();
        return f.reserve;
      },
    }),
  ).rejects.toThrow();
  expect(await readDesktopUpdateState(f.profile)).toEqual(f.state);
});
