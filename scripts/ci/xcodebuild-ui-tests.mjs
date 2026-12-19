// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Runs `xcodebuild` for UI tests, printing its output and keeping a copy in a
// log file, and runs it once more only when one of two failures ended it
// before any test ran:
//
// - XCTest's UI test runner failed to start. Before the first UI test, the
//   runner app waits for the simulator's accessibility system to report that
//   it has loaded; on a loaded hosted simulator that wait can time out, and
//   xcodebuild then fails the run (exit 65, "The test runner failed to
//   initialize for UI testing"). The simulator is warm for the next attempt.
// - Xcode could not find the simulator (exit 70, "Unable to find a device
//   matching the provided destination specifier"), although it was booted.
//   The next attempt starts once Xcode lists the simulator again
//   (`wait-ios-destination.mjs`).
//
// Neither says anything about the tests. They share the one extra attempt: a
// test failure, any other error, or a second failure of either kind ends the
// run with xcodebuild's own status.
//
// Usage: node scripts/ci/xcodebuild-ui-tests.mjs --log <file> -- <xcodebuild arguments>
import { spawn } from "node:child_process";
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
 * One xcodebuild run. Resolves with its exit status and, when it ended before
 * any test case started, whether its runner failed to initialize or Xcode
 * could not find the simulator.
 */
function attempt(command, args, sinks) {
  return new Promise((resolveAttempt, reject) => {
    let runnerNotInitialized = false;
    let destinationLost = false;
    let testCaseStarted = false;
    const onLine = (line) => {
      if (TEST_CASE.test(line)) testCaseStarted = true;
      else if (RUNNER_NOT_INITIALIZED.test(line)) runnerNotInitialized = true;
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
        runnerNotInitialized: code === TESTS_FAILED && runnerNotInitialized && !testCaseStarted,
        destinationLost: code === COULD_NOT_START && destinationLost && !testCaseStarted,
      });
    });
  });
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
 * Runs xcodebuild with at most one more attempt, when its UI test runner never
 * started or Xcode could not find the simulator.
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
    if (result.runnerNotInitialized || result.destinationLost) {
      if (result.destinationLost) {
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
        const reason = result.destinationLost ? "destination-lost" : "runner-not-initialized";
        const kept = bundle.replace(/(\.xcresult)?$/, `-${reason}$1`);
        rmSync(kept, { recursive: true, force: true });
        renameSync(bundle, kept);
      }
      note(
        result.destinationLost
          ? "→ Xcode lists the simulator again; running xcodebuild once more."
          : "→ The UI test runner failed to initialize before any test ran; running xcodebuild once more.",
      );
      result = await attempt(command, args, [output, log]);
      if (result.runnerNotInitialized) {
        report("✗ The UI test runner failed to initialize on the second attempt; not retrying.");
      } else if (result.destinationLost) {
        report("✗ Xcode could not find the simulator on the second attempt; not retrying.");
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
