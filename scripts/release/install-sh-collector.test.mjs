// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Drives the real installer's `--collector` role against fakes: a local git
 * remote carrying a release tag, an `npm` that writes a recording CLI shim
 * instead of installing anything, and a pseudo-terminal for the prompts the
 * role reads from `/dev/tty`.
 *
 * The seam is the shim: a source install always runs the CLI through
 * the exact checkout’s `tsx/dist/loader.mjs` preload, so a recorder written there sees every
 * command the installer issues, with its arguments. It also stands in for the
 * collector daemon: registering the service writes the pairing record a real
 * collector writes once the gateway has accepted it, which is what the
 * installer waits on.
 */

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  callStartingWith,
  createFixture,
  destroyFixture,
  fixturePath,
  HAS_PTY,
  installer,
  runInstaller as runInstallerRaw,
  runInstallerOnTty as runInstallerOnTtyRaw,
  writeExecutable,
} from "./installer-harness.mjs";

/** A gateway on some other machine, and the certificate it serves. */
const GATEWAY_URL = "https://gateway.example.com:7600";
const GATEWAY_FP = "a".repeat(64);
const PAIRING_CODE = "K7QX2M9ZB4";
/** What the fake collector daemon reports its device is called. */
const DEVICE_NAME = "field-station";
/**
 * The name the installer asks to pair as, from the machine's name — a Mac's,
 * as `hostname` reports it, with the Bonjour `.local` the device name drops.
 */
const PAIR_NAME = "field-station-collector";

/**
 * The recording CLI shim. Invoked as `<shim> <entry.ts> <cli args...>` through
 * the wrapper the installer writes, so the first argument is dropped.
 *
 * `service install` doubles as the collector daemon: it writes the pairing
 * record the daemon writes once the gateway accepts its token, unless the test
 * asked for a collector that never gets there.
 */
const CLI_SHIM = `#!/bin/sh
shift 2>/dev/null || true
# pair --help answers before anything is logged, as the real CLI's does; a
# test can drop --name or --code-file to stand in for a release from before it.
if [ "$1" = pair ] && [ "$2" = --help ]; then
  [ -n "$OMNESIS_TEST_PAIR_NO_NAME" ] || echo "  --name  Name this device"
  [ -n "$OMNESIS_TEST_PAIR_NO_CODE_FILE" ] || echo "  --code-file  Read the code from a file"
  exit 0
fi
# Likewise \`gateway --help\`, which lists no access-token in a release before it.
if [ "$1" = gateway ] && [ "$2" = --help ]; then
  echo "  serve  Start the gateway daemon"
  [ -n "$OMNESIS_TEST_NO_ACCESS_TOKEN" ] || echo "  access-token  The Cloudflare Access service token"
  exit 0
fi
printf '%s\\n' "$*" >> "$OMNESIS_TEST_CALLS"
case "$1" in
  --version) echo "0.10.0" ;;
  keyring)
    case "$2" in
      status)
        if [ "\${OMNESIS_TEST_KEYRING:-locked}" = ready ]; then
          echo '{"store":{"available":true,"secure":true}}'
        else
          echo '{"store":{"available":false,"secure":false,"detail":"no usable keyring"}}'
        fi
        ;;
      *) : ;;
    esac
    ;;
  devices)
    if [ "$2" = discover ]; then
      if [ -n "\${OMNESIS_TEST_DISCOVER:-}" ]; then cat "$OMNESIS_TEST_DISCOVER"; else echo '{"found":false}'; fi
    fi
    ;;
  pair)
  prev=""
  for arg in "$@"; do
    if [ "$prev" = "--code-file" ]; then
      printf '%s %s\n' "$(ls -ln "$arg" | cut -c1-10)" "$(cat "$arg")" >> "$OMNESIS_TEST_CALLS.codes"
    fi
    prev="$arg"
  done
    if [ -t 0 ]; then printf 'pair stdin is a tty\n' >> "$OMNESIS_TEST_CALLS"; fi
    if [ -n "\${OMNESIS_TEST_PAIR_FAIL:-}" ]; then
      # The value is the exit status, so a test can drive the CLI's real
      # EXIT_GATEWAY_DOWN (64) and not only a generic refusal. "1" keeps its
      # existing meaning: a code the gateway saw and rejected.
      if [ "\${OMNESIS_TEST_PAIR_FAIL}" = 64 ]; then
        echo "Cannot reach the gateway. Check that it is running, and that its port is reachable from here." >&2
        exit 64
      fi
      echo "Invalid or expired pairing code." >&2
      exit 1
    fi
    mkdir -p "$HOME/.config/omnesis"
    printf 'fake-device-token\\n' > "$HOME/.config/omnesis/collector-token"
    ;;
  gateway)
    if [ "$2" = access-token ] && [ -n "\${OMNESIS_TEST_ACCESS_TOKEN_SET_FAILS:-}" ]; then
      echo "The Cloudflare Access client secret must be 1 to 1024 visible ASCII characters, with no spaces." >&2
      exit 2
    fi
    ;;
  service)
    if [ "$2" = install ] && [ -n "\${OMNESIS_TEST_COLLECTOR_ONLINE:-}" ]; then
      mkdir -p "$HOME/.config/omnesis"
      printf '{"state":"paired","deviceName":"${DEVICE_NAME}","gatewayUrl":"%s","tokenFingerprint":"0123456789abcdef","lastAuthenticatedAt":1,"unauthorizedAt":null,"repairCommand":null}\\n' \\
        "$OMNESIS_TEST_COLLECTOR_ONLINE" > "$HOME/.config/omnesis/collector-pairing-state.json"
    fi
    ;;
  *) : ;;
esac
exit 0
`;

/**
 * The default for this suite: a collector that reaches the gateway it was
 * pointed at. Tests that want the other outcomes override the variable.
 */
const runInstaller = (name, args, extraEnv = {}) =>
  runInstallerRaw(name, args, { OMNESIS_TEST_COLLECTOR_ONLINE: GATEWAY_URL, ...extraEnv });
const runInstallerOnTty = (name, args, answers, extraEnv = {}) =>
  runInstallerOnTtyRaw(name, args, answers, {
    OMNESIS_TEST_COLLECTOR_ONLINE: GATEWAY_URL,
    ...extraEnv,
  });

/** Write a `devices discover --json` answer for the shim to serve. */
function discoveryAnswer(name, body) {
  const path = fixturePath(`discover-${name}.json`);
  writeFileSync(path, `${JSON.stringify(body)}\n`);
  return path;
}

beforeEach(() => {
  createFixture({ name: "collector", versions: ["0.10.0"], cliShim: CLI_SHIM });
  writeExecutable(
    fixturePath("fake-bin", "hostname"),
    '#!/bin/sh\ncase "${1:-}" in -s) echo Field-Station ;; *) echo Field-Station.local ;; esac\n',
  );
});

afterEach(destroyFixture);

/** The flag set every collector test shares: no keyring, no code prompt. */
const CODED = ["--collector", "--no-keyring", "--code", PAIRING_CODE];

describe("install.sh --collector: the happy path", () => {
  test.skipIf(!HAS_PTY)("--no-prompt isolates the pairing CLI from terminal input", () => {
    const run = runInstallerOnTty(
      "no-prompt-stdin",
      [
        ...CODED,
        "--no-prompt",
        "--gateway-url",
        GATEWAY_URL,
        "--trust-fingerprint",
        `sha256:${GATEWAY_FP}`,
      ],
      [],
    );
    expect(run.status, run.output).toBe(0);
    expect(run.calls).not.toContain("pair stdin is a tty");
    expect(callStartingWith(run.calls, "pair ")).toContain("pair --code-file <file>");
    expect(run.pairCodeFiles.map((file) => file.code)).toEqual([PAIRING_CODE]);
  });

  test("with a CLI release from before `pair --name`, pairs without it", () => {
    // The installer is always the newest; the CLI it installs is the newest
    // release, which can predate a flag the installer knows.
    const run = runInstaller(
      "older-cli",
      [...CODED, "--gateway-url", GATEWAY_URL, "--trust-fingerprint", `sha256:${GATEWAY_FP}`],
      { OMNESIS_TEST_PAIR_NO_NAME: "1", OMNESIS_TEST_PAIR_NO_CODE_FILE: "1" },
    );

    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair ${PAIRING_CODE} --gateway-url ${GATEWAY_URL} ` +
        `--trust-fingerprint sha256:${GATEWAY_FP} ` +
        `--save ${join(run.configDir, "collector-token")}`,
    );
  });

  test("pairs, registers the collector unit, and reports the device online", () => {
    const run = runInstaller("happy", [
      ...CODED,
      "--gateway-url",
      GATEWAY_URL,
      "--trust-fingerprint",
      `sha256:${GATEWAY_FP}`,
    ]);

    expect(run.status).toBe(0);
    // The exact vector: the code, the gateway it was told to trust and how to
    // verify it, and the file the daemon will authenticate from.
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--trust-fingerprint sha256:${GATEWAY_FP} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
    // The unit carries the gateway URL, because a daemon starts with a minimal
    // environment and would otherwise browse for a gateway on every start.
    expect(callStartingWith(run.calls, "service install")).toBe(
      `service install collector --env OMNESIS_GATEWAY_URL=${GATEWAY_URL} --exec ${run.wrapper}`,
    );
    // No local gateway on this machine: exactly one unit, and no model.
    expect(run.calls.filter((call) => call.startsWith("service install"))).toHaveLength(1);
    expect(run.calls.some((call) => call.startsWith("model install"))).toBe(false);
    expect(run.output).toContain(`Collector ${DEVICE_NAME} is online.`);
    expect(run.output).toContain(`omnesis sources add --device '${DEVICE_NAME}'`);
    // Only the gateway host mints pairing codes, so no phone step here.
    expect(run.output).not.toContain("Pair a phone");
    expect(run.output).not.toContain("Connect your browser");
  });

  test("a run without a fingerprint pairs without pinning one", () => {
    const run = runInstaller("nofp", [...CODED, "--gateway-url", GATEWAY_URL]);
    expect(run.status).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
  });

  test("a trailing slash on the gateway URL never reaches the CLI", () => {
    const run = runInstaller("slash", [...CODED, "--gateway-url", `${GATEWAY_URL}/`]);
    expect(run.status).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toContain(`--gateway-url ${GATEWAY_URL} `);
  });

  test("a keyring-backed collector mints its own storage keys before pairing", () => {
    const run = runInstaller(
      "storage-keys",
      ["--collector", "--code", PAIRING_CODE, "--gateway-url", GATEWAY_URL],
      { OMNESIS_TEST_KEYRING: "ready" },
    );
    expect(run.status).toBe(0);
    const init = run.calls.indexOf("keyring init");
    const storageInit = run.calls.indexOf("keyring storage-init --host collector");
    const pair = run.calls.findIndex((call) => call.startsWith("pair "));
    expect(init).toBeGreaterThanOrEqual(0);
    // The collector's keys, not the gateway's, minted after the root key and
    // before the daemon can sync anything.
    expect(storageInit).toBeGreaterThan(init);
    expect(storageInit).toBeLessThan(pair);
    expect(run.output).toContain("Storage:  encrypted at rest (this collector's own keys)");
  });

  test("--no-keyring prepares no storage keys and says the stores are plaintext", () => {
    const run = runInstaller("plaintext", [...CODED, "--gateway-url", GATEWAY_URL]);
    expect(run.status).toBe(0);
    expect(run.calls.some((call) => call.startsWith("keyring storage-init"))).toBe(false);
    expect(run.output).toContain("Storage:  plaintext (no keyring)");
  });

  test("the collector unit carries the passphrase wiring this run armed", () => {
    const passFile = fixturePath("keyring.pass");
    writeFileSync(passFile, "test-passphrase\n");
    const run = runInstaller(
      "passphrase",
      [
        "--collector",
        "--code",
        PAIRING_CODE,
        "--gateway-url",
        GATEWAY_URL,
        "--keyring-passphrase-file",
        passFile,
      ],
      { OMNESIS_TEST_KEYRING: "locked" },
    );
    expect(run.status).toBe(0);
    const install = callStartingWith(run.calls, "service install");
    expect(install).toContain("service install collector");
    expect(install).toContain("--secret-store passphrase");
    expect(install).toContain(passFile);
    // The storage keys are sealed by the same passphrase backend.
    expect(run.calls).toContain("keyring storage-init --host collector --backend passphrase");
    expect(run.output).toContain("Storage:  encrypted at rest (this collector's own keys)");
  });
});

describe("install.sh --collector: finding the gateway", () => {
  test.skipIf(!HAS_PTY)("a discovered gateway is confirmed before anything is paired", () => {
    const run = runInstallerOnTty(
      "discover-yes",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE],
      ["y"],
      {
        OMNESIS_TEST_DISCOVER: discoveryAnswer("hit", {
          found: true,
          url: GATEWAY_URL,
          name: "gateway-host",
          fingerprint: `sha256:${GATEWAY_FP}`,
        }),
      },
    );

    expect(run.status).toBe(0);
    expect(run.output).toContain(`Found gateway-host at ${GATEWAY_URL}`);
    expect(run.output).toContain(`sha256:${GATEWAY_FP}`);
    // The advertised fingerprint becomes the pin: verifying what answered is
    // strictly better than trusting it on sight.
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--trust-fingerprint sha256:${GATEWAY_FP} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
  });

  test.skipIf(!HAS_PTY)("a fingerprint the operator brought outranks the advertised one", () => {
    const typed = "b".repeat(64);
    const run = runInstallerOnTty(
      "discover-pin",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE, "--trust-fingerprint", typed],
      ["y"],
      {
        OMNESIS_TEST_DISCOVER: discoveryAnswer("hit", {
          found: true,
          url: GATEWAY_URL,
          name: "gateway-host",
          fingerprint: `sha256:${GATEWAY_FP}`,
        }),
      },
    );
    expect(run.status).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toContain(`--trust-fingerprint ${typed}`);
  });

  test.skipIf(!HAS_PTY)("declining the discovered gateway pairs nothing", () => {
    const run = runInstallerOnTty(
      "discover-no",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE],
      ["n"],
      {
        OMNESIS_TEST_DISCOVER: discoveryAnswer("hit", {
          found: true,
          url: GATEWAY_URL,
          name: "gateway-host",
          fingerprint: `sha256:${GATEWAY_FP}`,
        }),
      },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("Stopped without pairing");
    expect(run.output).toContain("--gateway-url <url>");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
  });

  test.skipIf(!HAS_PTY)("a gateway advertising no fingerprint is paired without a pin", () => {
    const run = runInstallerOnTty(
      "discover-nofp",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE],
      ["y"],
      {
        OMNESIS_TEST_DISCOVER: discoveryAnswer("nofp", {
          found: true,
          url: GATEWAY_URL,
          name: "gateway-host",
        }),
      },
    );
    expect(run.status).toBe(0);
    expect(run.output).toContain("(none advertised)");
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
  });

  test("a record that answers without a URL is nothing at all", () => {
    const run = runInstaller(
      "discover-nourl",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE],
      { OMNESIS_TEST_DISCOVER: discoveryAnswer("nourl", { found: true, name: "gateway-host" }) },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("No gateway answered on this LAN");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("nothing on the LAN is an honest refusal, not a guess", () => {
    const run = runInstaller("discover-miss", [
      "--collector",
      "--no-keyring",
      "--code",
      PAIRING_CODE,
    ]);
    expect(run.status).toBe(1);
    expect(run.output).toContain("No gateway answered on this LAN");
    expect(run.output).toContain("--gateway-url https://<gateway-host>:7600");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("a hit with no terminal to confirm it on refuses and names the flag", () => {
    const run = runInstaller(
      "discover-notty",
      ["--collector", "--no-keyring", "--code", PAIRING_CODE],
      {
        OMNESIS_TEST_DISCOVER: discoveryAnswer("hit", {
          found: true,
          url: GATEWAY_URL,
          name: "gateway-host",
          fingerprint: `sha256:${GATEWAY_FP}`,
        }),
      },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain(`--gateway-url ${GATEWAY_URL}`);
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });
});

describe("install.sh --collector: the pairing code", () => {
  test.skipIf(!HAS_PTY)("is asked for on the terminal when no --code was given", () => {
    const run = runInstallerOnTty(
      "code-prompt",
      ["--collector", "--no-keyring", "--gateway-url", GATEWAY_URL],
      [PAIRING_CODE],
    );
    expect(run.status).toBe(0);
    expect(run.output).toContain("omnesis devices pair --kind collector");
    expect(callStartingWith(run.calls, "pair ")).toContain("pair --code-file <file> ");
    expect(run.pairCodeFiles.map((file) => file.code)).toEqual([PAIRING_CODE]);
  });

  test.skipIf(!HAS_PTY)("an empty answer stops rather than pairing with nothing", () => {
    const run = runInstallerOnTty(
      "code-empty",
      ["--collector", "--no-keyring", "--gateway-url", GATEWAY_URL],
      [""],
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("No pairing code entered");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("no terminal and no --code is a refusal that names --code", () => {
    const run = runInstaller("code-notty", [
      "--collector",
      "--no-keyring",
      "--gateway-url",
      GATEWAY_URL,
    ]);
    expect(run.status).toBe(1);
    expect(run.output).toContain("No terminal to ask for the pairing code");
    expect(run.output).toContain("--code <code>");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
  });

  test("a refused code stops before anything is registered", () => {
    const run = runInstaller("code-bad", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_PAIR_FAIL: "1",
    });
    expect(run.status).toBe(1);
    expect(run.output).toContain("Pairing failed");
    expect(run.output).toContain("omnesis devices pair --kind collector");
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
  });

  test("an unreachable gateway is not blamed on the pairing code", () => {
    const run = runInstaller("code-gateway-down", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_PAIR_FAIL: "64",
    });
    expect(run.status).toBe(1);
    // The redeem never reached the gateway, so the code was not consumed.
    // Advising a fresh one sends the operator round in a circle, re-minting
    // codes while the port stays shut.
    expect(run.output).toContain("could not be reached");
    expect(run.output).toContain("your code was not used");
    expect(run.output).not.toContain("single-use and short-lived");
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
  });
});

describe("install.sh --collector: the pairing code from a file", () => {
  const ROLE = ["--collector", "--no-keyring", "--gateway-url", GATEWAY_URL];

  function codeFile(name, mode = 0o600, content = `${PAIRING_CODE}\n`) {
    const path = fixturePath(`pairing-code-${name}`);
    writeFileSync(path, content, { mode });
    chmodSync(path, mode);
    return path;
  }

  function expectCodeOnNoCommandLine(run) {
    expect(run.pairCodeFiles).toEqual([{ mode: "-rw-------", code: PAIRING_CODE }]);
    for (const call of run.rawCalls) expect(call).not.toContain(PAIRING_CODE);
    expect(readdirSync(run.configDir).filter((name) => name.startsWith(".pairing-code"))).toEqual(
      [],
    );
  }

  test("--code-file pairs with the code on no command line", () => {
    const run = runInstaller("code-file", [...ROLE, "--code-file", codeFile("flag")]);
    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
    expectCodeOnNoCommandLine(run);
  });

  test("with a CLI release from before `pair --code-file`, hands it the code it read as before", () => {
    const run = runInstaller("code-file-older-cli", [...ROLE, "--code-file", codeFile("older")], {
      OMNESIS_TEST_PAIR_NO_CODE_FILE: "1",
    });
    expect(run.status, run.output).toBe(0);
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair ${PAIRING_CODE} --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
    expect(run.pairCodeFiles).toEqual([]);
  });

  test("OMNESIS_PAIRING_CODE_FILE does the same", () => {
    const run = runInstaller("code-file-env", ROLE, {
      OMNESIS_PAIRING_CODE_FILE: codeFile("env"),
    });
    expect(run.status, run.output).toBe(0);
    expectCodeOnNoCommandLine(run);
  });

  test("even a code given with --code reaches the CLI through a file", () => {
    const run = runInstaller("code-flag-file", [...ROLE, "--code", PAIRING_CODE]);
    expect(run.status, run.output).toBe(0);
    expect(run.pairCodeFiles).toEqual([{ mode: "-rw-------", code: PAIRING_CODE }]);
    expect(callStartingWith(run.rawCalls, "pair ")).not.toContain(PAIRING_CODE);
  });

  test("the private copy gets a random name, created exclusively, not one a planted file could take", () => {
    const run = runInstaller("code-file-random", [...ROLE, "--code", PAIRING_CODE]);
    expect(run.status, run.output).toBe(0);
    const pair = callStartingWith(run.rawCalls, "pair ");
    const copy = /--code-file (\S+)/.exec(pair)?.[1] ?? "";
    expect(copy).toMatch(/\.pairing-code\.[A-Za-z0-9]{6,}$/);
    expect(copy).not.toMatch(/\.pairing-code\.\d+$/);
    // Removed once the redeem returns.
    expect(existsSync(copy)).toBe(false);
  });

  test("the private copy is removed when the redeem fails too", () => {
    const run = runInstaller("code-file-pair-fails", [...ROLE, "--code", PAIRING_CODE], {
      OMNESIS_TEST_PAIR_FAIL: "1",
    });
    expect(run.status).toBe(1);
    const copy = /--code-file (\S+)/.exec(callStartingWith(run.rawCalls, "pair "))?.[1] ?? "";
    expect(copy).not.toBe("");
    expect(existsSync(copy)).toBe(false);
  });

  test("a file other users can read, an empty one, or two codes are refused", () => {
    const refuse = (name, args, needle) => {
      const run = runInstaller(name, args);
      expect(run.status).toBe(1);
      expect(run.output).toContain(needle);
      expect(run.calls).toEqual([]);
      expect(run.output).not.toContain(PAIRING_CODE);
    };
    refuse(
      "code-file-readable",
      [...ROLE, "--code-file", codeFile("readable", 0o644)],
      "is open to other users",
    );
    refuse(
      "code-file-group",
      [...ROLE, "--code-file", codeFile("group", 0o640)],
      "is open to other users",
    );
    refuse("code-file-empty", [...ROLE, "--code-file", codeFile("empty", 0o600, "\n")], "is empty");
    refuse(
      "code-file-missing",
      [...ROLE, "--code-file", fixturePath("no-such-code")],
      "is not a readable file",
    );
    refuse(
      "code-file-and-code",
      [...ROLE, "--code", PAIRING_CODE, "--code-file", codeFile("both")],
      "--code and --code-file both name the pairing code",
    );
    refuse(
      "code-file-no-role",
      ["--code-file", codeFile("no-role")],
      "--code-file is only meaningful with --collector",
    );
  });
});

describe("install.sh --collector: degrading honestly", () => {
  test("--no-service pairs and hands back the command to run the daemon", () => {
    const run = runInstaller("noservice", [...CODED, "--gateway-url", GATEWAY_URL, "--no-service"]);
    expect(run.status).toBe(0);
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(true);
    expect(run.calls.some((call) => call.startsWith("service install"))).toBe(false);
    expect(run.output).toContain(`OMNESIS_GATEWAY_URL=${GATEWAY_URL} omnesis collector run`);
    expect(run.output).not.toContain("is online.");
  });

  test("a headless collector with no keyring is offered the flag it can accept", () => {
    // A collector host holds a device token worth sealing, and headless is
    // where no OS keyring exists — so the remedy names the passphrase file
    // rather than the client-install wording, which refuses that flag.
    const run = runInstaller(
      "keyring-remedy",
      ["--collector", "--code", PAIRING_CODE, "--gateway-url", GATEWAY_URL],
      { OMNESIS_TEST_KEYRING: "locked" },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("--keyring-passphrase-file <abs-path>");
    expect(run.output).toContain("--no-keyring");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("a pairing record an earlier install left is not this run's evidence", () => {
    // Re-pairing the same machine to the same gateway is the repair flow; the
    // record from last time would otherwise satisfy the wait on its first poll.
    const home = fixturePath("home-stale-same");
    mkdirSync(join(home, ".config", "omnesis"), { recursive: true });
    writeFileSync(
      join(home, ".config", "omnesis", "collector-pairing-state.json"),
      `${JSON.stringify({
        state: "paired",
        deviceName: "an-earlier-install",
        gatewayUrl: GATEWAY_URL,
        tokenFingerprint: "0123456789abcdef",
        lastAuthenticatedAt: 1,
        unauthorizedAt: null,
        repairCommand: null,
      })}\n`,
    );
    const run = runInstaller("stale-same", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_COLLECTOR_ONLINE: "",
      OMNESIS_COLLECTOR_WAIT_SECONDS: "1",
    });
    expect(run.status).toBe(0);
    expect(run.output).not.toContain("an-earlier-install");
    expect(run.output).not.toContain("is online.");
  });

  test("a collector the gateway never accepts is not announced as online", () => {
    const run = runInstaller("offline", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_COLLECTOR_ONLINE: "",
      OMNESIS_COLLECTOR_WAIT_SECONDS: "1",
    });
    expect(run.status).toBe(0);
    expect(run.output).not.toContain("is online.");
    expect(run.output).toContain("omnesis service logs collector");
  });

  test("a pairing record about a different gateway is not this run's evidence", () => {
    const run = runInstaller("stale", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_COLLECTOR_ONLINE: "https://an-older-gateway.example.org:7600",
      OMNESIS_COLLECTOR_WAIT_SECONDS: "1",
    });
    expect(run.status).toBe(0);
    expect(run.output).not.toContain("is online.");
  });
});

describe("install.sh --collector: a gateway behind Cloudflare Access", () => {
  const ACCESS_URL = "https://omnesis.example.com";
  const ACCESS_ID = "0123456789abcdef0123456789abcdef.access";

  function secretFile(name) {
    const path = fixturePath(`access-secret-${name}`);
    writeFileSync(path, "fictional-access-secret\n", { mode: 0o600 });
    return path;
  }

  test("saves the service token before pairing, and pairs without a pin", () => {
    const secret = secretFile("happy");
    const run = runInstaller(
      "access",
      [
        ...CODED,
        "--gateway-url",
        ACCESS_URL,
        "--access-client-id",
        ACCESS_ID,
        "--access-client-secret-file",
        secret,
      ],
      { OMNESIS_TEST_COLLECTOR_ONLINE: ACCESS_URL },
    );
    expect(run.status, run.output).toBe(0);
    const set = `gateway access-token set --gateway-url ${ACCESS_URL} --id ${ACCESS_ID} --secret-file ${secret}`;
    expect(callStartingWith(run.calls, "gateway access-token")).toBe(set);
    expect(run.calls.indexOf(set)).toBeLessThan(
      run.calls.findIndex((call) => call.startsWith("pair ")),
    );
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${ACCESS_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
    // The secret is read from its file by the CLI; it never reaches an argument.
    expect(run.calls.join("\n")).not.toContain("fictional-access-secret");
  });

  test("without the Access flags no service token is saved and pairing is unchanged", () => {
    const run = runInstaller("no-access", [...CODED, "--gateway-url", GATEWAY_URL], {
      OMNESIS_TEST_COLLECTOR_ONLINE: GATEWAY_URL,
    });
    expect(run.status, run.output).toBe(0);
    expect(run.calls.some((call) => call.startsWith("gateway access-token"))).toBe(false);
    expect(run.output).not.toContain("Cloudflare Access");
    expect(callStartingWith(run.calls, "pair ")).toBe(
      `pair --code-file <file> --gateway-url ${GATEWAY_URL} ` +
        `--save ${join(run.configDir, "collector-token")} --name ${PAIR_NAME}`,
    );
  });

  test("a CLI release without `gateway access-token` stops the install before pairing", () => {
    const secret = secretFile("old-cli");
    const run = runInstaller(
      "access-old-cli",
      [
        ...CODED,
        "--gateway-url",
        ACCESS_URL,
        "--access-client-id",
        ACCESS_ID,
        "--access-client-secret-file",
        secret,
      ],
      { OMNESIS_TEST_NO_ACCESS_TOKEN: "1" },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("cannot save a Cloudflare Access service token");
    expect(run.calls.some((call) => call.startsWith("gateway access-token"))).toBe(false);
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("a token the CLI refuses to save stops the install before pairing", () => {
    const secret = secretFile("refused");
    const run = runInstaller(
      "access-save-fails",
      [
        ...CODED,
        "--gateway-url",
        ACCESS_URL,
        "--access-client-id",
        ACCESS_ID,
        "--access-client-secret-file",
        secret,
      ],
      { OMNESIS_TEST_ACCESS_TOKEN_SET_FAILS: "1" },
    );
    expect(run.status).toBe(1);
    expect(run.output).toContain("Could not save the Cloudflare Access service token");
    expect(run.calls.some((call) => call.startsWith("pair "))).toBe(false);
  });

  test("half a token, no gateway URL, an unreadable file or no collector role is refused", () => {
    const refuse = (name, args, needle) => {
      const run = runInstaller(name, args);
      expect(run.status).toBe(1);
      expect(run.output).toContain(needle);
      expect(run.calls).toEqual([]);
    };
    const secret = secretFile("refusals");
    refuse(
      "access-id-only",
      [...CODED, "--gateway-url", ACCESS_URL, "--access-client-id", ACCESS_ID],
      "--access-client-id needs --access-client-secret-file",
    );
    refuse(
      "access-file-only",
      [...CODED, "--gateway-url", ACCESS_URL, "--access-client-secret-file", secret],
      "--access-client-secret-file needs --access-client-id",
    );
    refuse(
      "access-no-url",
      [...CODED, "--access-client-id", ACCESS_ID, "--access-client-secret-file", secret],
      "needs --gateway-url",
    );
    refuse(
      "access-unreadable",
      [
        ...CODED,
        "--gateway-url",
        ACCESS_URL,
        "--access-client-id",
        ACCESS_ID,
        "--access-client-secret-file",
        fixturePath("no-such-secret"),
      ],
      "is not a readable file",
    );
    refuse(
      "access-docker",
      [
        ...CODED,
        "--docker",
        "--gateway-url",
        ACCESS_URL,
        "--access-client-id",
        ACCESS_ID,
        "--access-client-secret-file",
        secret,
      ],
      "configure a native collector",
    );
    refuse(
      "access-no-role",
      ["--access-client-id", ACCESS_ID, "--access-client-secret-file", secret],
      "only meaningful with --collector",
    );
  });
});

describe("install.sh --collector: refused combinations", () => {
  const refusal = (name, args, needle, extraEnv = {}) => {
    const run = runInstaller(name, args, extraEnv);
    expect(run.status).toBe(1);
    expect(run.output).toContain(needle);
    expect(run.calls).toEqual([]);
  };

  test("--collector is a role of its own, not a modifier on --client-only", () => {
    refusal(
      "with-client-only",
      ["--collector", "--client-only"],
      "--client-only cannot be combined",
    );
  });

  test("--port and --mkcert configure a local gateway this machine will not run", () => {
    refusal(
      "with-port",
      ["--collector", "--port", "8443"],
      "--port sets the port of a LOCAL gateway",
    );
    refusal("with-mkcert", ["--collector", "--mkcert"], "--mkcert provisions a certificate");
  });

  test("--embedder names a model a collector never downloads", () => {
    refusal(
      "with-embedder",
      ["--collector", "--embedder", "nomic-embed-text-v1.5.Q8_0"],
      "cannot be combined with --no-model, --client-only, --collector, --openclaw or --hermes",
    );
  });

  test("the collector flags mean nothing without the role", () => {
    refusal("url-alone", ["--gateway-url", GATEWAY_URL], "--gateway-url is only meaningful");
    refusal(
      "fp-alone",
      ["--trust-fingerprint", `sha256:${GATEWAY_FP}`],
      "--trust-fingerprint is only meaningful",
    );
    refusal("code-alone", ["--code", PAIRING_CODE], "--code is only meaningful");
  });

  test("the collector's own wait and discovery knobs must be numbers", () => {
    // Left unvalidated, a typo here surfaces as "No gateway answered on this
    // LAN" — a wrong diagnosis of a mistyped environment variable.
    refusal(
      "bad-wait",
      [...CODED, "--gateway-url", GATEWAY_URL],
      "OMNESIS_COLLECTOR_WAIT_SECONDS must be a positive whole number",
      { OMNESIS_COLLECTOR_WAIT_SECONDS: "soon" },
    );
    refusal(
      "bad-discover",
      [...CODED, "--gateway-url", GATEWAY_URL],
      "OMNESIS_DISCOVER_MS must be a positive whole number",
      { OMNESIS_DISCOVER_MS: "0" },
    );
  });

  test("--client-only still refuses the flags it always refused", () => {
    refusal(
      "client-port",
      ["--client-only", "--port", "8443"],
      "--port cannot be used with --client-only",
    );
    refusal(
      "client-mkcert",
      ["--client-only", "--mkcert"],
      "--mkcert cannot be used with --client-only",
    );
  });
});

describe("install.sh --collector: the script itself", () => {
  test("stays POSIX sh and keeps main() on the last line", () => {
    const script = readFileSync(installer, "utf8");
    expect(spawnSync("sh", ["-n", installer]).status).toBe(0);
    expect(script.trimEnd().split("\n").at(-1)).toBe('main "$@"');
  });

  test("--help prints the whole header block and no code", () => {
    // The help text is a line range over this file's own header, so it drifts
    // silently the moment a flag is documented above it.
    const help = spawnSync("sh", [installer, "--help"], { encoding: "utf8" }).stdout ?? "";
    expect(help).toContain("--collector");
    expect(help).toContain("--gateway-url <url>");
    expect(help).toContain("--trust-fingerprint sha256:");
    expect(help).toContain("--code <code>");
    expect(help).toContain("--access-client-id <id>");
    expect(help).toContain("--access-client-secret-file <file>");
    expect(help).toContain("--code-file <path>");
    expect(help.trimEnd().endsWith("# download executes nothing.")).toBe(true);
    expect(help).not.toContain("set -eu");
  });
});
