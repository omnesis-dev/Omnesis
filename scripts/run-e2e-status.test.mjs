// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal()),
  spawn,
}));
vi.mock("./lib/check-process.mjs", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    // Status publishing owns inert EventEmitter fixtures. Keep real child
    // supervision without sending a fake spawn into native Job preparation.
    // The command boundary's Windows ownership has its own real-process tests.
    runCheckCommand: (command, args, options) => actual.waitForChild(spawn(command, args, options)),
  };
});

let root;
let statusDir;
let statusPath;
let launcher;
let heartbeat;
let stderr;
let clearInterval;
let children;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "omnesis-e2e-status-test-"));
  // run-e2e computes its lock directory at import time. Each test owns a fresh
  // directory and module instance, never the host's actual E2E lane directory.
  vi.stubEnv("TMPDIR", root);
  vi.stubEnv("TMP", root);
  vi.stubEnv("TEMP", root);
  vi.resetModules();
  launcher = await import("./run-e2e.mjs");
  expect(launcher.E2E_HOST_LOCK_DIR).toBe(join(root, "omnesis-e2e-lane.lock.d"));
  statusDir = join(root, "sidecar");
  mkdirSync(statusDir);
  statusPath = join(statusDir, "status.json");
  children = [];
  spawn.mockReset();
  spawn.mockImplementation(() => {
    // No pid or spawnfile: the production supervisor cannot signal a real
    // process, while its child event subscription and settlement stay live.
    const child = new EventEmitter();
    children.push(child);
    return child;
  });
  stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback) => {
    heartbeat = callback;
    return 123;
  });
  clearInterval = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const readStatus = () => JSON.parse(readFileSync(statusPath, "utf8"));
// The five-phase lifecycle is a Linux host's: only Linux runs the container phases.
const start = (platform = "linux") =>
  launcher.runE2E(
    [],
    {
      OMNESIS_E2E_STATUS_FILE: statusPath,
      OMNESIS_CHECK_PROGRESS_FILE: join(root, "progress.json"),
      OMNESIS_E2E_WORKERS: "1",
    },
    { platform },
  );
async function spawned(count) {
  // Admission and phase transitions use promises without a real subprocess.
  for (let attempt = 0; attempt < 20 && children.length < count; attempt++) await Promise.resolve();
  expect(children).toHaveLength(count);
}
const tickets = () => readdirSync(launcher.E2E_HOST_LOCK_DIR);

describe("E2E lifecycle status artifact", () => {
  test.each(
    [0, 7].flatMap((initial) =>
      [0, 9].flatMap((account) =>
        [0, 11].flatMap((collector) =>
          [0, 13].map((gateway) => [initial, account, collector, gateway]),
        ),
      ),
    ),
  )(
    "persists five phases and first failure (initial=%i, account=%i, collector=%i, gateway=%i), then releases its ticket",
    async (firstExit, accountExit, releasedExit, gatewayExit) => {
      const result = start();
      await spawned(1);
      expect(readStatus()).toMatchObject({
        state: "running",
        phase: "independent E2E files",
        pid: process.pid,
      });
      expect(tickets()).toEqual([`${process.pid}.json`]);
      children[0].emit("exit", firstExit, null);
      await spawned(2);
      expect(readStatus()).toMatchObject({
        state: "running",
        phase: "resource-sensitive E2E files (serial)",
      });
      children[1].emit("exit", 0, null);
      await spawned(3);
      expect(readStatus()).toMatchObject({
        state: "running",
        phase: "isolated desktop account onboarding",
      });
      expect(tickets()).toEqual([`${process.pid}.json`]);
      expect(children[2].listenerCount("exit")).toBe(1);
      children[2].emit("exit", accountExit, null);
      await spawned(4);
      expect(readStatus()).toMatchObject({
        state: "running",
        phase: "isolated released collector compatibility",
      });
      expect(tickets()).toEqual([`${process.pid}.json`]);
      expect(children[3].listenerCount("exit")).toBe(1);
      children[3].emit("exit", releasedExit, null);
      await spawned(5);
      expect(readStatus()).toMatchObject({
        state: "running",
        phase: "isolated released gateway compatibility",
      });
      expect(tickets()).toEqual([`${process.pid}.json`]);
      expect(children[4].listenerCount("exit")).toBe(1);
      children[4].emit("exit", gatewayExit, null);
      const expectedExit = firstExit || accountExit || releasedExit || gatewayExit;
      await expect(result).resolves.toBe(expectedExit);
      expect(readStatus()).toMatchObject({
        state: expectedExit === 0 ? "passed" : "failed",
        exitCode: expectedExit,
      });
      expect(readStatus().finishedAt).toBeGreaterThanOrEqual(readStatus().startedAt);
      expect(tickets()).toEqual([]);
      expect(readdirSync(statusDir)).toEqual(["status.json"]);
      expect(clearInterval).toHaveBeenCalledWith(123);
    },
  );

  test("an unwritable heartbeat warns once and keeps supervising until all five children exit", async () => {
    const result = start();
    let settled = false;
    result.finally(() => {
      settled = true;
    });
    await spawned(1);
    rmSync(statusDir, { recursive: true });
    writeFileSync(statusDir, "parent path is now a file");
    expect(() => heartbeat()).not.toThrow();
    expect(() => heartbeat()).not.toThrow();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(children[0].listenerCount("exit")).toBe(1);
    expect(tickets()).toEqual([`${process.pid}.json`]);
    expect(
      stderr.mock.calls.filter(([line]) => line.includes("Cannot refresh E2E status")),
    ).toHaveLength(1);
    rmSync(statusDir);
    mkdirSync(statusDir);
    heartbeat();
    expect(readStatus().state).toBe("running");
    children[0].emit("exit", 0, null);
    await spawned(2);
    children[1].emit("exit", 0, null);
    await spawned(3);
    expect(settled).toBe(false);
    expect(readStatus()).toMatchObject({
      state: "running",
      phase: "isolated desktop account onboarding",
    });
    expect(tickets()).toEqual([`${process.pid}.json`]);
    children[2].emit("exit", 0, null);
    await spawned(4);
    expect(settled).toBe(false);
    expect(readStatus()).toMatchObject({
      state: "running",
      phase: "isolated released collector compatibility",
    });
    expect(tickets()).toEqual([`${process.pid}.json`]);
    expect(children[3].listenerCount("exit")).toBe(1);
    children[3].emit("exit", 0, null);
    await spawned(5);
    expect(settled).toBe(false);
    expect(readStatus()).toMatchObject({
      state: "running",
      phase: "isolated released gateway compatibility",
    });
    expect(tickets()).toEqual([`${process.pid}.json`]);
    expect(children[4].listenerCount("exit")).toBe(1);
    children[4].emit("exit", 0, null);
    await expect(result).resolves.toBe(0);
    expect(readStatus().state).toBe("passed");
    expect(tickets()).toEqual([]);
    expect(clearInterval).toHaveBeenCalledWith(123);
  });

  test.each(["win32", "darwin"])(
    "on %s the container phases are named as skipped and only host phases decide the result",
    async (platform) => {
      const result = start(platform);
      await spawned(1);
      children[0].emit("exit", 7, null);
      await spawned(2);
      children[1].emit("exit", 0, null);
      await expect(result).resolves.toBe(7);
      expect(children).toHaveLength(2);
      const skipped = stderr.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith("Skipping "));
      expect(skipped).toEqual([
        `Skipping isolated desktop account onboarding: requires linux, this host is ${platform}\n`,
        `Skipping isolated released collector compatibility: requires linux, this host is ${platform}\n`,
        `Skipping isolated released gateway compatibility: requires linux, this host is ${platform}\n`,
      ]);
      expect(readStatus()).toMatchObject({ state: "failed", exitCode: 7 });
      expect(tickets()).toEqual([]);
    },
  );
});
