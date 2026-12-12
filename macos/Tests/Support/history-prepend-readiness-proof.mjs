// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Ephemeral diagnostic branch only; never part of the candidate patch or full gate.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const selector =
  "DesktopAskHistoryPrependTests/testOlderHTTPPageKeepsTheSameEarlierMessageAtTheSameViewportPosition";
const testPath = "macos/Tests/OmnesisDesktopTests/DesktopAskHistoryPrependTests.swift";
const testSHA = "99b0a6541ec7eb917a49e5f038f67db4942005d6243fa1df94730e2a9e6535b3";
const timeoutStage = "older answers rendered and the actual reader viewport restored";
const root = resolve(import.meta.dirname, "../../..");
const macos = join(root, "macos");
const build = join(macos, "build");
const proof = join(build, "history-readiness-proof");
const disableKey = "TEST_RUNNER_OMNESIS_HISTORY_PREPEND_PROOF_DISABLE_RESTORE";
const scopeKey = "TEST_RUNNER_OMNESIS_HISTORY_PREPEND_PROOF_SCOPE";
const snapshots = "/tmp/omnesis-macos-snapshots";

if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
  process.env.GITHUB_REPOSITORY !== "omnesis-dev/Omnesis" ||
  process.env.GITHUB_REF !== "refs/heads/diag/pr1317-history-9e71"
) {
  throw new Error("This proof is restricted to its ephemeral GitHub diagnostic ref");
}

async function json(path) {
  return JSON.parse(await readFile(path, "utf8"));
}
async function hash(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}
async function save(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

const baseline = await json(join(root, "evidence/history-trace-source.json"));
const xcodeArgs = [
  "-project",
  "OmnesisDesktop.xcodeproj",
  "-scheme",
  "OmnesisDesktop",
  "-configuration",
  "Debug",
  "-destination",
  "platform=macOS",
  "-derivedDataPath",
  "build",
  "CODE_SIGN_STYLE=Manual",
  "DEVELOPMENT_TEAM=",
  "CODE_SIGN_IDENTITY=-",
  "CODE_SIGNING_REQUIRED=YES",
  "CODE_SIGNING_ALLOWED=YES",
  "CODE_SIGN_INJECT_BASE_ENTITLEMENTS=YES",
  "-test-timeouts-enabled",
  "YES",
  "-default-test-execution-time-allowance",
  "180",
  "-maximum-test-execution-time-allowance",
  "300",
  "-only-testing:OmnesisDesktopTests/" + selector,
];

async function runXcode(result, log, env) {
  const output = createWriteStream(log, { mode: 0o600 });
  return new Promise((resolveRun, reject) => {
    const child = spawn(
      "xcodebuild",
      [...xcodeArgs, "-resultBundlePath", result, "test-without-building"],
      {
        cwd: macos,
        env,
        timeout: 600000,
        killSignal: "SIGTERM",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (data) => {
        process.stdout.write(data);
        output.write(data);
      });
    }
    child.on("error", (error) => {
      output.end();
      reject(error);
    });
    child.on("close", (code, signal) => {
      output.end(() => resolveRun({ code, signal }));
    });
  });
}

async function runLeg(leg, previousSource) {
  const directory = join(proof, leg);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const env = { ...process.env, [scopeKey]: selector };
  delete env.OMNESIS_HISTORY_PREPEND_PROOF_DISABLE_RESTORE;
  delete env[disableKey];
  if (leg === "negative") env[disableKey] = "1";
  const files = {};
  for (const path of Object.keys(baseline.files)) files[path] = await hash(join(root, path));
  const source = {
    commit: process.env.GITHUB_SHA,
    leg,
    files,
    testSHA: files[testPath],
    executableSHA: await hash(
      join(build, "Build/Products/Debug/Omnesis.app/Contents/MacOS/Omnesis"),
    ),
    requestedDisabled: env[disableKey] === "1",
    selector,
  };
  await save(join(directory, "source.json"), source);
  if (
    source.testSHA !== testSHA ||
    JSON.stringify(files) !== JSON.stringify(baseline.files) ||
    (previousSource &&
      (JSON.stringify(files) !== JSON.stringify(previousSource.files) ||
        source.executableSHA !== previousSource.executableSHA))
  ) {
    throw new Error("The frozen source or single compiled application changed between proof legs");
  }
  const result = join(build, "HistoryReadiness-" + leg + ".xcresult");
  const logPath = join(directory, "xcodebuild.log");
  const status = await runXcode(result, logPath, env);
  await save(join(directory, "command-status.json"), status);
  try {
    await cp(snapshots, join(directory, "snapshots"), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    await rm(snapshots, { recursive: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const receipt = { leg, qualified: false, status, source };
  try {
    const tool = spawnSync(
      "xcrun",
      ["xcresulttool", "get", "test-results", "summary", "--path", result],
      {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        encoding: "utf8",
      },
    );
    await writeFile(join(directory, "summary.json"), tool.stdout ?? "");
    if (tool.error || tool.status !== 0)
      throw new Error("The bounded XCTest summary was unavailable");
    const summary = JSON.parse(tool.stdout);
    const keys = ["totalTestCount", "passedTests", "failedTests", "skippedTests"];
    if (!keys.every((key) => Number.isSafeInteger(summary[key]) && summary[key] >= 0))
      throw new Error("Invalid XCTest counts");
    const counts = keys.map((key) => summary[key]);
    receipt.counts = Object.fromEntries(keys.map((key) => [key, summary[key]]));
    const readiness = await json(join(directory, "snapshots/chat-history-prepend-readiness.txt"));
    const initialReady = readiness.some(
      (value) => value.stage === "initial answer presentation" && value.renderedAnswers === 18,
    );
    const olderReady = readiness.filter(
      (value) =>
        value.stage === "older answer presentation and viewport" &&
        value.renderedAnswers === 12 &&
        value.turnCount === 60 &&
        value.hasOlderMessages === false,
    );
    receipt.initial18AnswersReady = initialReady;
    receipt.older12AnswersReadyAnd60Turns = olderReady.length > 0;
    const log = await readFile(logPath, "utf8");
    if (log.length > 8 * 1024 * 1024)
      throw new Error("The selected test log exceeded its diagnostic bound");
    const controls = [
      ...log.matchAll(
        /HISTORY_PROOF_NATIVE_RESTORE requestedDisabled=(true|false) disabled=(true|false) testsLoaded=(true|false) current=(true|false) before=(\S+) after=(\S+) target=(\S+) delta=(\S+)/g,
      ),
    ].map((match) => ({
      requestedDisabled: match[1] === "true",
      disabled: match[2] === "true",
      testsLoaded: match[3] === "true",
      current: match[4] === "true",
      before: Number(match[5]),
      after: Number(match[6]),
      target: Number(match[7]),
      delta: Number(match[8]),
    }));
    receipt.actualNativeControls = controls;
    const timeouts = readiness.filter((value) => value.stage === "wait timeout");
    if (leg === "negative") {
      const expectedMessage = "The real history prepend must reach: " + timeoutStage;
      const failures = log
        .split("\n")
        .filter((line) =>
          /: error: -\[OmnesisDesktopTests\.DesktopAskHistoryPrependTests /.test(line),
        );
      const expected = failures.filter((line) => line.includes(expectedMessage));
      const unrelated = failures.filter(
        (line) =>
          !line.includes(expectedMessage) &&
          !/caught error: "CancellationError\(\)"/.test(line) &&
          !/caught error: .*NSURLErrorDomain Code=-1001/.test(line),
      );
      const fullTimeout =
        timeouts.length === 1 &&
        timeouts[0].wait === timeoutStage &&
        Number.isFinite(timeouts[0].elapsedSeconds) &&
        timeouts[0].elapsedSeconds >= 15;
      receipt.timeout = timeouts;
      receipt.unrelatedFailureCount = unrelated.length;
      receipt.qualified =
        status.code !== 0 &&
        status.code !== null &&
        status.signal === null &&
        JSON.stringify(counts) === "[1,0,1,0]" &&
        initialReady &&
        olderReady.length > 0 &&
        fullTimeout &&
        expected.length === 1 &&
        unrelated.length === 0 &&
        failures.length <= 2 &&
        controls.some(
          (value) =>
            value.requestedDisabled &&
            value.disabled &&
            value.testsLoaded &&
            value.current &&
            Math.abs(value.target - value.before) > 1 &&
            Math.abs(value.after - value.before) < 1e-9,
        );
    } else {
      const observations = await json(
        join(directory, "snapshots/chat-history-prepend-reader-position.txt"),
      );
      receipt.originalThreeSamples = observations;
      receipt.qualified =
        status.code === 0 &&
        status.signal === null &&
        JSON.stringify(counts) === "[1,1,0,0]" &&
        initialReady &&
        olderReady.length > 0 &&
        timeouts.length === 0 &&
        observations.length === 3 &&
        observations.every(
          (value) =>
            Number.isFinite(value.beforeY) &&
            Number.isFinite(value.afterY) &&
            value.turnCount === 60,
        ) &&
        controls.some(
          (value) =>
            !value.requestedDisabled &&
            !value.disabled &&
            value.testsLoaded &&
            value.current &&
            Math.abs(value.target - value.before) > 1 &&
            Math.abs(value.after - value.target) < 1e-9,
        );
    }
  } catch (error) {
    receipt.reason = error.message;
  }
  await save(join(directory, "receipt.json"), receipt);
  console.log(`HISTORY_PROOF_LEG ${leg} qualified=${receipt.qualified}`);
  return { source, receipt };
}

await mkdir(proof, { recursive: true, mode: 0o700 });
const negative = await runLeg("negative");
const positive = await runLeg("positive", negative.source);
const receipt = {
  qualified: negative.receipt.qualified && positive.receipt.qualified,
  negative: negative.receipt,
  positive: positive.receipt,
};
await save(join(proof, "receipt.json"), receipt);
if (!receipt.qualified) process.exitCode = 1;
