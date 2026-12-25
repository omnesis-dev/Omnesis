// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test as vitestTest, vi } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { DesktopUpdateController } from "./update-controller.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import { withDesktopInstallLease } from "./bootstrap.js";
import { desktopProfile } from "./environment.js";
import { DesktopInteractionBroker } from "./protocol.js";
import { claimDesktopUpdateEpoch } from "./update-claim.js";
import { writeDesktopActiveRuntime } from "./update-active.js";
import { readDesktopUpdateState, writeDesktopUpdateState } from "./update-state.js";
import { listRetainedDesktopSnapshots } from "./snapshot-retention.js";
import {
  finishDesktopUpdateSnapshot,
  finishDesktopUpdateRollback,
} from "./update-data-operation.js";
import type { DesktopUpdateMetadata } from "./update-plan.js";
import type { DesktopUpdateRelease } from "./update-release.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
function metadata(productVersion: string): DesktopUpdateMetadata {
  return {
    format: 1,
    bundleIdentifier: "dev.omnesis.desktop",
    handoffVersion: 2,
    productVersion,
    architecture: "arm64",
    compat: {
      productVersion,
      stores: {
        mainDb: {
          policy: "keyed-migrations",
          version: 4,
          migrations: { numberedHead: 225, head: null, count: 0 },
        },
        config: { policy: "in-place", version: 2 },
      },
      protocols: { ws: 3 },
    },
  };
}
async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-update-controller-")));
  homes.push(home);
  const profile = desktopProfile(home),
    signal = new AbortController().signal;
  await mkdir(profile.configDir, { recursive: true, mode: 0o700 });
  await mkdir(`${profile.configDir}.bootstrap`, { mode: 0o700 });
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
  await writeFile(
    join(profile.configDir, "desktop-install.json"),
    JSON.stringify({
      version: 1,
      owner: "omnesis-desktop",
      mode: "home",
      instance: profile.instance,
      secretService: profile.secretService,
      embedder: null,
      memoryLimitMb: 512,
      phase: "configured",
    }),
    { mode: 0o600 },
  );
  await writeFile(join(profile.configDir, "library.data"), "invented sealed data", { mode: 0o600 });
  await writeFile(join(profile.configDir, "omnesis.json"), "{}", { mode: 0o600 });
  const oldEpoch = "a".repeat(64),
    candidateEpoch = "b".repeat(64);
  await withDesktopInstallLease(profile, signal, () =>
    writeDesktopActiveRuntime(profile, oldEpoch, "1.2.2"),
  );
  let epoch = oldEpoch,
    current = metadata("1.2.2");
  const release = {
    version: "1.2.3",
    architecture: "arm64" as const,
    bytes: 1024,
    sha256: "c".repeat(64),
    url: "https://github.com/omnesis-dev/Omnesis/releases/download/v1.2.3/Omnesis-1.2.3-macos-arm64.dmg",
  };
  const receipt = {
    verified: true,
    receiptId: randomUUID(),
    metadata: metadata("1.2.3"),
    candidateEpoch,
    payloadBytes: 2048,
    applicationBytes: 3072,
    oldApplicationBytes: 4096,
  };
  const interactions: string[] = [];
  const stages: string[] = [];
  let rejectStage = false;
  let applicationVersion = "1.2.3";
  const broker = new DesktopInteractionBroker(async ({ interaction }) => {
    interactions.push(interaction.kind);
    if (interaction.kind === "desktopUpdateProgress" && typeof interaction.stage === "string")
      stages.push(interaction.stage);
    const value =
      interaction.kind === "desktopUpdateProgress"
        ? "continue"
        : interaction.kind === "verifyDesktopInstaller"
          ? receipt
          : interaction.kind === "verifyCurrentDesktopApplication"
            ? {
                ...receipt,
                metadata: metadata(applicationVersion),
                oldEpoch,
                previousMetadata: metadata("1.2.2"),
              }
            : interaction.kind.startsWith("stage")
              ? { ready: true }
              : { opened: true };
    if (rejectStage && interaction.kind.startsWith("stage")) broker.cancel(interaction.id);
    else broker.respond(interaction.id, value);
  });
  const operations = {
    dataOperation: (
      profile: ReturnType<typeof desktopProfile>,
      id: string,
      purpose: "update-snapshot" | "update-rollback",
      signal: AbortSignal,
    ) =>
      (purpose === "update-snapshot" ? finishDesktopUpdateSnapshot : finishDesktopUpdateRollback)(
        profile,
        id,
        signal,
        { authorize: () => {}, stop: async () => false },
      ),
    metadata: async () => current,
    epoch: () => epoch,
    discover: vi.fn(async () => release),
    observe: vi.fn(async () => ({
      mode: "home" as const,
      observed: { mainDbVersion: 4, configVersion: 2 },
      freeBytes: 1024 ** 3,
    })),
    download: vi.fn(
      async (
        _release: DesktopUpdateRelease,
        directory: string,
        _signal: AbortSignal,
        deps?: { progress?(bytes: number, total: number): void | Promise<void> },
      ) => {
        await deps?.progress?.(1024, 1024);
        const path = join(directory, `${release.sha256}.dmg`);
        await writeFile(path, "invented installer", { mode: 0o600 });
        return path;
      },
    ),
    closeTransport: vi.fn(async () => {}),
    startCurrent: vi.fn(async () => {}),
    ready: vi.fn(async () => ({ phase: "ready", encrypted: true })),
  };
  const controller = new DesktopUpdateController(profile, operations);
  return {
    profile,
    controller,
    operations,
    interactions,
    stages,
    receipt,
    broker,
    context: { signal, interactions: broker },
    oldEpoch,
    candidateEpoch,
    setCurrent: (version = "1.2.3") => {
      epoch = candidateEpoch;
      applicationVersion = version;
      current = metadata(version);
    },
    rejectStage: () => {
      rejectStage = true;
    },
  };
}

/** The background service starting the new runtime claims the library exactly as a real start does. */
function claimOnStart(f: Awaited<ReturnType<typeof fixture>>) {
  f.operations.startCurrent.mockImplementation(async () => {
    expect(await claimDesktopUpdateEpoch(f.profile, f.context.signal, f.candidateEpoch)).toBe(true);
  });
}

test("one action downloads, verifies, prepares and opens a release without a snapshot", async () => {
  const f = await fixture();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  expect(available.phase).toBe("available");
  const installed = await f.controller.handle(
    "updateApply",
    { confirmationId: available.confirmationId },
    f.context,
  );
  expect(installed.phase).toBe("installer-opened");
  expect(f.interactions.filter((kind) => kind !== "desktopUpdateProgress")).toEqual([
    "verifyDesktopInstaller",
    "stageDesktopInstaller",
    "openDesktopInstaller",
  ]);
  expect(f.stages).toEqual(["download", "download", "verify", "prepare", "pause", "switch"]);
  expect(await readDesktopUpdateState(f.profile)).toMatchObject({
    oldEpoch: f.oldEpoch,
    candidateEpoch: f.candidateEpoch,
    handoffVersion: 2,
    backup: null,
  });
  expect(f.operations.closeTransport).toHaveBeenCalledOnce();
  expect(f.operations.startCurrent).not.toHaveBeenCalled();
});

test("a declined native staging interaction never publishes an update intent", async () => {
  const f = await fixture();
  f.rejectStage();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  await expect(
    f.controller.handle("updateApply", { confirmationId: available.confirmationId }, f.context),
  ).rejects.toThrow();
  expect(await readDesktopUpdateState(f.profile)).toBeNull();
  expect(f.operations.closeTransport).not.toHaveBeenCalled();
});

test("a library held for the app in Applications says so, and one action finishes the update", async () => {
  const f = await fixture();
  f.setCurrent();
  claimOnStart(f);
  expect(await f.controller.handle("updateStatus", {}, f.context)).toMatchObject({
    phase: "application-replaced",
    currentVersion: "1.2.2",
    targetVersion: "1.2.3",
    message: expect.stringContaining("Omnesis was updated to 1.2.3"),
  });
  const finished = await f.controller.handle("updateApplyCurrent", {}, f.context);
  expect(finished).toMatchObject({ phase: "complete", targetVersion: "1.2.3", recovery: "none" });
  for (const command of ["updateResume", "updateRestore"] as const) {
    await expect(
      f.controller.handle(command, { confirmationId: finished.confirmationId }, f.context),
    ).rejects.toMatchObject({ code: "UPDATE_ROLLBACK_UNAVAILABLE" });
  }
  expect((await readDesktopUpdateState(f.profile))?.phase).toBe("complete");
  expect(f.interactions.filter((kind) => kind !== "desktopUpdateProgress")).toEqual([
    "verifyCurrentDesktopApplication",
    "stageCurrentDesktopApplication",
    "activateCurrentDesktopApplication",
  ]);
  expect(f.stages).toEqual(["verify", "prepare", "pause", "switch", "start", "finish"]);
  expect(f.operations.discover).not.toHaveBeenCalled();
  expect(f.operations.download).not.toHaveBeenCalled();
  // The old runtime's store versions were observed; no gateway was asked.
  expect(f.operations.observe).toHaveBeenNthCalledWith(
    1,
    f.profile,
    expect.objectContaining({ productVersion: "1.2.2" }),
    expect.anything(),
  );
  expect(await listRetainedDesktopSnapshots(f.profile)).toEqual([]);
  expect((await f.controller.handle("updateStatus", {}, f.context)).phase).toBe("complete");
});

test("checking a held library reports the installed replacement without discovering or changing anything", async () => {
  const f = await fixture();
  f.setCurrent();
  await expect(f.controller.handle("updateCheck", {}, f.context)).resolves.toMatchObject({
    phase: "application-replaced",
    currentVersion: "1.2.2",
    targetVersion: "1.2.3",
  });
  expect(f.operations.discover).not.toHaveBeenCalled();
  expect(f.operations.download).not.toHaveBeenCalled();
  expect(f.operations.observe).not.toHaveBeenCalled();
  expect(f.operations.closeTransport).not.toHaveBeenCalled();
  expect(f.interactions).toEqual([]);
  expect(await readDesktopUpdateState(f.profile)).toBeNull();
});

test("a held library whose new runtime is still starting is finished later, not failed", async () => {
  const f = await fixture();
  f.setCurrent();
  claimOnStart(f);
  f.operations.ready.mockResolvedValueOnce({ phase: "waiting", encrypted: true });
  const started = await f.controller.handle("updateApplyCurrent", {}, f.context);
  expect(started.phase).toBe("candidate-started");
  const completed = await f.controller.handle(
    "updateFinish",
    { confirmationId: started.confirmationId },
    f.context,
  );
  expect(completed.phase).toBe("complete");
});

test("a same-version app replacement needs an explicit switch without creating a recovery copy", async () => {
  const f = await fixture();
  f.setCurrent("1.2.2");
  const identity = join(f.profile.configDir, "desktop-install.json");
  const before = await readFile(identity);
  claimOnStart(f);
  expect(await f.controller.handle("updateStatus", {}, f.context)).toMatchObject({
    phase: "application-replaced",
    currentVersion: "1.2.2",
    targetVersion: "1.2.2",
    message: expect.stringContaining("different copy"),
  });
  expect(f.interactions).toEqual([]);
  expect(await f.controller.handle("updateApplyCurrent", {}, f.context)).toMatchObject({
    phase: "complete",
    currentVersion: "1.2.2",
  });
  expect(f.stages).toEqual(["verify", "prepare", "pause", "switch", "start", "finish"]);
  expect(await listRetainedDesktopSnapshots(f.profile)).toHaveLength(0);
  expect(await readFile(identity)).toEqual(before);
  expect(f.interactions).toContain("verifyCurrentDesktopApplication");
  expect(f.operations.download).not.toHaveBeenCalled();
});

test("a same-version app cannot take a released CLI profile", async () => {
  const f = await fixture();
  f.setCurrent("1.2.2");
  const other = join(f.profile.configDir, "headless-setup.json");
  const released = JSON.stringify({
    format: 1,
    role: "both",
    phase: "released",
    releasedVersion: "1.2.2",
    launcher: "/example/bin/omnesis",
    method: "brew",
  });
  await writeFile(other, released);
  await expect(f.controller.handle("updateApplyCurrent", {}, f.context)).rejects.toMatchObject({
    code: "UPDATE_FAILED",
  });
  expect(f.interactions).toEqual([]);
  expect(f.operations.observe).not.toHaveBeenCalled();
  expect(f.operations.closeTransport).not.toHaveBeenCalled();
  expect(await readDesktopUpdateState(f.profile)).toBeNull();
  expect(await readFile(other, "utf8")).toBe(released);
});

test("an older app in Applications is shown as such and never switched to", async () => {
  const f = await fixture();
  f.setCurrent("1.2.1");
  expect(await f.controller.handle("updateStatus", {}, f.context)).toMatchObject({
    phase: "application-older",
    currentVersion: "1.2.2",
    targetVersion: "1.2.1",
    message: new DesktopUpdateFailure("UPDATE_OLDER_APPLICATION").message,
  });
  await expect(f.controller.handle("updateApplyCurrent", {}, f.context)).rejects.toMatchObject({
    code: "UPDATE_OLDER_APPLICATION",
  });
  expect(f.interactions).toEqual([]);
  expect(f.operations.observe).not.toHaveBeenCalled();
  expect(await readDesktopUpdateState(f.profile)).toBeNull();
  expect(f.operations.closeTransport).not.toHaveBeenCalled();
});

test("an unexpected failure reaches the app as a fixed update message, never the generic one", async () => {
  const f = await fixture();
  f.setCurrent();
  f.operations.observe.mockRejectedValueOnce(new Error("invented internal detail"));
  const failure = await f.controller.handle("updateApplyCurrent", {}, f.context).catch((e) => e);
  expect(failure).toBeInstanceOf(DesktopUpdateFailure);
  expect(failure).toMatchObject({ code: "UPDATE_FAILED" });
  expect(failure.message).toContain("Omnesis couldn't finish this update step");
  expect(failure.message).not.toContain("invented internal detail");
  expect(await readDesktopUpdateState(f.profile)).toBeNull();
});

test("stale release confirmations and completing before candidate admission cannot mutate lifecycle", async () => {
  const f = await fixture();
  await expect(
    f.controller.handle("updateApply", { confirmationId: "f".repeat(64) }, f.context),
  ).rejects.toMatchObject({ code: "UPDATE_REVIEW_AGAIN" });
  expect(f.operations.download).not.toHaveBeenCalled();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  const opened = await f.controller.handle(
    "updateApply",
    { confirmationId: available.confirmationId },
    f.context,
  );
  await expect(
    f.controller.handle("updateFinish", { confirmationId: opened.confirmationId }, f.context),
  ).rejects.toMatchObject({ code: "UPDATE_REVIEW_AGAIN" });
  expect((await readDesktopUpdateState(f.profile))?.phase).toBe("installer-opened");
});

test("new discovery after a completed operation still offers the next release", async () => {
  const f = await fixture();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  await f.controller.handle("updateApply", { confirmationId: available.confirmationId }, f.context);
  const state = (await readDesktopUpdateState(f.profile))!;
  await withDesktopInstallLease(f.profile, f.context.signal, async () => {
    await writeDesktopUpdateState(f.profile, { ...state, phase: "complete" });
    await writeDesktopActiveRuntime(f.profile, f.candidateEpoch, "1.2.3");
  });
  f.setCurrent();
  const priorRelease = await f.operations.discover();
  f.operations.discover.mockResolvedValue({ ...priorRelease, version: "1.2.4" });
  expect((await f.controller.handle("updateCheck", {}, f.context)).phase).toBe("available");
});

test("a release finishes once the new app has claimed the library and proved it ready and protected", async () => {
  const f = await fixture();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  const installed = await f.controller.handle(
    "updateApply",
    { confirmationId: available.confirmationId },
    f.context,
  );
  expect(installed.phase).toBe("installer-opened");
  expect(await claimDesktopUpdateEpoch(f.profile, f.context.signal, f.candidateEpoch)).toBe(true);
  f.setCurrent();
  const status = await f.controller.handle("updateStatus", {}, f.context);
  expect(status.phase).toBe("candidate-started");
  f.operations.ready.mockResolvedValueOnce({ phase: "ready", encrypted: false });
  await expect(
    f.controller.handle("updateFinish", { confirmationId: status.confirmationId }, f.context),
  ).rejects.toMatchObject({ code: "UPDATE_NOT_READY" });
  const completed = await f.controller.handle(
    "updateFinish",
    { confirmationId: status.confirmationId },
    f.context,
  );
  expect(completed.phase).toBe("complete");
  expect(await listRetainedDesktopSnapshots(f.profile)).toEqual([]);
});

test("a source build or a library never started reports no application update instead of failing", async () => {
  const f = await fixture();
  const unpackaged = new DesktopUpdateController(f.profile, { ...f.operations, epoch: () => null });
  expect((await unpackaged.handle("updateStatus", {}, f.context)).phase).toBe("idle");
});

test("a manual replacement supersedes an interrupted verified download before collection pauses", async () => {
  const f = await fixture();
  const available = await f.controller.handle("updateCheck", {}, f.context);
  f.operations.closeTransport.mockRejectedValueOnce(new Error("interrupted before stop"));
  await expect(
    f.controller.handle("updateApply", { confirmationId: available.confirmationId }, f.context),
  ).rejects.toMatchObject({ code: "UPDATE_FAILED" });
  const verified = await f.controller.handle("updateStatus", {}, f.context);
  expect(verified.phase).toBe("verified");
  const restarted = new DesktopUpdateController(f.profile, f.operations);
  delete f.receipt.metadata.handoffVersion;
  await expect(
    restarted.handle("updateApply", { confirmationId: verified.confirmationId }, f.context),
  ).rejects.toMatchObject({ code: "UPDATE_HANDOFF_INCOMPATIBLE" });
  expect(f.operations.closeTransport).toHaveBeenCalledTimes(1);
  f.setCurrent();
  claimOnStart(f);
  expect((await restarted.handle("updateStatus", {}, f.context)).phase).toBe(
    "application-replaced",
  );
  expect((await restarted.handle("updateApplyCurrent", {}, f.context)).phase).toBe("complete");
  expect(await listRetainedDesktopSnapshots(f.profile)).toEqual([]);
});
