// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Runs `xcodebuild` for UI tests, printing its output and keeping a copy in a
// log file, and runs it once more only when one of three failures ended it
// before any test ran:
//
// - XCTest's UI test runner failed to start. Before the first UI test, the
//   runner app waits for the simulator's accessibility system to report that
//   it has loaded; on a loaded hosted simulator that wait can time out, and
//   xcodebuild then fails the run (exit 65, "The test runner failed to
//   initialize for UI testing"). The simulator is warm for the next attempt.
// - The simulator killed the UI test runner before it connected to Xcode
//   (exit 65, "Early unexpected exit, operation never finished bootstrapping
//   ... Test crashed with signal kill before establishing connection").
//   RunningBoard gives the runner a limited time to finish initializing
//   (its "XCTRunner Initialization" assertion); on a loaded hosted runner,
//   where the runner's first launch can take most of a minute, it kills the
//   runner when that time runs out (termination code 0x2182BAAD).
// - Xcode could not find the simulator (exit 70, "Unable to find a device
//   matching the provided destination specifier"), although it was booted.
//   The next attempt starts once Xcode lists the simulator again
//   (`wait-ios-destination.mjs`).
//
// None says anything about the tests. They share the one extra attempt: a
// test failure, any other error, or a second failure of any kind ends the
// run with xcodebuild's own status. When the runner failed to start or was
// killed, the simulator's state, the host's load and memory, and how long the
// attempt took are printed before the next attempt.
//
// Usage: node scripts/ci/xcodebuild-ui-tests.mjs --log <file> -- <xcodebuild arguments>
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, realpathSync, renameSync, rmSync } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";
import { waitForIOSDestination } from "./wait-ios-destination.mjs";

/** xcodebuild's exit status when testing failed. */
const TESTS_FAILED = 65;
/** xcodebuild's exit status when it could not start the build or the tests. */
const COULD_NOT_START = 70;
const RUNNER_NOT_INITIALIZED =
  /failed to initialize for UI testing|Timed out waiting for AX loaded notification/;
/** The runner was killed before it connected; xcodebuild prints both on one line. */
const RUNNER_KILLED = /never finished bootstrapping|before establishing connection/;
const DESTINATION_LOST = /Unable to find a device matching the provided destination specifier/;
/** XCTest's line for each test case it starts or finishes, serial or parallel. */
const TEST_CASE = /^\s*Test [Cc]ase '[^']+' (?:started|passed|failed|skipped)/;

/** Reads one output stream line by line, across chunk boundaries. */
function lineScanner(onLine) {
  let partial = "";
  return {
    feed(chunk) {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop();
      for (const line of lines) onLine(line);
    },
    end() {
      if (partial) onLine(partial);
      partial = "";
    },
  };
}

/**
 * One xcodebuild run. Resolves with its exit status, how long it took and,
 * when it ended before any test case started, whether its runner failed to
 * initialize, was killed before it connected, or Xcode could not find the
 * simulator.
 */
function attempt(command, args, sinks) {
  return new Promise((resolveAttempt, reject) => {
    const started = Date.now();
    let runnerNotInitialized = false;
    let runnerKilled = false;
    let destinationLost = false;
    let testCaseStarted = false;
    const onLine = (line) => {
      if (TEST_CASE.test(line)) testCaseStarted = true;
      else if (RUNNER_NOT_INITIALIZED.test(line)) runnerNotInitialized = true;
      else if (RUNNER_KILLED.test(line)) runnerKilled = true;
      else if (DESTINATION_LOST.test(line)) destinationLost = true;
    };
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const forward = (signal) => child.kill(signal);
    process.on("SIGINT", forward).on("SIGTERM", forward);
    const scanners = [child.stdout, child.stderr].map((stream) => {
      const scanner = lineScanner(onLine);
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        for (const sink of sinks) sink.write(chunk);
        scanner.feed(chunk);
      });
      return scanner;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      process.off("SIGINT", forward).off("SIGTERM", forward);
      for (const scanner of scanners) scanner.end();
      resolveAttempt({
        status: code ?? 128 + (constants.signals[signal] ?? 0),
        seconds: Math.round((Date.now() - started) / 1000),
        runnerNotInitialized: code === TESTS_FAILED && runnerNotInitialized && !testCaseStarted,
        runnerKilled: code === TESTS_FAILED && runnerKilled && !testCaseStarted,
        destinationLost: code === COULD_NOT_START && destinationLost && !testCaseStarted,
      });
    });
  });
}

/**
 * The output of one diagnostic command, filtered to the lines `keep` selects,
 * or why there is none. Each is bounded: a wedged simulator must not hold up
 * the next attempt.
 */
function probe(command, args, keep = () => true) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 20_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) return `unavailable (${result.error.code ?? result.error.message})`;
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  if (result.status !== 0) return `exit ${result.status}: ${text.split("\n")[0]}`;
  return text.split("\n").filter(keep).join("\n") || "nothing";
}

/**
 * What the simulator and the host were doing when the UI test runner did not
 * start: the simulator's state, the host's load and memory, and the busiest
 * processes.
 */
function describeRunnerFailure(args, seconds) {
  const index = args.indexOf("-destination");
  const udid = index >= 0 ? /(?:^|,)id=([^,]+)/.exec(args[index + 1] ?? "")?.[1] : undefined;
  const simulator = udid
    ? probe("xcrun", ["simctl", "list", "devices"], (line) => line.includes(udid))
    : "no simulator named by -destination";
  const indent = (text) => text.replace(/^/gm, "    ");
  let rows = 0;
  const busiest = probe("ps", ["-Ao", "pid,pcpu,pmem,etime,comm", "-r"], () => rows++ < 9);
  return [
    `  The attempt took ${seconds}s.`,
    `  Simulator:\n${indent(simulator)}`,
    `  Load average: ${probe("sysctl", ["-n", "vm.loadavg"])}`,
    `  Swap: ${probe("sysctl", ["-n", "vm.swapusage"])}`,
    `  Memory pressure:\n${indent(probe("memory_pressure", ["-Q"]))}`,
    `  Busiest processes:\n${indent(busiest)}`,
  ].join("\n");
}

/** Waits for Xcode to list the simulator that `args` test on, for their own scheme. */
function waitForDestination(args, log) {
  const option = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args.slice(index, index + 2) : [];
  };
  waitForIOSDestination({
    destination: option("-destination")[1],
    packageFlags: [
      ...option("-project"),
      ...option("-scheme"),
      ...option("-clonedSourcePackagesDirPath"),
      ...args.filter((arg) => arg === "-disableAutomaticPackageResolution"),
    ],
    log,
  });
}

/**
 * The failures that end a run before any test and earn the one extra attempt:
 * the suffix of the first attempt's kept result bundle, what is said before
 * the next attempt, and what is said when the second ends for one of them too.
 */
const REASONS = {
  runnerNotInitialized: {
    bundle: "runner-not-initialized",
    retry:
      "→ The UI test runner failed to initialize before any test ran; running xcodebuild once more.",
    again: "✗ The UI test runner failed to initialize on the second attempt; not retrying.",
  },
  runnerKilled: {
    bundle: "runner-killed",
    retry:
      "→ The simulator killed the UI test runner before it connected, before any test ran; running xcodebuild once more.",
    again: "✗ The simulator killed the UI test runner on the second attempt; not retrying.",
  },
  destinationLost: {
    bundle: "destination-lost",
    retry: "→ Xcode lists the simulator again; running xcodebuild once more.",
    again: "✗ Xcode could not find the simulator on the second attempt; not retrying.",
  },
};
const reasonOf = (result) => Object.keys(REASONS).find((reason) => result[reason]);

/**
 * Runs xcodebuild with at most one more attempt, when its UI test runner never
 * started, the simulator killed it before it connected, or Xcode could not
 * find the simulator.
 */
export async function runXcodebuildUITests({
  args,
  logPath,
  command = "xcodebuild",
  output = process.stdout,
  report = (text) => process.stderr.write(`${text}\n`),
}) {
  const log = createWriteStream(logPath);
  const note = (text) => {
    report(text);
    log.write(`\n${text}\n\n`);
  };
  try {
    let result = await attempt(command, args, [output, log]);
    const reason = reasonOf(result);
    if (reason) {
      if (reason !== "destinationLost") {
        note(describeRunnerFailure(args, result.seconds));
      } else {
        note("→ Xcode could not find the simulator before any test ran; waiting for it.");
        try {
          waitForDestination(args, note);
        } catch (error) {
          note(`✗ ${error.message}; not running xcodebuild again.`);
          return result.status;
        }
      }
      const bundleIndex = args.indexOf("-resultBundlePath");
      const bundle = bundleIndex >= 0 ? args[bundleIndex + 1] : undefined;
      // xcodebuild will not overwrite a result bundle; keep the failed one beside
      // the next, for the artifacts, in place of any left by an earlier run.
      if (bundle && existsSync(bundle)) {
        const kept = bundle.replace(/(\.xcresult)?$/, `-${REASONS[reason].bundle}$1`);
        rmSync(kept, { recursive: true, force: true });
        renameSync(bundle, kept);
      }
      note(REASONS[reason].retry);
      result = await attempt(command, args, [output, log]);
      const again = reasonOf(result);
      if (again) {
        if (again !== "destinationLost") note(describeRunnerFailure(args, result.seconds));
        report(REASONS[again].again);
      }
    }
    return result.status;
  } finally {
    await new Promise((done) => log.end(done));
  }
}

// Node loads the entry script from its real path, so a path reached through a
// symlink (macOS's /var/folders temporary directories live under /private/var)
// is compared by its real path too; otherwise the script would exit 0 without
// running xcodebuild.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  const argv = process.argv.slice(2);
  const separator = argv.indexOf("--");
  if (argv[0] !== "--log" || !argv[1] || separator !== 2 || separator === argv.length - 1) {
    process.stderr.write(
      "usage: node scripts/ci/xcodebuild-ui-tests.mjs --log <file> -- <xcodebuild arguments>\n",
    );
    process.exit(2);
  }
  try {
    process.exitCode = await runXcodebuildUITests({
      args: argv.slice(separator + 1),
      logPath: argv[1],
    });
  } catch (error) {
    process.stderr.write(`xcodebuild could not run: ${error.message}\n`);
    process.exitCode = 1;
  }
}
