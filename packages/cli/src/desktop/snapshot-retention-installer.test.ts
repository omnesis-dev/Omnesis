// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { access, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// The system is chosen when the modules below load.
vi.hoisted(() => {
  process.env.OMNESIS_DESKTOP_TEST_PLATFORM = "linux";
});
const installed = "d".repeat(64);
vi.mock("./update-state.js", async (original) => ({
  ...(await original<typeof import("./update-state.js")>()),
  desktopRuntimeEpoch: () => installed,
}));
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import {
  removeSnapshotCleanupFixtures,
  snapshotCleanupFixture,
} from "../test-fixtures/snapshot-cleanup.js";
import { withDesktopInstallLease } from "./bootstrap.js";
import { cancelDesktopSnapshotCleanup } from "./snapshot-retention.js";
import { finishDesktopSnapshotCleanup } from "./snapshot-retention-delete.js";
import { runDesktopSnapshotGcPhaseOne } from "./snapshot-retention-phase-one.js";
import {
  prepareDesktopSnapshotCleanupLocked,
  stageDesktopSnapshotCleanupLocked,
} from "./snapshot-retention-prepare.js";
import { readDesktopSnapshotRetention } from "./snapshot-retention-record.js";
import { writeDesktopActiveRuntime } from "./update-active.js";
import { desktopUpdateSnapshotPath } from "./update-snapshot.js";

const signal = () => new AbortController().signal;
afterEach(removeSnapshotCleanupFixtures);

/** A cleanup the owner confirmed, stopped before (`planned`) or while it deleted the copy. */
async function interrupted(phase: "planned" | "deleting") {
  const { profile, epoch, selected } = await snapshotCleanupFixture();
  // Where an installer owns the code there is no journal of an update that replaced it.
  await rm(join(`${profile.configDir}.bootstrap`, "update.json"));
  const operationId = randomUUID();
  await withDesktopInstallLease(profile, signal(), async () => {
    const plan = await prepareDesktopSnapshotCleanupLocked(
      profile,
      { snapshotId: selected.operationId, currentEpoch: epoch },
      signal(),
    );
    plan.receipt.operationId = operationId;
    await stageDesktopSnapshotCleanupLocked(profile, plan, signal());
    if (phase === "deleting")
      await expect(
        finishDesktopSnapshotCleanup(profile, operationId, signal(), {
          assert: () => {},
          remove: async () => {
            throw new Error("invented interruption");
          },
        }),
      ).rejects.toThrow();
  });
  expect((await readDesktopSnapshotRetention(profile))?.pending?.phase).toBe(phase);
  return { profile, operationId, copy: desktopUpdateSnapshotPath(profile, selected.operationId) };
}

describe.runIf(desktopRuntimeHost)("a cleanup where an installer owns the code", () => {
  it("can be cancelled, with no native reservation to release", async () => {
    const { profile, operationId, copy } = await interrupted("planned");
    await expect(cancelDesktopSnapshotCleanup(profile, operationId, signal())).resolves.toEqual({
      cancelled: true,
    });
    expect((await readDesktopSnapshotRetention(profile))?.pending).toBeNull();
    await expect(access(copy)).resolves.toBeUndefined();
  });

  it.each(["planned", "deleting"] as const)(
    "is finished by newer code when it was %s",
    async (phase) => {
      const { profile, operationId, copy } = await interrupted(phase);
      await withDesktopInstallLease(profile, signal(), () =>
        writeDesktopActiveRuntime(profile, installed, "1.2.4"),
      );
      await runDesktopSnapshotGcPhaseOne(
        operationId,
        { version: 1, profile, retry: true },
        signal(),
        { ready: () => Promise.resolve() },
      );
      expect((await readDesktopSnapshotRetention(profile))?.pending).toBeNull();
      await expect(access(copy)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});
