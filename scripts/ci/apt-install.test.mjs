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
 * `apt-get` call does, in order: "ok", "stall" (never finishes, as a
 * connection that never answers does), "slow" (prints a fetched package every
 * half second and never finishes, as a mirror that trickles data does, so no
 * connection timeout would end it) or "fail" (exits 100, as apt-get does for a
 * fetch it gave up on). Calls past the plan succeed. An install records what
 * apt was handed in `$APT_ARCHIVES_DIR` and "downloads" one package there;
 * autoclean removes the version the mirror no longer offers.
 *
 * By default the real `timeout` enforces the limits, set to a second here, and
 * the deadline is far enough away never to be reached. With `clock: true` the
 * script runs on a fake clock instead: `date` reads it, an "ok:N" step takes N
 * seconds of it, and a fake `timeout` records each call's limit in `limits`
 * and advances the clock by the time the call took or by its limit, ending it
 * at once. What the deadline leaves each call is then exact, whatever the
 * runner's speed.
 */
function run(plan, env = {}, { clock = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-apt-install-"));
  dirs.push(dir);
  writeFileSync(join(dir, "plan"), plan.join("\n") + "\n");
  writeFileSync(join(dir, "clock"), "1000\n");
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
if [ -n "\${FAKE_CLOCK:-}" ]; then
  case "$step" in
    stall) echo never > "${dir}/took" ;;
    slow) for i in 1 2 3; do echo "Get:$i http://mirror.invalid/ubuntu example/main amd64 package-$i [1497 kB]"; done; echo never > "${dir}/took" ;;
    ok:*) echo "\${step#ok:}" > "${dir}/took" ;;
    *) echo 0 > "${dir}/took" ;;
  esac
  case "$step" in fail) echo "E: Failed to fetch http://mirror.invalid/ubuntu/dists/example/InRelease" >&2; exit 100 ;; esac
  exit 0
fi
case "$step" in
  stall) exec sleep 300 ;;
  slow) i=0; while [ $i -lt 600 ]; do i=$((i + 1)); echo "Get:$i http://mirror.invalid/ubuntu example/main amd64 package-$i [1497 kB]"; sleep 0.5; done ;;
  fail) echo "E: Failed to fetch http://mirror.invalid/ubuntu/dists/example/InRelease" >&2; exit 100 ;;
esac`,
    "apt-cache": `echo " 500 http://archive.example.com/ubuntu example/main amd64 Packages"`,
  };
  if (clock) {
    fakes.date = `cat "${dir}/clock"`;
    fakes.timeout = `[ "$1" = "-k" ] && shift 2
limit=$1
shift
echo "$limit" >> "${dir}/limits"
status=0
FAKE_CLOCK=1 "$@" || status=$?
took=$(cat "${dir}/took")
if [ "$took" = never ] || [ "$took" -gt "$limit" ]; then
  echo $(($(cat "${dir}/clock") + limit)) > "${dir}/clock"
  exit 124
fi
echo $(($(cat "${dir}/clock") + took)) > "${dir}/clock"
exit $status`;
  }
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  const result = spawnSync("bash", [SCRIPT, "libgtk-4-1", "xvfb"], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      APT_UPDATE_SECONDS: "1",
      APT_INSTALL_SECONDS: "1",
      APT_DEADLINE_SECONDS: "3600",
      ...env,
    },
  });
  const read = (name) => readFileSync(join(dir, name), "utf8").trim().split("\n");
  return {
    ...result,
    calls: read("calls"),
    limits: clock ? read("limits").map(Number) : [],
    dir,
  };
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
    const { status, calls, stderr } = run(["stall"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "update", "install"]);
    expect(stderr).toContain("apt-get update did not finish within 1s.");
  });

  test("ends an install that stalls and tries the whole attempt again", () => {
    const { status, calls, stderr } = run(["ok", "stall"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install", "update", "install"]);
    expect(stderr).toContain("apt-get install did not finish within 1s.");
  });

  test("ends an install the mirror trickles data into and tries again", () => {
    const { status, calls, stdout, stderr } = run(["ok", "slow"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "install", "update", "install"]);
    expect(stdout).toContain("Get:1 http://mirror.invalid/ubuntu");
    expect(stderr).toContain("apt-get install did not finish within 1s.");
  });

  test("retries a call that fails", () => {
    const { status, calls } = run(["fail"]);
    expect(status).toBe(0);
    expect(calls.map(verb)).toEqual(["update", "update", "install"]);
  });

  test("fails within its bounds, naming the failure, when every attempt stalls", () => {
    const { status, calls, stderr } = run(["stall", "stall"]);
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "update"]);
    expect(stderr).toContain("::error::Installing libgtk-4-1 xvfb failed 2 times");
    expect(stderr).toContain("archive.example.com");
  });

  // The failure of #2492: the mirror kept sending data, so neither the
  // connection timeout nor a per-call limit ended the step in time for the
  // rest of the job. The update takes a second of the deadline, so the install
  // is given the three that are left.
  test("fails by name at its deadline when the mirror trickles data", () => {
    const { status, calls, limits, stdout, stderr } = run(
      ["ok:1", "slow"],
      { APT_UPDATE_SECONDS: "600", APT_INSTALL_SECONDS: "600", APT_DEADLINE_SECONDS: "4" },
      { clock: true },
    );
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "install"]);
    expect(limits).toEqual([4, 3]);
    expect(stdout).toContain("Get:3 http://mirror.invalid/ubuntu");
    expect(stderr).toContain("::warning::apt-get install did not finish within 3s.");
    expect(stderr).toContain(
      "::error::Installing libgtk-4-1 xvfb did not finish within 4s, the time this job allows for its packages (attempt 1 of 2).",
    );
    expect(stderr).toContain("archive.example.com");
  });

  test("gives a retry only the time left before the deadline", () => {
    const { status, calls, limits, stderr } = run(
      ["stall", "stall"],
      { APT_UPDATE_SECONDS: "2", APT_INSTALL_SECONDS: "600", APT_DEADLINE_SECONDS: "3" },
      { clock: true },
    );
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update", "update"]);
    expect(limits).toEqual([2, 1]);
    expect(stderr).toContain("apt-get update did not finish within 2s.");
    expect(stderr).toContain("apt-get update did not finish within 1s.");
    expect(stderr).toContain("did not finish within 3s, the time this job allows");
  });

  test("starts no call once the deadline has passed", () => {
    const { status, calls, limits, stderr } = run(
      ["ok:4"],
      { APT_UPDATE_SECONDS: "600", APT_INSTALL_SECONDS: "600", APT_DEADLINE_SECONDS: "4" },
      { clock: true },
    );
    expect(status).toBe(1);
    expect(calls.map(verb)).toEqual(["update"]);
    expect(limits).toEqual([4]);
    expect(stderr).toContain("did not finish within 4s, the time this job allows");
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
