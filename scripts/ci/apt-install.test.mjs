// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const SCRIPT = join(import.meta.dirname, "apt-install.sh");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Run the script with fake `sudo` and `apt-get`. `plan` says what each
 * `apt-get` call does, in order: "ok", "stall" (sleeps far past any limit, as
 * a connection that never answers does) or "fail" (exits 100, as apt-get does
 * for a fetch it gave up on). Calls past the plan succeed. The real `timeout`
 * enforces the limits, set to a second here.
 */
function run(plan, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-apt-install-"));
  dirs.push(dir);
  writeFileSync(join(dir, "plan"), plan.join("\n") + "\n");
  const fakes = {
    sudo: `exec env "$@"`,
    "apt-get": `echo "$*" >> "${dir}/calls"
n=$(wc -l < "${dir}/calls")
step=$(sed -n "\${n}p" "${dir}/plan")
case "$step" in
  stall) exec sleep 300 ;;
  fail) echo "E: Failed to fetch http://mirror.invalid/ubuntu/dists/example/InRelease" >&2; exit 100 ;;
esac`,
    "apt-cache": `echo " 500 http://archive.example.com/ubuntu example/main amd64 Packages"`,
  };
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  const started = Date.now();
  const result = spawnSync("bash", [SCRIPT, "libgtk-4-1", "xvfb"], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      APT_UPDATE_SECONDS: "1",
      APT_INSTALL_SECONDS: "1",
      ...env,
    },
  });
  const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  return { ...result, calls, seconds: (Date.now() - started) / 1000 };
}

const verb = (call) => (call.includes(" update ") ? "update" : "install");

describe.skipIf(process.platform !== "linux")("apt-install.sh", () => {
  test("updates, then installs the packages, every call with a connection timeout", () => {
    const { status, calls } = run([]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install"]);
    for (const call of calls) {
      expect(call).toContain("Acquire::http::Timeout=30");
      expect(call).toContain("Acquire::https::Timeout=30");
    }
    expect(calls[1]).toMatch(/install -y --no-install-recommends libgtk-4-1 xvfb$/u);
  });

  test("ends an update that stalls and tries once more", () => {
    const { status, calls, stderr, seconds } = run(["stall"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "update", "install"]);
    expect(stderr).toContain("apt-get update did not finish within 1s.");
    expect(seconds).toBeLessThan(20);
  });

  test("ends an install that stalls and tries the whole attempt again", () => {
    const { status, calls, stderr } = run(["ok", "stall"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install", "update", "install"]);
    expect(stderr).toContain("apt-get install did not finish within 1s.");
  });

  test("retries a call that fails", () => {
    const { status, calls } = run(["fail"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "update", "install"]);
  });

  test("fails within its bounds, naming the failure, when every attempt stalls", () => {
    const { status, calls, stderr, seconds } = run(["stall", "stall"]);
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "update"]);
    expect(stderr).toContain("::error::Installing libgtk-4-1 xvfb failed 2 times");
    expect(stderr).toContain("archive.example.com");
    expect(seconds).toBeLessThan(20);
  });
});

// The Linux desktop lanes install through it; a bare apt-get there can stall
// until the job's limit again (#2426).
test("the Linux desktop workflow calls apt-get only through apt-install.sh", () => {
  const { jobs } = parse(
    readFileSync(join(root, ".github", "workflows", "linux-desktop.yml"), "utf8"),
  );
  const runs = Object.values(jobs).flatMap(({ steps }) => steps.map(({ run }) => run ?? ""));
  expect(runs.filter((run) => run.includes("scripts/ci/apt-install.sh")).length).toBe(4);
  for (const run of runs) expect(run).not.toMatch(/\bapt-get\b/u);
});
