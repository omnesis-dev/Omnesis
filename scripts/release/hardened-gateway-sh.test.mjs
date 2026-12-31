// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * scripts/hardened-gateway.sh without root: its option checks, which run before
 * anything touches the host, and its helpers, sourced with
 * OMNESIS_HARDENED_SOURCE_ONLY=1 against temporary directories and a local git
 * repository. What needs root and systemd (fetching as root, the throwaway
 * build account, the unit, switching and rolling back) runs for real in
 * scripts/docker-e2e/systemd.
 */

import { spawnSync, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { HEADER_INSTALL_ATTEMPTS } from "../ci/node-headers.mjs";
import { npmCiFixture } from "../test-fixtures/npm-ci-fixture.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const script = join(repoRoot, "scripts", "hardened-gateway.sh");
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;
// The script runs only on Linux, and these helpers use GNU tools (`mv -T`,
// `stat -c`, `readlink -e`) and /proc, which macOS does not have.
const LINUX = process.platform === "linux";

const requireFromCli = createRequire(join(repoRoot, "packages", "cli", "package.json"));
const { satisfies } = requireFromCli("semver");
const sourceRange = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).engines.node;
const satisfiesSourceRange = (version) => satisfies(version, sourceRange);

// Whether a path's resolved target and every directory above it are owned by
// uid 0, as the host presents them to this process.
function rootOwnedChain(path) {
  if (!LINUX) return false;
  let p = realpathSync(path);
  for (;;) {
    if (statSync(p).uid !== 0) return false;
    if (p === "/") return true;
    p = dirname(p);
  }
}

let scratch;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "omnesis-hardened-sh-"));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function run(args) {
  const res = spawnSync("sh", [script, ...args], { encoding: "utf8" });
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

/** Source the script's functions and run a body against them. */
function sourced(body) {
  const res = spawnSync("sh", ["-c", `. "$SCRIPT"\n${body}`], {
    encoding: "utf8",
    env: { ...process.env, SCRIPT: script, OMNESIS_HARDENED_SOURCE_ONLY: "1" },
  });
  return { status: res.status, stdout: res.stdout, output: `${res.stdout}${res.stderr}` };
}

test("website/hardened-gateway.sh mirrors scripts/hardened-gateway.sh exactly", () => {
  const mirror = readFileSync(join(repoRoot, "website", "hardened-gateway.sh"), "utf8");
  expect(mirror).toBe(readFileSync(script, "utf8"));
});

test("the release build runs npm ci with the root-certificate preload it writes beside build.sh", () => {
  // The preload's body is held to core's by packages/core/src/tls-distrust.test.ts.
  const text = readFileSync(script, "utf8");
  expect(text).toContain(`cat > "$BUILD_DIR/distrust-roots.mjs" <<'EOF'`);
  expect(text).not.toMatch(/^\s*npm ci /m);
});

test.skipIf(!LINUX).each(["current", "legacy", "broken-helper"])(
  "the generated %s release build preserves header and trust boundaries",
  (mode) => {
    const root = mkdtempSync(join(scratch, "build-headers-"));
    const fixture = npmCiFixture(root, ["ok"], { clean: true });
    const view = join(root, "view");
    const bin = join(root, "bin");
    const legacyHeaders = join(root, "legacy-headers");
    for (const directory of [view, bin, join(root, "tmp"), join(root, "home")])
      mkdirSync(directory);
    symlinkSync(fixture.checkout, join(view, "src"), "dir");
    mkdirSync(join(legacyHeaders, "include/node"), { recursive: true });
    writeFileSync(join(legacyHeaders, "include/node/common.gypi"), mode === "current" ? "" : "{}");
    writeFileSync(join(bin, "npm"), '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_NPM_CLI" "$@"\n', {
      mode: 0o700,
    });
    writeFileSync(
      fixture.npmCli,
      `const fs=require('node:fs'),path=require('node:path');
      const args=process.argv.slice(2),events=${JSON.stringify(fixture.events)};
      if(args[0]==='ci'){
        const headers=process.env.npm_package_config_node_gyp_nodedir??process.env.npm_config_nodedir;
        if(!fs.readFileSync(path.join(headers,'include/node/common.gypi'),'utf8').trim())throw Error('incomplete node headers reached native install');
        fs.appendFileSync(events,JSON.stringify({stage:'ci',headers,args,nodeOptions:process.env.NODE_OPTIONS})+'\\n');
      }else if(args[0]==='run'&&args[1]==='build'){
        fs.appendFileSync(events,JSON.stringify({stage:'build',args})+'\\n');
      }else throw Error('Unexpected owned npm command');`,
    );
    const gyp = join(dirname(dirname(fixture.npmCli)), "node_modules/node-gyp/bin/node-gyp.js");
    let gypSource = readFileSync(gyp, "utf8").replace(
      "{stage:'headers',version,arch,root}",
      "{stage:'headers',version,arch,root,nodeOptions:process.env.NODE_OPTIONS}",
    );
    if (mode === "broken-helper")
      gypSource += "\nfs.writeFileSync(path.join(dir,'common.gypi'),'');\n";
    writeFileSync(gyp, gypSource);
    if (mode === "legacy") rmSync(join(fixture.checkout, "scripts/ci/npm-ci.mjs"));

    const text = readFileSync(script, "utf8");
    const preload = text.match(/cat > "\$BUILD_DIR\/distrust-roots\.mjs" <<'EOF'\n[\s\S]*?\nEOF/);
    const build = text.match(/cat > "\$BUILD_DIR\/build\.sh" <<EOF\n[\s\S]*?\nEOF/);
    expect(preload).not.toBeNull();
    expect(build).not.toBeNull();
    const env = {
      ...process.env,
      PATH: `${dirname(fixture.nodePath)}:${bin}:${process.env.PATH ?? ""}`,
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      BUILD_DIR: view,
      BUILD_VIEW: view,
      build_offline: "--prefer-offline",
      npm_execpath: fixture.npmCli,
      npm_config_nodedir: legacyHeaders,
      npm_package_config_node_gyp_nodedir: legacyHeaders,
      FIXTURE_NODE: fixture.nodePath,
      FIXTURE_NPM_CLI: fixture.npmCli,
      NPM_CI_ATTEMPTS: "1",
      NPM_CI_RETRY_SECONDS: "0",
    };
    const generated = spawnSync("sh", ["-c", `${preload[0]}\n${build[0]}\n`], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(generated.status, generated.stderr).toBe(0);
    const result = spawnSync("sh", [join(view, "build.sh")], {
      env,
      encoding: "utf8",
      timeout: 30_000,
    });
    const events = existsSync(fixture.events)
      ? readFileSync(fixture.events, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
    if (mode === "broken-helper") {
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Could not prepare complete headers");
      expect(events.map((event) => event.stage)).toEqual(
        Array(HEADER_INSTALL_ATTEMPTS).fill("headers"),
      );
      return;
    }
    expect(result.status, result.stderr).toBe(0);
    expect(events.map((event) => event.stage)).toEqual(
      mode === "legacy" ? ["ci", "build"] : ["headers", "ci", "build"],
    );
    const ci = events.find((event) => event.stage === "ci");
    expect(ci.args.slice(-3)).toEqual(["--no-audit", "--no-fund", "--prefer-offline"]);
    expect(ci.args).not.toContain("--ignore-scripts");
    const preloadOption = `--import=file://${view}/distrust-roots.mjs`;
    expect(ci.nodeOptions).toBe(preloadOption);
    if (mode === "current") {
      expect(events[0].nodeOptions).toBe(preloadOption);
      expect(ci.headers).toBe(events[0].root);
      expect(ci.headers).not.toBe(legacyHeaders);
      expect(existsSync(ci.headers)).toBe(false);
    } else expect(ci.headers).toBe(legacyHeaders);
  },
);

test("both scripts are executable in the tree", () => {
  for (const file of ["hardened-gateway.sh", "hardened-gateway-exec.sh"]) {
    expect(lstatSync(join(repoRoot, "scripts", file)).mode & 0o111).not.toBe(0);
  }
});

describe("hardened-gateway.sh options", () => {
  test("help names every command", () => {
    const res = run(["help"]);
    expect(res.status).toBe(0);
    for (const command of ["install", "update", "rollback", "status", "cli", "uninstall"]) {
      expect(res.output).toContain(command);
    }
  });

  test.each([
    [["install", "--version", "0.4"], "Invalid --version '0.4'"],
    [["install", "--version", "0.4.9", "--ref", "main"], "pass one"],
    [["install", "--ref", "-x"], "Invalid --ref '-x'"],
    [["install", "--ref", "main..v1"], "Invalid --ref"],
    [["install", "--ref", "main;reboot"], "Invalid --ref"],
    [["install", "--port", "0"], "expected 1-65535"],
    [["install", "--port", "https"], "expected a number"],
    [["install", "--keyring-passphrase-file", "keyring.pass"], "must be an absolute path"],
    [
      ["install", "--no-keyring", "--keyring-passphrase-file", "/etc/pass"],
      "contradict each other",
    ],
    [["install", "--repo-url", "ssh://example.com/omnesis.git"], "https://"],
    [["install", "--version"], "--version needs a value"],
    [["install", "--sideways"], "Unknown option: --sideways"],
    [["install", "--purge"], "--purge belongs to uninstall"],
    [["update", "--purge"], "--purge belongs to uninstall"],
    [["reinstall"], "Unknown command: reinstall"],
  ])("%j is refused before anything else happens", (args, message) => {
    const res = run(args);
    expect(res.status).not.toBe(0);
    expect(res.output).toContain(message);
  });

  test.skipIf(IS_ROOT)("a valid install asks for root before it fetches anything", () => {
    const res = run(["install", "--version", "0.4.9"]);
    expect(res.status).not.toBe(0);
    expect(res.output).toContain("run it as root");
    expect(res.output).not.toContain("Fetching");
  });
});

describe("hardened gateway update backups", () => {
  function update(flags, { reachable = true, backupSucceeds = true } = {}) {
    const root = mkdtempSync(join(scratch, "update-backup-"));
    return sourced(`
      require_linux_systemd() { :; }
      require_node() { :; }
      require_git() { :; }
      read_install_env() { CONF_REPO_URL=https://example.org/omnesis.git; }
      arm_cleanup() { :; }
      build_release() { RELEASE_DIR="${root}"; RELEASE_VERSION=0.5.0; }
      link_target() { printf '%s\\n' /fictional/current; }
      release_version() { printf '%s\\n' 0.4.9; }
      served_version() { ${reachable ? "printf '%s\\n' 0.4.9" : ":"}; }
      run_cli() { printf 'cli:%s\\n' "$*"; ${backupSucceeds ? ":" : "return 1"}; }
      switch_current() { echo switched; exit 0; }
      REF=v0.5.0
      parse_options ${flags.join(" ")}
      cmd_update
    `);
  }

  test.each([[[]], [["--no-backup"]]])("%j switches without requesting a backup", (flags) => {
    const res = update(flags);
    expect(res.status, res.output).toBe(0);
    expect(res.stdout).toContain("switched");
    expect(res.output).not.toContain("cli:");
    expect(res.output).not.toContain("Backing up");
    expect(res.output).not.toContain("switching without a backup");
  });

  test.each([[["--backup"]], [["--backup", "--no-backup"]], [["--no-backup", "--backup"]]])(
    "%j requests a backup before switching",
    (flags) => {
      const res = update(flags);
      expect(res.status, res.output).toBe(0);
      expect(res.stdout).toContain("cli:/fictional/current backup --note before update to v0.5.0");
      expect(res.stdout.indexOf("cli:")).toBeLessThan(res.stdout.indexOf("switched"));
    },
  );

  test.each([
    [{ reachable: false }, "requested backup cannot be taken"],
    [{ backupSucceeds: false }, "The backup failed"],
  ])("an explicit backup failure prevents switching: %j", (options, message) => {
    const res = update(["--backup"], options);
    expect(res.status).not.toBe(0);
    expect(res.output).toContain(message);
    expect(res.output).not.toContain("switched");
  });

  test.each([
    [false, [], "--no-backup"],
    [true, [], "--no-backup"],
    [false, ["--backup"], ""],
    [true, ["--backup"], "--backup"],
    [true, ["--backup", "--no-backup"], "--backup"],
  ])(
    "handover preserves the requested policy with opt-in support %s and flags %j",
    (supportsBackup, flags, forwarded) => {
      const root = mkdtempSync(join(scratch, "handover-backup-"));
      const res = sourced(`
      require_linux_systemd() { :; }
      require_git() { :; }
      read_install_env() { CONF_REPO_URL=https://example.org/omnesis.git; }
      resolve_ref() { REF=v0.5.0; }
      arm_cleanup() { :; }
      fetch_checkout() {
        mkdir -p "$1/$(dirname "$SCRIPT_REL")"
        printf '%s\\n' '#!/bin/sh' '${supportsBackup ? "# --backup)" : "# legacy options"}' 'printf "forwarded:%s\\n" "$*"' > "$1/$SCRIPT_REL"
      }
      RELEASE_ROOT="${root}"
      INSTALL_ENV="${root}/install.env"
      touch "$INSTALL_ENV"
      parse_options ${flags.join(" ")}
      fetch_and_hand_over update
    `);
      expect(res.status, res.output).toBe(0);
      const args = res.stdout.split("forwarded:")[1].trim().split(" ");
      expect(args.includes("--backup")).toBe(forwarded === "--backup");
      expect(args.includes("--no-backup")).toBe(forwarded === "--no-backup");
    },
  );
});

describe("hardened gateway uninstall", () => {
  /** Lay out the root-owned tree in a fixture and run cmd_uninstall against it. */
  function uninstall(flags) {
    const root = mkdtempSync(join(scratch, "uninstall-"));
    const paths = {
      unit: join(root, "etc/systemd/system/omnesis-gateway.service"),
      admin: join(root, "usr/local/sbin/omnesis-gateway-admin"),
      etc: join(root, "etc/omnesis-gateway"),
      releases: join(root, "opt/omnesis-gateway/releases/v0.4.9-0123456789ab"),
      state: join(root, "var/lib/private/omnesis-gateway"),
      stateLink: join(root, "var/lib/omnesis-gateway"),
      build: join(root, "var/lib/private/omnesis-gateway-build"),
      cache: join(root, "var/cache/private/omnesis-gateway-build"),
    };
    for (const dir of [paths.etc, paths.releases, paths.state, paths.build, paths.cache]) {
      mkdirSync(dir, { recursive: true });
    }
    mkdirSync(dirname(paths.unit), { recursive: true });
    mkdirSync(dirname(paths.admin), { recursive: true });
    writeFileSync(paths.unit, "[Service]\n");
    writeFileSync(paths.admin, "#!/bin/sh\n");
    writeFileSync(join(paths.etc, "install.env"), "OMNESIS_HARDENED_PORT=7600\n");
    writeFileSync(join(paths.etc, "keyring.pass"), "fictional passphrase\n");
    writeFileSync(join(paths.state, "omnesis.db"), "fictional corpus");
    symlinkSync(paths.state, paths.stateLink);
    const res = sourced(`
      ETC_DIR="${paths.etc}"
      INSTALL_ENV="$ETC_DIR/install.env"
      PASS_FILE="$ETC_DIR/keyring.pass"
      RELEASE_ROOT="${join(root, "opt/omnesis-gateway")}"
      ADMIN_LINK="${paths.admin}"
      STATE_DIR="${paths.stateLink}"
      STATE_PRIVATE_DIR="${paths.state}"
      UNIT_PATH="${paths.unit}"
      BUILD_DIR="${paths.build}"
      BUILD_VIEW="${join(root, "var/lib/omnesis-gateway-build")}"
      BUILD_CACHE="${paths.cache}"
      BUILD_CACHE_VIEW="${join(root, "var/cache/omnesis-gateway-build")}"
      require_linux_systemd() { :; }
      systemctl() { :; }
      main_command=uninstall
      parse_options ${flags}
      cmd_uninstall
    `);
    return { res, paths, root };
  }

  test("removes the service, releases, admin link and build cache, and keeps the corpus", () => {
    const { res, paths } = uninstall("");
    expect(res.status, res.output).toBe(0);
    expect(existsSync(paths.unit)).toBe(false);
    expect(existsSync(paths.admin)).toBe(false);
    expect(existsSync(join(paths.releases, ".."))).toBe(false);
    expect(existsSync(paths.build)).toBe(false);
    expect(existsSync(paths.cache)).toBe(false);
    expect(existsSync(join(paths.state, "omnesis.db"))).toBe(true);
    expect(existsSync(join(paths.etc, "keyring.pass"))).toBe(true);
    expect(res.output).toContain("uninstall --purge");
  });

  test("--purge deletes the corpus and the passphrase too", () => {
    const { res, paths } = uninstall("--purge");
    expect(res.status, res.output).toBe(0);
    expect(existsSync(paths.stateLink)).toBe(false);
    expect(existsSync(paths.state)).toBe(false);
    expect(existsSync(paths.etc)).toBe(false);
  });
});

describe("hardened gateway install activation", () => {
  function installActivation(failure) {
    const fixture = mkdtempSync(join(scratch, "activation-"));
    const calls = join(fixture, "calls");
    const state = join(fixture, "state");
    const res = sourced(`
      UNIT_NAME=fixture-gateway.service
      ADMIN_LINK="${fixture}/admin"
      CURRENT="${fixture}/current"
      RELEASE_DIR="${fixture}/release"
      RELEASE_VERSION=0.4.9
      require_linux_systemd() { :; }
      require_node() { :; }
      require_git() { :; }
      read_legacy_unit() { :; }
      prepare_keyring() { :; }
      build_release() { :; }
      write_install_env() { :; }
      switch_current() { :; }
      set_previous() { :; }
      cleanup() { echo cleanup >> "${calls}"; }
      render_unit() {
        echo render >> "${calls}"
        echo active > "${state}"
        ${failure === "render" ? 'echo "activation poll failed" >&2; return 23' : ":"}
        ${failure === "render-command" ? 'false; echo "UNSAFE_RENDER_CONTINUATION"' : ":"}
      }
      systemctl() {
        echo "$*" >> "${calls}"
        case "$1" in
          restart)
            echo active > "${state}"
            ${failure === "restart" ? 'echo "restart failed" >&2; return 24' : ":"}
            ;;
          stop) echo stopped > "${state}" ;;
          *) echo "unexpected systemctl command" >&2; return 25 ;;
        esac
      }
      wait_for_version() {
        echo "ready:$1" >> "${calls}"
        ${failure === "readiness" ? "return 1" : ":"}
      }
      prune_releases() {
        echo prune >> "${calls}"
        ${failure === "prune" ? "return 26" : ":"}
      }
      print_installed() { echo installed >> "${calls}"; }
      cmd_install
    `);
    return {
      ...res,
      calls: readFileSync(calls, "utf8").trim().split("\n"),
      state: readFileSync(state, "utf8").trim(),
    };
  }

  test.each([
    ["render", ["render", "stop fixture-gateway.service", "cleanup"]],
    ["render-command", ["render", "stop fixture-gateway.service", "cleanup"]],
    [
      "restart",
      ["render", "restart fixture-gateway.service", "stop fixture-gateway.service", "cleanup"],
    ],
    [
      "readiness",
      [
        "render",
        "restart fixture-gateway.service",
        "ready:0.4.9",
        "stop fixture-gateway.service",
        "cleanup",
      ],
    ],
  ])("stops only the install's service after %s fails", (failure, calls) => {
    const result = installActivation(failure);
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual(calls);
    expect(result.state).toBe("stopped");
    expect(result.output).not.toContain("UNSAFE_RENDER_CONTINUATION");
  });

  test("leaves the service running after successful activation", () => {
    const result = installActivation();
    expect(result.status, result.output).toBe(0);
    expect(result.calls).toEqual([
      "render",
      "restart fixture-gateway.service",
      "ready:0.4.9",
      "prune",
      "installed",
      "cleanup",
    ]);
    expect(result.state).toBe("active");
  });

  test("a later pruning failure does not stop the already healthy service", () => {
    const result = installActivation("prune");
    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([
      "render",
      "restart fixture-gateway.service",
      "ready:0.4.9",
      "prune",
      "cleanup",
    ]);
    expect(result.state).toBe("active");
  });
});

describe("hardened-gateway.sh helpers", () => {
  test("Node is held to the root package's source engines range", () => {
    const versions = [
      "24.15.9",
      "24.16.0",
      "24.22.0",
      "24.22.1",
      "24.23.0",
      "25.0.0",
      "25.9.0",
      "26.0.0",
      "26.1.0",
      "26.12.0",
      "26.12.1",
      "26.13.0",
      "27.0.0",
      "24.16.0-rc.1",
      "26.1.0-rc.1",
      "24",
      "unknown",
      "",
    ];
    const res = sourced(`
      for v in ${versions.map((v) => `'${v}'`).join(" ")}; do
        if node_version_supported "$v"; then echo "ok:$v"; else echo "no:$v"; fi
      done
    `);
    const range = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).engines.node;
    expect(range).toBe(">=24.22.1 <25 || >=26.12.1");
    expect(res.stdout.trim().split("\n")).toEqual(
      versions.map((v) =>
        /^\d+\.\d+\.\d+$/.test(v) && satisfiesSourceRange(v) ? `ok:${v}` : `no:${v}`,
      ),
    );
  });

  test("refs are held to the characters refs use", () => {
    const res = sourced(`
      for ref in v0.4.9 main feat/root-copy 0123456789abcdef0123456789abcdef01234567 '' -x a..b 'a b' 'a;b' '$(id)'; do
        if valid_ref "$ref"; then echo "ok:$ref"; else echo "no:$ref"; fi
      done
    `);
    expect(res.stdout.trim().split("\n")).toEqual([
      "ok:v0.4.9",
      "ok:main",
      "ok:feat/root-copy",
      "ok:0123456789abcdef0123456789abcdef01234567",
      "no:",
      "no:-x",
      "no:a..b",
      "no:a b",
      "no:a;b",
      "no:$(id)",
    ]);
  });

  test("an older release is told apart by its version number", () => {
    const res = sourced(`
      for pair in "0.4.8 0.4.9" "0.4.10 0.4.9" "0.4.9 0.4.9" "0.3.12 0.4.0" "1.0.0 0.9.9" "0.4.9-beta.1 0.4.9" "main 0.4.9"; do
        set -- $pair
        if version_older "$1" "$2"; then echo "older:$1<$2"; else echo "not:$1<$2"; fi
      done
    `);
    expect(res.stdout.trim().split("\n")).toEqual([
      "older:0.4.8<0.4.9",
      "not:0.4.10<0.4.9",
      "not:0.4.9<0.4.9",
      "older:0.3.12<0.4.0",
      "not:1.0.0<0.9.9",
      "not:0.4.9-beta.1<0.4.9",
      "not:main<0.4.9",
    ]);
  });

  test("versions sort by number, not by text", () => {
    const res = sourced(`printf 'v0.10.0\\nv0.9.1\\nv0.4.12\\nv1.0.0\\nv0.4.9\\n' | sort_versions`);
    expect(res.stdout.trim().split("\n")).toEqual([
      "v0.4.9",
      "v0.4.12",
      "v0.9.1",
      "v0.10.0",
      "v1.0.0",
    ]);
  });

  test("the newest stable release is read from the repository, and a fetch lands on it", () => {
    const origin = join(scratch, "origin");
    mkdirSync(origin);
    const git = (...args) =>
      execFileSync("git", ["-C", origin, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "fixture",
          GIT_AUTHOR_EMAIL: "maya@example.com",
          GIT_COMMITTER_NAME: "fixture",
          GIT_COMMITTER_EMAIL: "maya@example.com",
        },
      });
    git("init", "-q");
    for (const tag of ["v0.4.8", "v0.4.10", "v0.5.0-rc.1"]) {
      writeFileSync(join(origin, "release.txt"), `${tag}\n`);
      git("add", "release.txt");
      git("-c", "commit.gpgsign=false", "commit", "-q", "-m", tag);
      git("-c", "tag.gpgsign=false", "tag", tag);
    }
    const checkout = join(scratch, "checkout");
    const res = sourced(`
      REPO_URL="file://${origin}"
      REF="$(newest_stable_tag "$REPO_URL")"
      echo "ref:$REF"
      fetch_checkout "${checkout}"
      cat "${checkout}/release.txt"
    `);
    expect(res.status, res.output).toBe(0);
    expect(res.stdout).toContain("ref:v0.4.10");
    expect(readFileSync(join(checkout, "release.txt"), "utf8")).toBe("v0.4.10\n");
    expect(execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" })).toBe(
      git("rev-parse", "v0.4.10"),
    );
  });

  test.skipIf(!LINUX)("a path another account can change, or a link to one, is named", () => {
    const open = join(scratch, "open-dir");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const envLink = join(scratch, "env-link");
    symlinkSync("/usr/bin/env", envLink);
    const res = sourced(`
      if root_controlled "${open}"; then echo "open:yes"; else echo "open:no:$UNSAFE_PATH"; fi
      if root_controlled "${envLink}"; then echo "link:yes"; else echo "link:no:$UNSAFE_PATH"; fi
    `);
    expect(res.status, res.output).toBe(0);
    expect(res.stdout).toContain(`open:no:${open}`);
    expect(res.stdout).toContain(`link:no:${envLink}`);
  });

  // A positive case needs a path root really owns. Inside a user namespace
  // (a systemd user service with ProtectSystem=, some sandboxes) the host's
  // root-owned files appear owned by the overflow user, so no such path
  // exists there and the case cannot be stated.
  test.skipIf(!LINUX || !rootOwnedChain("/usr/bin/env"))("a root-owned path passes", () => {
    const res = sourced(`
      env_path="$(readlink -f /usr/bin/env)"
      if root_controlled "$env_path"; then echo "env:yes"; else echo "env:no:$UNSAFE_PATH"; fi
    `);
    expect(res.status, res.output).toBe(0);
    // Like require_node, check the resolved executable: /usr/bin/env can
    // itself be a symlink, whose mode is 777 even when its target is safe.
    expect(res.stdout).toContain("env:yes");
  });

  test("an earlier dedicated gateway's unit gives up its port and passphrase path", () => {
    const unit = join(scratch, "legacy.service");
    writeFileSync(
      unit,
      [
        "[Service]",
        "ExecStart=/home/maya/.local/bin/omnesis gateway serve",
        "LoadCredential=omnesis-keyring-passphrase:/home/maya/.config/omnesis/hardened-gateway.pass",
        'Environment="OMNESIS_GATEWAY_PORT=8443"',
        "",
      ].join("\n"),
    );
    const res = sourced(`
      UNIT_PATH="${unit}"
      read_legacy_unit
      echo "pass:$LEGACY_PASS"
      echo "port:$CONF_PORT"
    `);
    expect(res.status, res.output).toBe(0);
    expect(res.stdout).toContain("pass:/home/maya/.config/omnesis/hardened-gateway.pass");
    expect(res.stdout).toContain("port:8443");
  });

  test("the install record round-trips", () => {
    const etc = join(scratch, "etc");
    const res = sourced(`
      ETC_DIR="${etc}"
      INSTALL_ENV="${etc}/install.env"
      CONF_REPO_URL=https://github.com/omnesis-dev/Omnesis CONF_PORT=8443 CONF_KEYRING=passphrase
      write_install_env
      CONF_REPO_URL= CONF_PORT= CONF_KEYRING=
      read_install_env
      echo "$CONF_REPO_URL $CONF_PORT $CONF_KEYRING"
    `);
    expect(res.status, res.output).toBe(0);
    expect(res.stdout.trim()).toBe("https://github.com/omnesis-dev/Omnesis 8443 passphrase");
  });

  test.skipIf(!LINUX)(
    "switching moves current and previous, and pruning keeps just those two",
    () => {
      const root = join(scratch, "opt");
      const releases = join(root, "releases");
      for (const name of ["v0.4.8-aaaaaaaaaaaa", "v0.4.9-bbbbbbbbbbbb", "v0.4.10-cccccccccccc"]) {
        mkdirSync(join(releases, name), { recursive: true });
      }
      symlinkSync(join(releases, "v0.4.8-aaaaaaaaaaaa"), join(root, "current"));
      const res = sourced(`
      RELEASE_ROOT="${root}" RELEASES="${releases}" CURRENT="${root}/current" PREVIOUS="${root}/previous"
      switch_current "${releases}/v0.4.9-bbbbbbbbbbbb"
      switch_current "${releases}/v0.4.10-cccccccccccc"
      prune_releases
    `);
      expect(res.status, res.output).toBe(0);
      expect(readlinkSync(join(root, "current"))).toBe(join(releases, "v0.4.10-cccccccccccc"));
      expect(readlinkSync(join(root, "previous"))).toBe(join(releases, "v0.4.9-bbbbbbbbbbbb"));
      expect(existsSync(join(releases, "v0.4.8-aaaaaaaaaaaa"))).toBe(false);
      expect(existsSync(join(root, ".current-new"))).toBe(false);
    },
  );

  test.skipIf(!LINUX)(
    "a missing or dangling link names no release, so a first switch keeps no previous",
    () => {
      const root = join(scratch, "first-switch");
      const releases = join(root, "releases");
      mkdirSync(join(releases, "v0.4.9-bbbbbbbbbbbb"), { recursive: true });
      symlinkSync(join(releases, "gone"), join(root, "dangling"));
      // The last line is what a failed first update does: it puts back the
      // `previous` it read before switching.
      const res = sourced(`
      RELEASE_ROOT="${root}" RELEASES="${releases}" CURRENT="${root}/current" PREVIOUS="${root}/previous"
      printf 'missing=[%s] dangling=[%s]\\n' "$(link_target "$PREVIOUS")" "$(link_target "${root}/dangling")"
      update_previous="$(link_target "$PREVIOUS")"
      switch_current "${releases}/v0.4.9-bbbbbbbbbbbb"
      set_previous "$update_previous"
    `);
      expect(res.status, res.output).toBe(0);
      expect(res.stdout).toContain("missing=[] dangling=[]");
      expect(readlinkSync(join(root, "current"))).toBe(join(releases, "v0.4.9-bbbbbbbbbbbb"));
      expect(() => lstatSync(join(root, "previous"))).toThrow();
    },
  );
});

describe("hardened-gateway.sh guards around what root runs", () => {
  test.skipIf(!LINUX)("the hand-over takes only this script's own fetch directory", () => {
    const root = join(scratch, "guard-root");
    mkdirSync(join(root, ".fetch-42"), { recursive: true });
    const res = sourced(`
      RELEASE_ROOT="${root}"
      for path in /home/maya/checkout "${root}/.fetch-abc" "${root}/.fetch-12/../x" "${root}/.fetch-42"; do
        ( require_fetched_checkout "$path" ) 2>&1 | head -n 1
      done
    `);
    const lines = res.stdout.trim().split("\n");
    expect(lines.slice(0, 3)).toEqual(
      Array(3).fill(
        "error: --from-checkout takes only the directory this script fetched a release into.",
      ),
    );
    // The right shape, but not a directory root made and closed.
    expect(lines[3]).toContain("is not a directory root fetched a release into");
  });

  test.skipIf(IS_ROOT || !LINUX)(
    "a passphrase is copied only from a plain file, never through a link, a pipe or an oversized file",
    () => {
      const dir = join(scratch, "pass");
      mkdirSync(dir);
      writeFileSync(join(dir, "plain"), "a-fictional-passphrase\n");
      symlinkSync(join(dir, "plain"), join(dir, "link"));
      writeFileSync(join(dir, "huge"), "x".repeat(5000));
      execFileSync("mkfifo", [join(dir, "pipe")]);
      const res = sourced(`
        NODE_BIN="$(command -v node)"
        for name in plain link huge pipe; do
          if ( copy_passphrase "${dir}/$name" "${dir}/out-$name" ) >/dev/null 2>&1; then
            echo "copied:$name"
          else
            echo "refused:$name"
          fi
        done
        stat -c '%a' "${dir}/out-plain.tmp"
      `);
      expect(res.stdout.trim().split("\n")).toEqual([
        "copied:plain",
        "refused:link",
        "refused:huge",
        "refused:pipe",
        "600",
      ]);
      expect(readFileSync(join(dir, "out-plain.tmp"), "utf8")).toBe("a-fictional-passphrase\n");
    },
  );

  test("root's environment is reset before anything runs, keeping what the script reads", () => {
    const res = spawnSync(
      "sh",
      [
        "-c",
        `. "$SCRIPT"\nsanitize_environment\nprintf '%s|%s|%s|%s|%s|%s|%s\\n' "$PATH" "$HOME" "\${GIT_DIR:-unset}" "\${NODE_OPTIONS:-unset}" "\${OMNESIS_GIT_TOKEN:-unset}" "\${https_proxy:-unset}" "$GIT_CONFIG_GLOBAL"`,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          SCRIPT: script,
          OMNESIS_HARDENED_SOURCE_ONLY: "1",
          HOME: "/home/maya",
          GIT_DIR: "/home/maya/elsewhere",
          NODE_OPTIONS: "--require /home/maya/preload.js",
          OMNESIS_GIT_TOKEN: "fictional-token",
          https_proxy: "http://proxy.example.com:3128",
        },
      },
    );
    expect(res.stdout.trim()).toBe(
      [
        "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "/root",
        "unset",
        "unset",
        "fictional-token",
        "http://proxy.example.com:3128",
        "/dev/null",
      ].join("|"),
    );
  });
});
