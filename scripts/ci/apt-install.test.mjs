// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * a connection that never answers does), "slow" (prints a fetched package
 * every half second far past any limit, as a mirror that trickles data does,
 * so no connection timeout would end it) or "fail" (exits 100, as apt-get does
 * for a fetch it gave up on). Calls past the plan succeed. An install records
 * what apt was handed in `$APT_ARCHIVES_DIR` and "downloads" one package
 * there; autoclean removes the version the mirror no longer offers. The real
 * `timeout` enforces the limits, set to a second here.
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
case "$*" in
  *" install "*)
    if [ -n "\${APT_ARCHIVES_DIR:-}" ]; then
      ls "$APT_ARCHIVES_DIR" > "${dir}/handed"
      touch "$APT_ARCHIVES_DIR/fresh_2_amd64.deb"
    fi ;;
  *" autoclean"*) rm -f "$APT_ARCHIVES_DIR/superseded_1_amd64.deb" ;;
esac
case "$step" in
  stall) exec sleep 300 ;;
  slow) i=0; while [ $i -lt 600 ]; do i=$((i + 1)); echo "Get:$i http://mirror.invalid/ubuntu example/main amd64 package-$i [1497 kB]"; sleep 0.5; done ;;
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
  return { ...result, calls, dir, seconds: (Date.now() - started) / 1000 };
}

const verb = (call) =>
  call.includes(" update ") ? "update" : call.includes(" autoclean") ? "autoclean" : "install";

describe.skipIf(process.platform !== "linux")("apt-install.sh", () => {
  test("updates, then installs the packages, every call with a connection timeout", () => {
    const { status, calls } = run([]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install"]);
    for (const call of calls) {
      expect(call).toContain("Acquire::http::Timeout=30");
      expect(call).toContain("Acquire::https::Timeout=30");
      expect(call).toContain("Acquire::Languages=none");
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

  // The failure of #2492: the mirror kept sending data, so neither the
  // connection timeout nor a per-call limit ended the step in time for the
  // rest of the job.
  test("fails by name at its deadline when the mirror trickles data", () => {
    const { status, calls, stdout, stderr, seconds } = run(["ok", "slow"], {
      APT_UPDATE_SECONDS: "600",
      APT_INSTALL_SECONDS: "600",
      APT_DEADLINE_SECONDS: "4",
    });
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "install"]);
    expect(stdout).toContain("Get:3 http://mirror.invalid/ubuntu");
    expect(stderr).toContain("::warning::apt-get install did not finish within 4s.");
    expect(stderr).toContain(
      "::error::Installing libgtk-4-1 xvfb did not finish within 4s, the time this job allows for its packages (attempt 1 of 2).",
    );
    expect(stderr).toContain("archive.example.com");
    expect(seconds).toBeGreaterThanOrEqual(4);
    expect(seconds).toBeLessThan(10);
  });

  test("gives a retry only the time left before the deadline", () => {
    const { status, calls, stderr, seconds } = run(["stall", "stall"], {
      APT_UPDATE_SECONDS: "2",
      APT_INSTALL_SECONDS: "600",
      APT_DEADLINE_SECONDS: "3",
    });
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "update"]);
    expect(stderr).toContain("apt-get update did not finish within 2s.");
    expect(stderr).toContain("apt-get update did not finish within 1s.");
    expect(stderr).toContain("did not finish within 3s, the time this job allows");
    expect(seconds).toBeLessThan(10);
  });

  test("hands apt the kept packages and keeps what it has after installing", () => {
    const cache = mkdtempSync(join(tmpdir(), "omnesis-apt-cache-"));
    const archives = mkdtempSync(join(tmpdir(), "omnesis-apt-archives-"));
    dirs.push(cache, archives);
    for (const name of ["kept_1_amd64.deb", "superseded_1_amd64.deb"])
      writeFileSync(join(cache, name), "");
    const { status, calls, dir } = run([], {
      APT_ARCHIVE_CACHE: cache,
      APT_ARCHIVES_DIR: archives,
    });
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install", "autoclean"]);
    expect(readFileSync(join(dir, "handed"), "utf8").trim().split("\n")).toEqual([
      "kept_1_amd64.deb",
      "superseded_1_amd64.deb",
    ]);
    expect(readdirSync(cache).sort()).toEqual(["fresh_2_amd64.deb", "kept_1_amd64.deb"]);
  });

  test("keeps nothing when the install fails", () => {
    const cache = mkdtempSync(join(tmpdir(), "omnesis-apt-cache-"));
    const archives = mkdtempSync(join(tmpdir(), "omnesis-apt-archives-"));
    dirs.push(cache, archives);
    writeFileSync(join(cache, "kept_1_amd64.deb"), "");
    const { status, calls } = run(["fail", "fail"], {
      APT_ARCHIVE_CACHE: cache,
      APT_ARCHIVES_DIR: archives,
    });
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "update"]);
    expect(readdirSync(cache)).toEqual(["kept_1_amd64.deb"]);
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
