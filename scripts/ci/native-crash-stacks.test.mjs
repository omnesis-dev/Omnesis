// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const SCRIPT = join(root, "scripts", "ci", "native-crash-stacks.sh");
const ci = parse(readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8"));

// A spawned gateway that dies by a signal inside a native addon leaves only its
// core file behind, and only when the lane that started it allowed one.
describe("E2E lanes keep the native stacks of crashed processes", () => {
  for (const [job, lane] of [
    ["e2e", "lane [linux-e2e]"],
    ["e2e-embedder", "lane [embedder-e2e]"],
  ]) {
    test(job, () => {
      const steps = ci.jobs[job].steps;
      const at = (predicate) => steps.findIndex(predicate);
      const enable = at((step) => step.run === "scripts/ci/native-crash-stacks.sh enable");
      const run = at((step) => step.name === lane);
      const report = at((step) => step.run === "scripts/ci/native-crash-stacks.sh report");
      expect(enable).toBeGreaterThan(-1);
      expect(enable).toBeLessThan(run);
      // The limit is per process tree: it must be raised in the lane's own shell.
      expect(steps[run].run.trimStart().startsWith("ulimit -c unlimited\n")).toBe(true);
      expect(report).toBeGreaterThan(run);
      // A crash fails the lane, and that is when the stack matters.
      expect(steps[report].if).toBe("${{ always() }}");
    });
  }
});

describe("native-crash-stacks.sh", () => {
  test("report says so when no process crashed", () => {
    const temp = mkdtempSync(join(tmpdir(), "native-crash-stacks-"));
    try {
      const result = spawnSync("bash", [SCRIPT, "report"], {
        env: { ...process.env, RUNNER_TEMP: temp },
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
      expect(result.stdout.trim()).toBe("No process in this job left a native core dump.");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("refuses an unknown command", () => {
    const result = spawnSync("bash", [SCRIPT, "nonsense"], {
      env: { ...process.env, RUNNER_TEMP: tmpdir() },
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});
