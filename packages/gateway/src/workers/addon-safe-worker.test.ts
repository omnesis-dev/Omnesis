// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Stopping a thread while it loads `better-sqlite3` aborts the whole process
// (`FATAL ERROR: Error::New napi_get_last_error_info`), so every case runs in a
// child process and reads how it ended. See `AddonSafeWorker` in
// `@omnesis/core`.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSubprocessEntry } from "@omnesis/core";

const child = resolveSubprocessEntry("../testing/addon-load-stop-child.ts", import.meta.url);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(how: string, arg: string, worker: "safe" | "plain" = "safe") {
  const result = spawnSync(child.command, [...child.args, how, arg], {
    encoding: "utf8",
    env: { ...process.env, ADDON_LOAD_STOP_WORKER: worker },
    timeout: 60_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function marker(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-addon-stop-"));
  dirs.push(dir);
  return join(dir, "loaded");
}

describe("AddonSafeWorker", () => {
  it("terminates threads at any moment of their first database open without aborting", () => {
    const result = run("terminate", "40");
    expect(result.stderr).not.toContain("FATAL ERROR");
    expect(result).toMatchObject({ status: 0, signal: null, stdout: "stopped" });
  }, 60_000);

  // With a load held open, a stop requested during it must wait for the load
  // to finish: the marker written once the addon has loaded proves the order.
  // A plain Worker is stopped inside the held load instead, which shows each
  // case does stop the thread during a load.
  for (const how of ["hold-terminate", "hold-exit", "hold-end"]) {
    it(`lets a load finish before stopping its thread (${how})`, () => {
      const loaded = marker();
      const result = run(how, loaded);
      expect(result).toMatchObject({ status: 0, signal: null, stdout: "stopped" });
      expect(existsSync(loaded)).toBe(true);

      const unguarded = marker();
      expect(run(how, unguarded, "plain")).toMatchObject({ status: 0, stdout: "stopped" });
      expect(existsSync(unguarded)).toBe(false);
    }, 60_000);
  }
});
