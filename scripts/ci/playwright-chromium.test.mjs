// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const SCRIPT = join(import.meta.dirname, "playwright-chromium.sh");
const dirs = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Run the script against a fake Playwright command whose `install-deps` exits
 * 100, as apt-get does when a mirror cannot be reached, for its first
 * `failures` calls and then succeeds. `sudo`, `apt-get`, `apt-cache` and
 * `dpkg` are fakes too: `apt-cache policy` lists an Ubuntu release unless
 * `ubuntuArchive` is false, and `os` is the runner's /etc/os-release. Returns
 * every Playwright call and every apt-get call the fakes received, and the
 * apt sources directory.
 */
function run({
  failures,
  env = {},
  ubuntuArchive = true,
  os = "ID=ubuntu\nVERSION_CODENAME=resolute\n",
  arch = "amd64",
}) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-playwright-chromium-"));
  dirs.push(dir);
  const sources = join(dir, "sources.list.d");
  mkdirSync(sources);
  const fakes = {
    playwright: `echo "$*" >> "${dir}/calls"
if [ "$1" = install-deps ]; then
  n=$(cat "${dir}/failed" 2>/dev/null || echo 0)
  if [ "$n" -lt ${failures} ]; then
    echo $((n + 1)) > "${dir}/failed"
    echo "E: Failed to fetch http://mirror.invalid/ubuntu/dists/example/main/binary-amd64/Packages" >&2
    exit 100
  fi
fi`,
    sudo: `exec "$@"`,
    "apt-get": `echo "$*" >> "${dir}/apt-get.calls"`,
    "apt-cache": `echo "Package files:"
echo " 500 https://packages.example.com/ubuntu resolute/main amd64 Packages"
echo "     release o=Example,a=resolute,n=resolute,l=Example,c=main,b=amd64"
${
  ubuntuArchive
    ? `echo " 500 http://archive.example.com/ubuntu resolute/main amd64 Packages"
echo "     release v=26.04,o=Ubuntu,a=resolute,n=resolute,l=Ubuntu,c=main,b=amd64"`
    : ""
}`,
    dpkg: `echo ${arch}`,
  };
  for (const [name, body] of Object.entries(fakes)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, "os-release"), os);
  const result = spawnSync("sh", [SCRIPT, join(dir, "playwright")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PLAYWRIGHT_DEPS_RETRY_SECONDS: "0",
      PLAYWRIGHT_DEPS_OS_RELEASE: join(dir, "os-release"),
      PLAYWRIGHT_DEPS_APT_SOURCES_DIR: sources,
      ...env,
    },
  });
  const lines = (file) =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), "utf8").trim().split("\n") : [];
  return { ...result, calls: lines("calls"), aptGet: lines("apt-get.calls"), sources };
}

// The script runs only on the Linux runners; the fake command is a POSIX script.
describe.skipIf(process.platform === "win32")(
  "installing Playwright's Chromium on a CI runner",
  () => {
    test("installs the system packages, then the browser", () => {
      const { status, calls } = run({ failures: 0 });
      expect(status).toBe(0);
      expect(calls).toEqual(["install-deps chromium", "install chromium"]);
    });

    test("tries the system packages again while a mirror is unreachable", () => {
      const { status, calls, stderr } = run({ failures: 3 });
      expect(status).toBe(0);
      expect(calls).toEqual([...Array(4).fill("install-deps chromium"), "install chromium"]);
      expect(stderr).toContain("(attempt 1 of 4); retrying in 0s");
      expect(stderr).toContain("(attempt 3 of 4); retrying in 0s");
    });

    test("gives up after the last attempt and never downloads the browser", () => {
      const { status, calls, stderr } = run({ failures: 4 });
      expect(status).toBe(1);
      expect(calls).toEqual(Array(4).fill("install-deps chromium"));
      expect(stderr).toContain("system packages failed 4 times");
    });

    test("the number of attempts is bounded by its setting", () => {
      const { status, calls } = run({ failures: 9, env: { PLAYWRIGHT_DEPS_ATTEMPTS: "2" } });
      expect(status).toBe(1);
      expect(calls).toHaveLength(2);
    });

    test("a runner whose apt has an Ubuntu archive keeps its sources", () => {
      const { status, aptGet, sources, stderr } = run({ failures: 0 });
      expect(status).toBe(0);
      expect(aptGet).toEqual(["update -qq"]);
      expect(readdirSync(sources)).toEqual([]);
      expect(stderr).not.toContain("no Ubuntu archive");
    });

    test.each([
      ["amd64", "http://archive.ubuntu.com/ubuntu"],
      ["arm64", "http://ports.ubuntu.com/ubuntu-ports"],
    ])("a %s runner with no Ubuntu archive gets the official one", (arch, uri) => {
      const { status, calls, sources, stderr } = run({ failures: 0, ubuntuArchive: false, arch });
      expect(status).toBe(0);
      expect(calls).toEqual(["install-deps chromium", "install chromium"]);
      expect(readFileSync(join(sources, "omnesis-ubuntu-archive.sources"), "utf8")).toBe(
        `Types: deb\nURIs: ${uri}\nSuites: resolute resolute-updates resolute-security\n` +
          "Components: main universe\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      );
      expect(stderr).toContain(
        `apt has no Ubuntu archive on this runner; adding ${uri} for resolute.`,
      );
    });

    test("a runner that is not Ubuntu is left alone", () => {
      const { status, aptGet, sources } = run({
        failures: 0,
        ubuntuArchive: false,
        os: "ID=debian\nVERSION_CODENAME=trixie\n",
      });
      expect(status).toBe(0);
      expect(aptGet).toEqual([]);
      expect(readdirSync(sources)).toEqual([]);
    });

    test("a final failure lists apt's repositories", () => {
      const { status, stderr } = run({ failures: 9, env: { PLAYWRIGHT_DEPS_ATTEMPTS: "1" } });
      expect(status).toBe(1);
      expect(stderr).toContain("apt's repositories on this runner:");
      expect(stderr).toContain(
        "500 http://archive.example.com/ubuntu resolute/main amd64 Packages",
      );
    });
  },
);

// Each job that installs Playwright's Chromium does it through the
// script, so none fails on the first unreachable mirror.
test("no workflow installs Playwright's system packages without the retry", () => {
  const dir = join(root, ".github", "workflows");
  const direct = [];
  const wrapped = [];
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/u.test(name))) {
    for (const [name, job] of Object.entries(
      parse(readFileSync(join(dir, file), "utf8")).jobs ?? {},
    )) {
      for (const step of job.steps ?? []) {
        const run = step.run ?? "";
        if (/playwright\s+install(-deps|\s+--with-deps)/u.test(run)) direct.push(`${file} ${name}`);
        if (run.includes("scripts/ci/playwright-chromium.sh")) wrapped.push(`${file} ${name}`);
      }
    }
  }
  expect(direct).toEqual([]);
  expect(wrapped.length).toBeGreaterThan(0);
});
