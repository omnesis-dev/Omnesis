// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

let home;
let bin;
function stub(name, script) {
  writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
}
function run(args, env = {}) {
  return spawnSync("/bin/sh", [resolve("scripts/install.sh"), ...args], {
    env: { HOME: home, PATH: bin, OMNESIS_TEST_HOST_ROOT: home, ...env },
    encoding: "utf8",
    timeout: 10_000,
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "omnesis prebuilt-"));
  bin = join(home, "tools");
  mkdirSync(bin);
  mkdirSync(join(home, "etc"));
  writeFileSync(join(home, "etc/os-release"), "ID=debian\n");
  // An allowlist keeps the real package managers and service supervisors
  // inaccessible even when an installer branch selects the wrong manager.
  for (const cmd of [
    "awk",
    "cat",
    "chmod",
    "dirname",
    "grep",
    "ln",
    "mkdir",
    "mktemp",
    "rm",
    "sed",
    "tr",
  ]) {
    symlinkSync(existsSync("/usr/bin/" + cmd) ? "/usr/bin/" + cmd : "/bin/" + cmd, join(bin, cmd));
  }
  symlinkSync(process.execPath, join(bin, "node"));
  stub("uname", 'case "$1" in -s) echo "${OS:-Linux}" ;; -m) echo "${ARCH:-x86_64}" ;; esac');
  stub("id", "echo 501");
  stub("getconf", 'echo "glibc 2.38"');
  stub("apt-get", "exit 99");
  stub("sudo", 'echo "$*" > "$HOME/manager"; exit 77');
  stub(
    "brew",
    `
if [ "$1" = tap ]; then echo "\${TAP:-omnesis-dev/tap}"; exit; fi
if [ "$1" = --prefix ]; then echo "$HOME"; exit; fi
echo "$*" > "$HOME/manager"
mkdir -p "$HOME/opt/omnesis/bin" "$HOME/bin"
ln -s "$HOME/tools/installed" "$HOME/opt/omnesis/bin/omnesis"
ln -s "$HOME/opt/omnesis/bin/omnesis" "$HOME/bin/omnesis"
`,
  );
  stub(
    "npm",
    `
if [ "$1" = prefix ]; then echo "$HOME"; exit; fi
echo "$*" > "$HOME/manager"
mkdir -p "$HOME/lib/node_modules/@omnesis/omnesis/bin" "$HOME/bin"
ln -s "$HOME/tools/installed" "$HOME/lib/node_modules/@omnesis/omnesis/bin/omnesis.cjs"
[ "\${UNRELATED:-}" = 1 ] || ln -s "$HOME/lib/node_modules/@omnesis/omnesis/bin/omnesis.cjs" "$HOME/bin/omnesis"
`,
  );
  stub(
    "installed",
    'if [ "$*" = "setup --help" ]; then echo setup; exit; fi; printf "%s\\n" "$@" > "$HOME/setup"',
  );
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("prebuilt installation", () => {
  test.each([
    ["Linux", "x86_64", "debian", "apt"],
    ["Linux", "arm64", '"ubuntu"', "apt"],
    ["Linux", "x86_64", "fedora", "npm"],
    ["Darwin", "x86_64", "", "brew"],
    ["Darwin", "arm64", "", "brew"],
  ])(
    "recommends local choices without activating a manager on %s/%s %s",
    (OS, ARCH, id, method) => {
      writeFileSync(join(home, "etc/os-release"), `ID=${id}\nID_LIKE=debian\n`);
      const preview = run(["--recommend"], { OS, ARCH });
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout.match(/--method \w+/gu)).toEqual([
        ...new Set(["--method " + method, "--method npm", "--method source"]),
      ]);
      const plan = run(["--method", method, "--dry-run", "--gateway-only"], { OS, ARCH });
      expect(plan.status, plan.stderr).toBe(0);
      expect(plan.stdout).toContain("setup --role gateway");
      expect(existsSync(join(home, "manager"))).toBe(false);
      expect(existsSync(join(home, ".config"))).toBe(false);
    },
  );

  test.each(["exit 1", "echo 'glibc 2.34'"])(
    "suggests Docker for unsupported libc (%s)",
    (report) => {
      stub("getconf", report);
      const preview = run(["--recommend"]);
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain("--docker");
      expect(preview.stdout).not.toContain("--method");
    },
  );

  test("offers installed Homebrew on other Linux when npm is unavailable", () => {
    rmSync(join(home, "etc/os-release"));
    rmSync(join(bin, "npm"));
    const preview = run(["--recommend"]);
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout.match(/--method \w+/gu)).toEqual(["--method brew", "--method source"]);
    expect(existsSync(join(home, "manager"))).toBe(false);
  });

  test("does not add or install from an unrelated tap", () => {
    const result = run(["--method", "brew"], { OS: "Darwin", ARCH: "arm64", TAP: "other/tap" });
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toContain("brew tap omnesis-dev/tap");
    expect(existsSync(join(home, "manager"))).toBe(false);
  });
  test("uses the Homebrew formula to set up a gateway", () => {
    const result = run(["--gateway-only", "--method", "brew", "--port", "17649"], {
      OS: "Darwin",
      ARCH: "arm64",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(home, "manager"), "utf8")).toBe(
      "install --formula omnesis-dev/tap/omnesis\n",
    );
    expect(readFileSync(join(home, "setup"), "utf8")).toBe(
      "setup\n--role\ngateway\n--port\n17649\n",
    );
  });
  test("installs the scoped npm launcher and preserves collector arguments", () => {
    const file = join(home, "code file");
    const result = run([
      "--method",
      "npm",
      "--collector",
      "--gateway-url",
      "https://gateway.example.org",
      "--code-file",
      file,
      "--no-prompt",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(home, "manager"), "utf8")).toBe(
      `install -g --prefix ${home} --ignore-scripts @omnesis/omnesis\n`,
    );
    expect(readFileSync(join(home, "setup"), "utf8")).toBe(
      `setup\n--role\ncollector\n--gateway-url\nhttps://gateway.example.org\n--code-file\n${file}\n--no-prompt\n`,
    );
  });
  test("a package missing setup cannot touch any services", () => {
    stub(
      "installed",
      'if [ "$*" = "setup --help" ]; then echo usage; exit; fi; echo started > "$HOME/setup"',
    );
    const result = run(["--method", "brew"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("does not offer setup");
    expect(existsSync(join(home, "setup"))).toBe(false);
  });
  test("an unlinked npm command cannot run setup", () => {
    const result = run(["--method", "npm"], { UNRELATED: "1" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("npm did not link");
    expect(existsSync(join(home, "setup"))).toBe(false);
  });
  test("APT failure never falls through to setup or a different manager", () => {
    const result = run(["--method", "apt", "--no-prompt"]);
    expect(result.status).toBe(1);
    expect(readFileSync(join(home, "manager"), "utf8")).toBe(
      "-n env DEBIAN_FRONTEND=noninteractive apt-get install --no-upgrade --no-remove -y omnesis\n",
    );
    expect(existsSync(join(home, "setup"))).toBe(false);
  });
  test.each([
    ["Linux", ".config/systemd/user/omnesis-gateway.service"],
    ["Darwin", "Library/LaunchAgents/dev.omnesis.collector.plist"],
  ])("an existing %s service protects even an empty profile", (OS, unit) => {
    const path = join(home, unit);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "registered");
    const result = run(["--method", "brew"], { OS });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Existing command, service or configuration");
    expect(existsSync(join(home, "manager"))).toBe(false);
  });

  test.each(["apt", "brew", "npm"])("existing state blocks %s acquisition", (method) => {
    const config = join(home, ".config/omnesis");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "update-state.json"), "source");
    expect(run(["--recommend"]).stdout).toContain("original command");
    const result = run(["--method", method]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("update --method " + method + " --dry-run");
    expect(existsSync(join(home, "manager"))).toBe(false);
    expect(readFileSync(join(config, "update-state.json"), "utf8")).toBe("source");
  });
  test.each([
    ["--docker"],
    ["--version", "2.0.0"],
    ["--method", "apt"],
    ["--gateway-only", "--collector"],
    ["--no-keyring"],
    ["--collector", "--port", "17649"],
  ])("refuses incompatible %s before acquisition", (...args) => {
    const result = run(["--method", "brew", ...args]);
    expect(result.status).toBe(1);
    expect(existsSync(join(home, "manager"))).toBe(false);
  });
});
