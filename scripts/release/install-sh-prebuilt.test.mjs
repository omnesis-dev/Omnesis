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
const installScript = readFileSync(resolve("scripts/install.sh"), "utf8");
const aptFingerprint = readFileSync(resolve("website/docs/install.html"), "utf8").match(
  /^ {2}expected=([A-F0-9]{40})$/mu,
)[1];
function stub(name, script) {
  writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
}
function run(args, env = {}) {
  // Redirect system paths in the fixture rather than allowing an environment
  // variable to select destinations for privileged operations in production.
  const script = join(home, "install.sh");
  writeFileSync(
    script,
    installScript
      .replace("OMNESIS_BIN=/usr/bin/omnesis", 'OMNESIS_BIN="$HOME/bin/omnesis"')
      .replace("keyring=/etc/apt/", "keyring=$HOME/etc/apt/")
      .replace("source_file=/etc/apt/", "source_file=$HOME/etc/apt/")
      .replace("https://packages.omnesis.dev/apt", "https://packages.example.org/apt"),
  );
  return spawnSync("/bin/sh", [script, ...args], {
    env: { HOME: home, PATH: bin, OMNESIS_TEST_HOST_ROOT: home, ...env },
    encoding: "utf8",
    timeout: 10_000,
  });
}

function pipedInstall(input, flags = "", env = {}) {
  return spawnSync(
    "/usr/bin/script",
    ["-qec", `cat scripts/install.sh | /bin/sh -s -- ${flags}`, "/dev/null"],
    {
      env: { HOME: home, PATH: bin, OMNESIS_TEST_HOST_ROOT: home, SHELL: "/bin/sh", ...env },
      encoding: "utf8",
      input,
      timeout: 10000,
    },
  );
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
    "cmp",
    "cp",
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
if [ "$1" = tap ]; then echo "other/tap"; exit; fi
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

describe.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/script"))(
  "fresh interactive method selection",
  () => {
    test.each([
      ["1", "Darwin", "brew", "install --formula omnesis-dev/tap/omnesis"],
      ["npm", "Linux", "npm", "@omnesis/omnesis"],
    ])("routes %s on %s through %s and setup", (answer, OS, method, command) => {
      const result = pipedInstall(answer + "\n", "", { OS });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain(") " + method + " ");
      expect(result.stdout.includes(") apt ")).toBe(OS === "Linux");
      expect(result.stdout).toContain(") source ");
      expect(result.stdout).not.toContain(") docker ");
      expect(readFileSync(join(home, "manager"), "utf8")).toContain(command);
      expect(readFileSync(join(home, "setup"), "utf8")).toContain("setup\n--role\nboth\n");
    });
    test.each(["\n", "q\n", "\x04", "99\n"])("stops without acquiring on %j", (input) => {
      const result = pipedInstall(input);
      expect(result.status, result.stdout + result.stderr).toBe(input === "99\n" ? 1 : 0);
      expect(result.stdout).toMatch(/cancelled|Invalid choice/u);
      for (const name of ["manager", "setup", ".config", "omnesis"]) {
        expect(existsSync(join(home, name))).toBe(false);
      }
    });
    test.each(["2.24.0", "2.23.0", "v2.22.3"])(
      "filters unavailable tools with Compose %s",
      (version) => {
        rmSync(join(bin, "sudo"));
        stub("npm", 'echo "$HOME/nonexistent"');
        stub(
          "docker",
          `[ "$1 $2" = "compose version" ] || echo connected > "$HOME/manager"; echo ${version}`,
        );
        const result = pipedInstall("q\n");
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(result.stdout.includes(") docker ")).toBe(version === "2.24.0");
        expect(result.stdout).not.toMatch(/\) (apt|npm) /u);
        expect(existsSync(join(home, "manager"))).toBe(false);
      },
    );
    test.each([
      ["--source", {}],
      ["--method source", {}],
      ["--no-prompt", {}],
      ["", { OMNESIS_INSTALL_METHOD: "source" }],
      ["", { OMNESIS_NO_PROMPT: "1" }],
      ["", { OMNESIS_SOURCE_DIR: "checkout" }],
    ])("skips the menu for %s %j", (flags, env) => {
      // Stop at the first validation before any source acquisition.
      const result = pipedInstall("", flags, {
        ...env,
        OMNESIS_GATEWAY_WAIT_SECONDS: "invalid",
      });
      expect(result.stdout).toContain("OMNESIS_GATEWAY_WAIT_SECONDS");
      expect(result.stdout).not.toContain("How would you like to install");
    });
    test("preserves an existing managed profile", () => {
      const profile = join(home, ".config/omnesis");
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, "managed-installation.json"), "{}");
      const result = pipedInstall("");
      expect(result.stdout).toContain("managed by another application");
      expect(result.stdout).not.toContain("How would you like to install");
    });
    test("connects to the daemon only after Docker is selected", () => {
      stub("docker", '[ "$1" = compose ] || exit 1; echo "2.25.0"');
      const result = pipedInstall("docker\n");
      expect(result.stdout).toContain("Docker gateway and collector");
      expect(result.stdout).toContain("Docker daemon is not reachable");
    });
    test("selects the existing source build flow", () => {
      // Without git the macOS source installer stops before cloning.
      const result = pipedInstall("source\n", "", { OS: "Darwin" });
      expect(result.stdout).toContain("source; newest stable source release");
      expect(result.stdout).toContain("git is required");
    });
  },
);

test("--source explicitly overrides the environment like --method source", () => {
  const env = { OMNESIS_INSTALL_METHOD: "npm" };
  const result = run(["--source", "--dry-run"], env);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("source; newest stable source release");
  expect(result.stdout).toBe(run(["--method", "source", "--dry-run"], env).stdout);
});

test.each([
  ["--source", "--method", "npm"],
  ["--method", "brew", "--source"],
])("rejects conflicting method flags starting with %s", (...args) => {
  const result = run(args);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Choose one installation method");
  expect(existsSync(join(home, "manager"))).toBe(false);
});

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

  test("uses the fully qualified Homebrew formula without requiring a prior tap", () => {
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
  test.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/script"))(
    "a piped installer lets setup ask required questions on the controlling terminal",
    () => {
      stub(
        "installed",
        `
if [ "$*" = "setup --help" ]; then echo setup; exit; fi
test -t 0
test -t 1
read -r answer
echo "$answer" > "$HOME/answer"
`,
      );
      const proc = pipedInstall("fixture\n", "--method brew");
      expect(proc.status, proc.stdout + proc.stderr).toBe(0);
      expect(readFileSync(join(home, "answer"), "utf8")).toBe("fixture\n");
    },
  );
  test.each(["relative", "/missing-fixture-passphrase"])(
    "rejects an invalid passphrase path %s before installing a package",
    (file) => {
      const result = run(["--method", "brew", "--keyring-passphrase-file", file]);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("--keyring-passphrase-file");
      expect(existsSync(join(home, "manager"))).toBe(false);
    },
  );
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
  describe("APT repository setup", () => {
    const install = ["--method", "apt", "--no-prompt"];
    const key = "etc/apt/keyrings/omnesis-archive-keyring.gpg";
    const source = "etc/apt/sources.list.d/omnesis.sources";
    const read = (file) => readFileSync(join(home, file), "utf8");
    beforeEach(() => {
      mkdirSync(join(home, "etc/apt/sources.list.d"), { recursive: true });
      stub(
        "curl",
        `
while [ "$1" != -o ]; do shift; done
test "$3" = https://packages.example.org/apt/omnesis-archive-keyring.gpg
echo key > "$2"
`,
      );
      stub(
        "gpg",
        `
test "$2" = --no-autostart
shift
case "$2" in
  --import) test "$(cat "$3")" = key ;;
  --with-colons) printf 'pub:x\\nfpr:::::::::%s:\\n' "\${PIN:-${aptFingerprint}}" ;;
  --export) test "$3" = "${aptFingerprint}"; echo verified ;;
  *) exit 1 ;;
esac
`,
      );
      stub(
        "sudo",
        `
echo "$*" >> "$HOME/manager"
test "$1" = -n
shift
case "$*" in
  "install -d -m 0755 $HOME/etc/apt/keyrings") mkdir -p "$5" ;;
  "install -m 0644 "*"$HOME/${key}"|"install -m 0644 "*"$HOME/${source}") cp "$4" "$5" ;;
  "env DEBIAN_FRONTEND=noninteractive apt-get install --no-remove -y curl gpg ca-certificates")
    ln -s "$HOME/gpg" "$HOME/tools/gpg" ;;
  "env DEBIAN_FRONTEND=noninteractive apt-get update --error-on=any")
    if [ ! -x "$HOME/tools/gpg" ]; then exit 0; fi
    test -s "$HOME/${key}" && test -s "$HOME/${source}" || exit 1
    test "\${FAIL:-}" != update ;;
  "env DEBIAN_FRONTEND=noninteractive apt-get install --no-upgrade --no-remove -y omnesis")
    test "\${FAIL:-}" != install
    mkdir -p "$HOME/bin"
    ln -s "$HOME/tools/installed" "$HOME/bin/omnesis" ;;
  *) exit 1 ;;
esac
`,
      );
    });
    test("pins the documented key, scopes it to the source, refreshes and installs", () => {
      const result = run(install);
      expect(result.status, result.stderr).toBe(0);
      expect(read(key)).toBe("verified\n");
      expect(read(source)).toBe(
        "Types: deb\nURIs: https://packages.example.org/apt\nSuites: stable\nComponents: main\n" +
          `Architectures: amd64 arm64\nSigned-By: ${home}/${key}\n`,
      );
      expect(read("manager")).toMatch(
        /apt-get update --error-on=any\n-n env DEBIAN_FRONTEND=noninteractive apt-get install --no-upgrade --no-remove -y omnesis\n$/u,
      );
      expect(read("setup")).toBe("setup\n--role\nboth\n--no-prompt\n");
    });
    test("installs missing verification tools from the distribution first", () => {
      // Keep the executable available to the simulated package manager.
      writeFileSync(join(home, "gpg"), readFileSync(join(bin, "gpg")), { mode: 0o755 });
      rmSync(join(bin, "gpg"));
      const result = run(install);
      expect(result.status, result.stderr).toBe(0);
      expect(read("manager")).toContain("apt-get install --no-remove -y curl gpg ca-certificates");
      expect(read("setup")).toContain("setup");
    });
    test("passes the private file path only to setup on a headless machine", () => {
      const path = join(home, "keyring passphrase");
      writeFileSync(path, "fixture", { mode: 0o600 });
      const result = run([...install, "--keyring-passphrase-file", path]);
      expect(result.status, result.stderr).toBe(0);
      expect(read("manager")).not.toContain(path);
      expect(read("setup")).toContain(`--keyring-passphrase-file\n${path}\n--no-prompt\n`);
    });
    test.each(["0".repeat(40), `${aptFingerprint}\npub:x\nfpr:::::::::${"0".repeat(40)}`])(
      "rejects unexpected primary keys before privilege escalation (%s)",
      (PIN) => {
        const result = run(install, { PIN });
        expect(result.stderr).toContain("Unexpected Omnesis signing key");
        expect(existsSync(join(home, "manager"))).toBe(false);
      },
    );
    test("preserves a custom source without adding the key", () => {
      writeFileSync(join(home, source), "custom");
      expect(run(install).status).not.toBe(0);
      expect(read(source)).toBe("custom");
      expect(existsSync(join(home, "manager"))).toBe(false);
    });
    test.each(["update", "install"])("stops on %s failure and accepts a clean retry", (FAIL) => {
      expect(run(install, { FAIL }).status).not.toBe(0);
      if (FAIL === "update") expect(read("manager")).not.toContain("apt-get install");
      expect(existsSync(join(home, "setup"))).toBe(false);
      rmSync(join(home, "manager"));
      const retry = run(install);
      expect(retry.status, retry.stderr).toBe(0);
      expect(read("manager")).not.toContain("install -m");
    });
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
