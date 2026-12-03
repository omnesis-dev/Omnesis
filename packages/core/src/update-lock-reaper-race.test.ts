// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Replays, in one process, the interleavings two concurrent update-lock
// contenders can produce. Hooks on `lstatSync` and `writeFileSync` play the
// other contender: each acts on the lock directory at the exact filesystem call
// where the other process's step lands.

import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

type Hook = (target: string, real: () => unknown) => unknown;
const hooks: { lstat: Hook | null; write: Hook | null } = { lstat: null, write: null };

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) =>
      hooks.lstat
        ? hooks.lstat(String(args[0]), () => actual.lstatSync(...args))
        : actual.lstatSync(...args),
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) =>
      hooks.write
        ? hooks.write(String(args[0]), () => actual.writeFileSync(...args))
        : actual.writeFileSync(...args),
  };
});
import { acquireUpdateLock, UpdateLockBusyError } from "./update-lock.js";

let configDir: string;
let lockDir: string;
beforeEach(() => {
  configDir = fs.mkdtempSync(join(tmpdir(), "update-lock-reaper-race-"));
  lockDir = join(configDir, "update.lock");
});
afterEach(() => {
  hooks.lstat = null;
  hooks.write = null;
  fs.rmSync(configDir, { recursive: true, force: true });
});

function owner(id: string, pid: number, updatedAt: string): string {
  return `${JSON.stringify({
    version: 1,
    id,
    owner: id,
    pid,
    processStart: null,
    startedAt: updatedAt,
    updatedAt,
    currentStep: "applying",
  })}\n`;
}

describe("update lock contenders", () => {
  test("a reaper that finds the stale lock already replaced leaves the successor alone", () => {
    fs.mkdirSync(lockDir);
    fs.writeFileSync(
      join(lockDir, "owner.json"),
      owner("dead-owner", 2_147_483_647, "2026-01-01T00:00:00.000Z"),
    );
    // The other reaper retires the dead lock just before this process looks at
    // it, then creates its own lock directory and has not yet written its owner
    // file when this process looks again.
    const watched = new Set([resolve(lockDir), resolve(lockDir, "owner.json")]);
    const steps: string[] = [];
    hooks.lstat = (target, real) => {
      if (!watched.has(resolve(target))) return real();
      if (steps.length === 0) {
        steps.push("retired by the other reaper");
        fs.renameSync(lockDir, `${lockDir}.other-reaper`);
      } else if (steps.length === 1) {
        try {
          return real();
        } finally {
          steps.push("replaced by the successor");
          fs.mkdirSync(lockDir);
          fs.writeFileSync(join(lockDir, "successor"), "");
        }
      }
      return real();
    };

    expect(() => acquireUpdateLock(configDir, { owner: "late reaper" })).toThrow(
      UpdateLockBusyError,
    );
    expect(steps).toEqual(["retired by the other reaper", "replaced by the successor"]);
    expect(fs.existsSync(join(lockDir, "successor"))).toBe(true);
  });

  test("an acquirer whose new lock is replaced before it holds the guard writes nothing into the successor", () => {
    // Between this process creating the lock directory and taking its claim
    // guard, another process retires that directory and creates and owns its own.
    const successor = owner("successor", process.pid, new Date().toISOString());
    const steps: string[] = [];
    hooks.write = (target, real) => {
      if (steps.length === 0 && resolve(target).startsWith(resolve(lockDir, ".claim-"))) {
        steps.push("replaced by the successor");
        fs.renameSync(lockDir, `${lockDir}.other-reaper`);
        fs.mkdirSync(lockDir);
        hooks.write = null;
        fs.writeFileSync(join(lockDir, "owner.json"), successor);
      }
      return real();
    };

    expect(() => acquireUpdateLock(configDir, { owner: "first acquirer" })).toThrow(
      UpdateLockBusyError,
    );
    expect(steps).toEqual(["replaced by the successor"]);
    expect(fs.readFileSync(join(lockDir, "owner.json"), "utf8")).toBe(successor);
  });
});
