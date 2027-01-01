// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("./xcodebuild-ui-tests.mjs", import.meta.url));
const scripts = fileURLToPath(new URL("..", import.meta.url));
const DESTINATION = "platform=iOS Simulator,id=00000000-0000-0000-0000-000000000017";
const sandboxes = [];

afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A stand-in `xcodebuild` that plays one outcome per call from
 * TEST_XCODEBUILD, the way Xcode prints it, and refuses an existing result
 * bundle as Xcode does:
 * - `runner`: the UI test runner times out waiting for accessibility before
 *   any test starts (exit 65);
 * - `runner-loading`: the same, as `test-without-building` reports it when
 *   accessibility never finishes loading (exit 65);
 * - `passed`: every test passes (exit 0);
 * - `failed`: a test fails (exit 65);
 * - `runner-mid-run`: a test ran, then the relaunched runner failed to
 *   initialize (exit 65);
 * - `killed`: the simulator kills the runner before it connects, before any
 *   test starts (exit 65);
 * - `killed-mid-run`: a test ran, then the relaunched runner was killed
 *   before it connected (exit 65);
 * - `lost`: Xcode cannot find the simulator and runs nothing (exit 70);
 * - `unsupported`: another refusal with the same exit status (exit 70).
 *
 * `-showdestinations` lists the simulator and records a `discover` call.
 */
const STAND_IN = String.raw`#!/usr/bin/env bash
set -eu
args=("$@")
if [[ " $* " == *" -showdestinations "* ]]; then
  echo "discover $*" >> "$TEST_CALLS"
  echo "Available destinations for the \"OmnesisDemoUITests\" scheme:"
  echo "{ platform:iOS Simulator, id:00000000-0000-0000-0000-000000000017, OS:26.5, name:iPhone 17 }"
  exit 0
fi
bundle=""
for ((i = 0; i < ${"$"}{#args[@]}; i++)); do
  if [[ "${"$"}{args[i]}" == -resultBundlePath ]]; then bundle="${"$"}{args[i + 1]}"; fi
done
attempt="$(( $(grep -c '^xcodebuild ' "$TEST_CALLS" 2>/dev/null || true) + 1 ))"
outcome="$(cut -d, -f"$attempt" <<<"$TEST_XCODEBUILD")"
echo "xcodebuild $* => $outcome" >> "$TEST_CALLS"
if [[ -e "$bundle" ]]; then
  echo "xcodebuild: error: Existing file at -resultBundlePath \"$bundle\"" >&2
  exit 64
fi
mkdir -p "$bundle"
echo "attempt $attempt" > "$bundle/attempt"
echo "Touch OmnesisDemoUITests-Runner.app/PlugIns/OmnesisDemoUITests.xctest"
case "$outcome" in
  runner)
    echo "OmnesisDemoUITests-Runner[30456:81197] [Default] Failed to initialize for UI testing: Error Domain=XCTDaemonErrorDomain Code=18 \"Timed out waiting for AX loaded notification\"" >&2
    echo "Testing failed:"
    echo "	OmnesisDemoUITests-Runner (30456) encountered an error (The test runner failed to initialize for UI testing. (Underlying Error: Timed out waiting for AX loaded notification))"
    echo "** TEST FAILED **"
    exit 65 ;;
  runner-loading)
    echo "OmnesisDemoUITests-Runner[34474:89579] [Default] Failed to initialize for UI testing: Error Domain=com.apple.dt.XCTest.XCTFuture Code=1000 \"Timed out while loading Accessibility.\" UserInfo={NSLocalizedDescription=Timed out while loading Accessibility.}" >&2
    echo "Testing failed:"
    echo "	OmnesisDemoUITests-Runner (34474) encountered an error (The test runner failed to initialize for UI testing. (Underlying Error: Timed out while loading Accessibility.))"
    echo "** TEST EXECUTE FAILED **"
    exit 65 ;;
  passed)
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' started."
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' passed (4.210 seconds)."
    echo "** TEST SUCCEEDED **" ;;
  failed)
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' started."
    echo "CloudPairingInteractionUITests.swift:42: error: -[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps] : XCTAssertTrue failed"
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' failed (9.120 seconds)."
    echo "** TEST FAILED **"
    exit 65 ;;
  killed)
    echo "OmnesisDemoUITests-Runner[32173:82676] [Default] Running tests..."
    echo "Testing failed:"
    echo "	OmnesisDemoUITests-Runner (32173) encountered an error (Early unexpected exit, operation never finished bootstrapping - no restart will be attempted. (Underlying Error: Test crashed with signal kill before establishing connection.))"
    echo "** TEST EXECUTE FAILED **"
    exit 65 ;;
  killed-mid-run)
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' started."
    echo "CloudPairingInteractionUITests.swift:42: error: -[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps] : XCTAssertTrue failed"
    echo "Test Case '-[OmnesisDemoUITests.CloudPairingInteractionUITests testStatusSteps]' failed (9.120 seconds)."
    echo "Testing failed:"
    echo "	OmnesisDemoUITests-Runner (32174) encountered an error (Early unexpected exit, operation never finished bootstrapping - no restart will be attempted. (Underlying Error: Test crashed with signal kill before establishing connection.))"
    echo "** TEST EXECUTE FAILED **"
    exit 65 ;;
  runner-mid-run)
    echo "Test case 'CloudPairingInteractionUITests.testStatusSteps()' started on 'Clone 1 of iPhone 17'"
    echo "Test case 'CloudPairingInteractionUITests.testStatusSteps()' passed on 'Clone 1 of iPhone 17' (4.210 seconds)"
    echo "Testing failed:"
    echo "	OmnesisDemoUITests-Runner (30457) encountered an error (The test runner failed to initialize for UI testing. (Underlying Error: Timed out waiting for AX loaded notification))"
    echo "** TEST FAILED **"
    exit 65 ;;
  lost)
    echo "xcodebuild: error: Unable to find a device matching the provided destination specifier:" >&2
    echo "		{ platform:iOS Simulator, id:00000000-0000-0000-0000-000000000017 }" >&2
    exit 70 ;;
  unsupported)
    echo "xcodebuild: error: Failed to build project Omnesis with scheme OmnesisDemoUITests." >&2
    exit 70 ;;
esac
`;

/** A stand-in `xcrun` whose `simctl list devices` lists the booted simulator beside another. */
const XCRUN = String.raw`#!/usr/bin/env bash
if [[ "$*" == "simctl list devices" ]]; then
  echo "== Devices =="
  echo "-- iOS 26.5 --"
  echo "    iPhone 17 Pro (00000000-0000-0000-0000-000000000099) (Shutdown)"
  echo "    iPhone 17 (00000000-0000-0000-0000-000000000017) (Booted)"
  exit 0
fi
exit 1
`;

/**
 * Runs the wrapper with a stand-in xcodebuild playing `outcomes`. `entry`
 * picks the wrapper's path: the checkout's own, or a copy reached through a
 * symlinked directory, as every path under macOS's temporary directory is.
 */
function run(outcomes, { entry = "checkout", destination = DESTINATION } = {}) {
  const sandbox = mkdtempSync(join(tmpdir(), "omnesis-xcodebuild-ui-tests-"));
  sandboxes.push(sandbox);
  let wrapper = script;
  if (entry === "symlinked") {
    mkdirSync(join(sandbox, "real", "ci"), { recursive: true });
    mkdirSync(join(sandbox, "real", "lib"));
    for (const file of [
      "ci/xcodebuild-ui-tests.mjs",
      "ci/wait-ios-destination.mjs",
      "lib/is-entry-script.mjs",
    ]) {
      copyFileSync(join(scripts, file), join(sandbox, "real", file));
    }
    symlinkSync(join(sandbox, "real"), join(sandbox, "linked"));
    wrapper = join(sandbox, "linked", "ci", "xcodebuild-ui-tests.mjs");
  }
  const bin = join(sandbox, "bin");
  const results = join(sandbox, "results");
  mkdirSync(bin);
  mkdirSync(results);
  writeFileSync(join(bin, "xcodebuild"), STAND_IN);
  chmodSync(join(bin, "xcodebuild"), 0o755);
  // The simulator list the wrapper reads when a runner never connected.
  writeFileSync(join(bin, "xcrun"), XCRUN);
  chmodSync(join(bin, "xcrun"), 0o755);
  const calls = join(sandbox, "calls");
  const log = join(results, "xcodebuild.log");
  const bundle = join(results, "cloud-pairing.xcresult");
  const result = spawnSync(
    process.execPath,
    [
      wrapper,
      "--log",
      log,
      "--",
      "test",
      "-scheme",
      "OmnesisDemoUITests",
      "-destination",
      destination,
      "-disableAutomaticPackageResolution",
      "-resultBundlePath",
      bundle,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        TEST_CALLS: calls,
        TEST_XCODEBUILD: outcomes.join(","),
      },
    },
  );
  return {
    ...result,
    calls: readFileSync(calls, "utf8").trim().split("\n"),
    log: readFileSync(log, "utf8"),
    bundle,
    keptBundle: join(results, "cloud-pairing-runner-not-initialized.xcresult"),
    killedBundle: join(results, "cloud-pairing-runner-killed.xcresult"),
    lostBundle: join(results, "cloud-pairing-destination-lost.xcresult"),
  };
}

const ARGS = `test -scheme OmnesisDemoUITests -destination ${DESTINATION} -disableAutomaticPackageResolution -resultBundlePath`;
/** Each call's outcome, or `discover` for a destination query. */
const played = (result) =>
  result.calls.map((call) => (call.startsWith("discover ") ? "discover" : call.split(" => ")[1]));

describe.skipIf(process.platform === "win32")("scripts/ci/xcodebuild-ui-tests.mjs", () => {
  it("runs xcodebuild once with its own arguments and logs what it printed", () => {
    const result = run(["passed", "passed"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([`xcodebuild ${ARGS} ${result.bundle} => passed`]);
    expect(result.stdout).toContain("** TEST SUCCEEDED **");
    expect(result.log).toBe(result.stdout);
  });

  it("runs xcodebuild when started through a symlinked directory", () => {
    const result = run(["failed"], { entry: "symlinked" });
    expect(result.status).toBe(65);
    expect(result.calls).toEqual([`xcodebuild ${ARGS} ${result.bundle} => failed`]);
  });

  it("runs once more when the UI test runner never initialized, keeping both result bundles", () => {
    const result = run(["runner", "passed"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.map((call) => call.split(" => ")[1])).toEqual(["runner", "passed"]);
    expect(result.stderr).toContain("failed to initialize before any test ran");
    expect(readFileSync(join(result.keptBundle, "attempt"), "utf8")).toBe("attempt 1\n");
    expect(readFileSync(join(result.bundle, "attempt"), "utf8")).toBe("attempt 2\n");
    expect(result.log).toContain("Timed out waiting for AX loaded notification");
    expect(result.log).toContain("running xcodebuild once more");
    expect(result.log).toContain("** TEST SUCCEEDED **");
  });

  it("runs once more when the simulator killed the runner before it connected, saying what the host was doing", () => {
    const result = run(["killed", "passed"]);
    expect(result.status, result.stderr).toBe(0);
    expect(played(result)).toEqual(["killed", "passed"]);
    expect(result.stderr).toContain(
      "killed the UI test runner before it connected, before any test ran; running xcodebuild once more",
    );
    // The diagnostics name the simulator under test, and only it, and the
    // attempt's duration, in the log as well as on stderr.
    for (const text of [result.stderr, result.log]) {
      expect(text).toMatch(/The attempt took \d+s\./);
      expect(text).toContain("iPhone 17 (00000000-0000-0000-0000-000000000017) (Booted)");
      expect(text).not.toContain("000000000099");
      expect(text).toContain("Load average:");
      expect(text).toContain("Memory pressure:");
    }
    expect(readFileSync(join(result.killedBundle, "attempt"), "utf8")).toBe("attempt 1\n");
    expect(readFileSync(join(result.bundle, "attempt"), "utf8")).toBe("attempt 2\n");
    expect(result.log).toContain("never finished bootstrapping");
    expect(result.log).toContain("** TEST SUCCEEDED **");
  });

  it("fails when the simulator kills the runner a second time", () => {
    const result = run(["killed", "killed", "passed"]);
    expect(result.status).toBe(65);
    expect(played(result)).toEqual(["killed", "killed"]);
    expect(result.stderr).toContain(
      "killed the UI test runner on the second attempt; not retrying",
    );
  });

  it("does not retry a runner killed after a test had started and failed", () => {
    const result = run(["killed-mid-run", "passed"]);
    expect(result.status).toBe(65);
    expect(played(result)).toEqual(["killed-mid-run"]);
    expect(existsSync(result.killedBundle)).toBe(false);
    expect(result.stderr).not.toContain("The attempt took");
  });

  it("gives a killed runner and one that never initialized one retry between them", () => {
    const killedFirst = run(["killed", "runner", "passed"]);
    expect(killedFirst.status).toBe(65);
    expect(played(killedFirst)).toEqual(["killed", "runner"]);
    const runnerFirst = run(["runner", "killed", "passed"]);
    expect(runnerFirst.status).toBe(65);
    expect(played(runnerFirst)).toEqual(["runner", "killed"]);
  });

  it("runs once more when accessibility never finished loading for the runner", () => {
    const result = run(["runner-loading", "passed"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.map((call) => call.split(" => ")[1])).toEqual(["runner-loading", "passed"]);
    expect(result.log).toContain("Timed out while loading Accessibility.");
    expect(result.log).toContain("** TEST SUCCEEDED **");
  });

  it("fails when the UI test runner fails to initialize a second time", () => {
    const result = run(["runner", "runner", "passed"]);
    expect(result.status).toBe(65);
    expect(result.calls.map((call) => call.split(" => ")[1])).toEqual(["runner", "runner"]);
    expect(result.stderr).toContain("failed to initialize on the second attempt; not retrying");
  });

  it("does not retry a test failure", () => {
    const result = run(["failed", "passed"]);
    expect(result.status).toBe(65);
    expect(result.calls.map((call) => call.split(" => ")[1])).toEqual(["failed"]);
    expect(existsSync(result.keptBundle)).toBe(false);
    expect(result.stdout).toContain("XCTAssertTrue failed");
    expect(result.stderr).not.toContain("The attempt took");
  });

  it("does not retry a runner that failed after a test had started", () => {
    const result = run(["runner-mid-run", "passed"]);
    expect(result.status).toBe(65);
    expect(result.calls.map((call) => call.split(" => ")[1])).toEqual(["runner-mid-run"]);
  });

  it("waits for a lost simulator and runs once more, keeping both result bundles", () => {
    const result = run(["lost", "passed"]);
    expect(result.status, result.stderr).toBe(0);
    expect(played(result)).toEqual(["lost", "discover", "passed"]);
    // The query is for the scheme and packages under test.
    expect(result.calls[1]).toBe(
      "discover -project Omnesis.xcodeproj -showdestinations -scheme OmnesisDemoUITests -disableAutomaticPackageResolution",
    );
    expect(readFileSync(join(result.lostBundle, "attempt"), "utf8")).toBe("attempt 1\n");
    expect(readFileSync(join(result.bundle, "attempt"), "utf8")).toBe("attempt 2\n");
    expect(result.log).toContain("Unable to find a device matching");
    expect(result.log).toContain("running xcodebuild once more");
    expect(result.log).toContain("** TEST SUCCEEDED **");
  });

  it("fails when Xcode loses the simulator a second time", () => {
    const result = run(["lost", "lost", "passed"]);
    expect(result.status).toBe(70);
    expect(played(result)).toEqual(["lost", "discover", "lost"]);
    expect(result.stderr).toContain(
      "Xcode could not find the simulator on the second attempt; not retrying",
    );
  });

  it("gives a lost simulator and a runner that never initialized one retry between them", () => {
    const lostFirst = run(["lost", "runner", "passed"]);
    expect(lostFirst.status).toBe(65);
    expect(played(lostFirst)).toEqual(["lost", "discover", "runner"]);
    const runnerFirst = run(["runner", "lost", "passed"]);
    expect(runnerFirst.status).toBe(70);
    expect(played(runnerFirst)).toEqual(["runner", "lost"]);
  });

  it("does not retry a test failure after recovering a lost simulator", () => {
    const result = run(["lost", "failed", "passed"]);
    expect(result.status).toBe(65);
    expect(played(result)).toEqual(["lost", "discover", "failed"]);
  });

  it("keeps xcodebuild's status when the simulator cannot be waited for", () => {
    const result = run(["lost", "passed"], { destination: "generic/platform=iOS Simulator" });
    expect(result.status).toBe(70);
    expect(played(result)).toEqual(["lost"]);
    expect(result.stderr).toContain("not running xcodebuild again");
  });

  it("does not retry another refusal with the same exit status", () => {
    const result = run(["unsupported", "passed"]);
    expect(result.status).toBe(70);
    expect(played(result)).toEqual(["unsupported"]);
  });

  it("refuses to run without a log file and xcodebuild arguments", () => {
    const result = spawnSync(process.execPath, [script, "--", "test"], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});
