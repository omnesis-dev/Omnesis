// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const SCRIPT = join(import.meta.dirname, "hang-watch.sh");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function watch(seconds, ...command) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-hang-watch-"));
  dirs.push(dir);
  command = command.map((part) => part.replaceAll("$DIR", dir));
  const folder = join(dir, "hang");
  const started = Date.now();
  const result = spawnSync("bash", [SCRIPT, String(seconds), folder, ...command], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return { ...result, dir, folder, seconds: (Date.now() - started) / 1000 };
}

describe.skipIf(process.platform !== "linux")("hang-watch.sh", () => {
  test("passes on the status of a command that ends in time", () => {
    const { status, stdout } = watch(30, "sh", "-c", "echo played; exit 3");
    expect(status).toBe(3);
    expect(stdout).toBe("played\n");
  });

  test("records a hung command's processes and Node stacks, then ends it", () => {
    // A runner waiting on an application that never answers, with a child of its own.
    const { status, stdout, dir, folder, seconds } = watch(
      2,
      process.execPath,
      "-e",
      "const { pid } = require('node:child_process').spawn('sleep', ['300'], { stdio: 'inherit' }); require('node:fs').writeFileSync('$DIR/child', String(pid)); setInterval(() => {}, 1000)",
    );
    expect(status).toBe(124);
    expect(stdout).toContain("is still running after 2s");
    expect(seconds).toBeLessThan(30);
    expect(readFileSync(join(folder, "processes.txt"), "utf8")).toContain("sleep 300");
    const reports = readdirSync(folder).filter((name) => /^report\..*\.json$/u.test(name));
    expect(reports).toHaveLength(1);
    const report = JSON.parse(readFileSync(join(folder, reports[0]), "utf8"));
    expect(report.javascriptStack).toBeDefined();
    // Ending the command's group reaches what it started (a zombie awaiting its reaper is gone too).
    const stat = `/proc/${readFileSync(join(dir, "child"), "utf8")}/stat`;
    expect(existsSync(stat) && !/\) Z /u.test(readFileSync(stat, "utf8"))).toBe(false);
    expect(existsSync(join(folder, "screen.png"))).toBe(false);
  });
});

// A hung journey step must end before the step's and the job's limits, so the
// upload after it runs and keeps what the watch recorded (#2427).
test("every Linux desktop journey step is watched below its limits and uploaded after", () => {
  const { jobs } = parse(
    readFileSync(join(root, ".github", "workflows", "linux-desktop.yml"), "utf8"),
  );
  const watched = Object.entries(jobs).flatMap(([name, job]) =>
    job.steps
      .map((step, index) => ({ name, job, step, index }))
      .filter(({ step }) => step.run?.includes("journeys/local.sh")),
  );
  expect(watched.map(({ name }) => name)).toEqual(["application", "roles", "every-window"]);
  for (const { job, step, index } of watched) {
    const [, seconds, folder] = /scripts\/ci\/hang-watch\.sh (\d+) "([^"]+)"/u.exec(step.run) ?? [];
    expect(seconds, step.name).toBeDefined();
    // Recording takes at most about five minutes.
    expect(Number(seconds) / 60 + 5).toBeLessThanOrEqual(step["timeout-minutes"]);
    expect(step["timeout-minutes"]).toBeLessThan(job["timeout-minutes"]);
    const upload = job.steps
      .slice(index + 1)
      .find(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.if, step.name).toMatch(/^\$\{\{ (!cancelled\(\)|always\(\)) \}\}$/u);
    expect(folder.startsWith(upload.with.path.replace("${{ runner.temp }}", "$RUNNER_TEMP"))).toBe(
      true,
    );
  }
});
