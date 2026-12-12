// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { request } from "node:https";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { bootstrapWindowsPlatform } from "../lib/bootstrap-platform.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { ownedProcessCleanupReceipt } from "../../packages/platform/src/owned-process-cleanup.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const RUNS = 10;
const CAP_MS = 180_000;
const OUTPUT_LIMIT = 4 * 1024 ** 2;
const STEP_IDS = new Set([
  "launcher",
  "ownership",
  "tls",
  "runtime",
  "configuration",
  "storage",
  "workers",
  "search",
  "analytics",
  "agent",
  "models",
  "services",
  "portal",
  "repairs",
  "indexer",
]);
const STATES = new Set(["pending", "running", "succeeded", "skipped", "failed", "blocked"]);

/** Copies only bounded regular transform-cache files; the source is never modified. */
export function cacheManifest(source) {
  try {
    lstatSync(source);
  } catch (error) {
    if (error.code === "ENOENT") return { files: 0, bytes: 0, sha256: null };
    throw error;
  }
  if (realpathSync(source) !== resolve(source)) throw new Error("Cache root is an alias");
  const h = createHash("sha256");
  let files = 0,
    bytes = 0;
  const visit = (path, relative = "") => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error("Cache contains a link");
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name), join(relative, name));
    } else {
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("Cache is not a regular file tree");
      files++;
      bytes += stat.size;
      if (files > 50_000 || bytes > 256 * 1024 ** 2)
        throw new Error("Cache exceeds measurement bounds");
      h.update(
        JSON.stringify([
          relative,
          stat.size,
          createHash("sha256").update(readFileSync(path)).digest("hex"),
        ]),
      );
    }
  };
  visit(source);
  return { files, bytes, sha256: h.digest("hex") };
}

export function copyCache(source, destination) {
  const before = cacheManifest(source);
  if (before.sha256 === null) return before;
  cpSync(source, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
  });
  if (JSON.stringify(cacheManifest(destination)) !== JSON.stringify(before))
    throw new Error("Cache copy changed its content");
  return before;
}

/** Store only the startup endpoint's fixed vocabulary and numeric timings. */
export function phaseSnapshot(value) {
  if (
    !value ||
    !["starting", "ready", "failed", "stopping"].includes(value.state) ||
    !Number.isFinite(value.startedAt) ||
    value.startedAt < 0 ||
    !Array.isArray(value.steps) ||
    value.steps.length !== 15 ||
    new Set(value.steps.map((step) => step.id)).size !== 15
  )
    throw new Error("Invalid startup snapshot");
  const steps = value.steps.map((step) => {
    if (!STEP_IDS.has(step.id) || !STATES.has(step.state)) throw new Error("Unknown startup phase");
    const result = { id: step.id, state: step.state };
    for (const key of ["startedAt", "finishedAt"]) {
      if (step[key] !== undefined) {
        if (!Number.isFinite(step[key]) || step[key] < 0) throw new Error("Invalid phase timing");
        result[key] = step[key];
      }
    }
    return result;
  });
  return { state: value.state, startedAt: value.startedAt, steps };
}

function readPhases(signal) {
  return new Promise((yes) => {
    let req;
    const finish = (value) => {
      clearTimeout(deadline);
      yes(value);
    };
    const deadline = setTimeout(() => {
      req?.destroy();
      finish(null);
    }, 750);
    try {
      req = request(
        "https://localhost:17800/.well-known/omnesis-startup",
        {
          rejectUnauthorized: false,
          signal,
          timeout: 750,
        },
        (response) => {
          let bytes = 0;
          const chunks = [];
          response.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > 32_768) response.destroy();
            else chunks.push(chunk);
          });
          response.on("end", () => {
            try {
              finish(phaseSnapshot(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
            } catch {
              finish(null);
            }
          });
          response.on("error", () => finish(null));
          response.on("close", () => finish(null));
        },
      );
      req.on("timeout", () => req.destroy());
      req.on("error", () => finish(null));
      req.end();
    } catch {
      req?.destroy();
      finish(null);
    }
  });
}

export function measurementDirectories(scratch, originalTemporary, number) {
  const label = `boot-${String(number).padStart(2, "0")}`;
  const directory = join(scratch, label);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Match the ordinary Playwright fixture's immediate Windows parent policy.
  // POSIX mode bits do not make nested runner-scratch directories private there.
  const temporary = mkdtempSync(join(originalTemporary, "omnesis-portal-transform-"));
  const configuration = mkdtempSync(join(originalTemporary, "omnesis-playwright-"));
  return { directory, temporary, configuration };
}

async function measure(
  runWindowsJob,
  number,
  scratch,
  reports,
  baseline,
  cacheNames,
  originalTemporary,
) {
  const label = `boot-${String(number).padStart(2, "0")}`;
  const { directory, temporary, configuration } = measurementDirectories(
    scratch,
    originalTemporary,
    number,
  );
  const cache = cacheNames.map((name) => copyCache(join(baseline, name), join(temporary, name)));
  const controller = new AbortController();
  const samples = [],
    events = [];
  let timedOut = false,
    overflow = false,
    collecting = false,
    polling = false;
  let lastPhases, gatewayStartedAt, readyAt;
  const output = openSync(join(reports, `${label}.log`), "wx", 0o600);
  const channels = new Map(
    ["stdout", "stderr"].map((name) => [name, { decoder: new StringDecoder("utf8"), pending: "" }]),
  );
  let totalBytes = 0;
  const consume = (channel, chunk) => {
    totalBytes += chunk.length;
    if (totalBytes > OUTPUT_LIMIT) {
      overflow = true;
      controller.abort();
      return;
    }
    writeSync(output, chunk);
    const state = channels.get(channel);
    state.pending += state.decoder.write(chunk);
    if (state.pending.length > 65_536) {
      overflow = true;
      controller.abort();
      return;
    }
    const lines = state.pending.split("\n");
    state.pending = lines.pop() ?? "";
    for (const line of lines) {
      const plain = stripVTControlCharacters(line);
      const stamp = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(plain)?.[0];
      if (plain.includes("pw:webserver Process started")) {
        gatewayStartedAt = stamp;
        collecting = true;
      }
      if (plain.includes("pw:webserver WebServer available")) readyAt = stamp;
      if (
        /Startup page listening|pw:webserver HTTP Status:|PORTAL_STARTUP_MEASUREMENT_READY/.test(
          plain,
        )
      )
        events.push({
          at: stamp ?? new Date().toISOString(),
          kind: plain.includes("HTTP Status:")
            ? `http-${/HTTP Status: (\d+)/.exec(plain)?.[1]}`
            : plain.includes("Startup page")
              ? "listener"
              : "marker",
        });
      if (events.length > 256) {
        overflow = true;
        controller.abort();
      }
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CAP_MS);
  let currentPoll = Promise.resolve();
  const poll = setInterval(() => {
    if (!collecting || polling || controller.signal.aborted) return;
    polling = true;
    currentPoll = readPhases(controller.signal)
      .then((value) => {
        if (value && JSON.stringify(value) !== lastPhases) {
          lastPhases = JSON.stringify(value);
          samples.push({ observedAt: new Date().toISOString(), ...value });
          if (samples.length > 256) {
            overflow = true;
            controller.abort();
          }
        }
      })
      .finally(() => {
        polling = false;
      });
  }, 1000);
  let result;
  try {
    result = await runWindowsJob(
      process.execPath,
      [
        createRequire(import.meta.url).resolve("@playwright/test/cli"),
        "test",
        "--config",
        join(root, "scripts/benchmarks/portal-startup.config.mjs"),
      ],
      {
        cwd: root,
        completion: "root",
        signal: controller.signal,
        env: {
          ...process.env,
          TMP: temporary,
          TEMP: temporary,
          DEBUG: "pw:webserver",
          OMNESIS_CONFIG_DIR: configuration,
          OMNESIS_PORTAL_TEST_CONFIG_DIR: configuration,
          OMNESIS_PORTAL_TEST_PORT: "17800",
          OMNESIS_RUNTIME_MODE: "test",
          OMNESIS_TELEMETRY: "off",
          OMNESIS_PORTAL_MEASUREMENT_OUTPUT: join(directory, "test-output"),
        },
        onStdout: (chunk) => consume("stdout", chunk),
        onStderr: (chunk) => consume("stderr", chunk),
      },
    );
    if (ownedProcessCleanupReceipt(result) !== undefined)
      throw new Error("Measurement cleanup unconfirmed");
  } catch (error) {
    writeFileSync(
      join(reports, `${label}.json`),
      JSON.stringify(
        {
          number,
          capMs: CAP_MS,
          timedOut,
          overflow,
          cleanupConfirmed: false,
          failure: "child-or-cleanup-failure",
          events,
          samples,
        },
        null,
        2,
      ),
      { flag: "wx", mode: 0o600 },
    );
    throw error;
  } finally {
    clearTimeout(timer);
    clearInterval(poll);
    controller.abort();
    await currentPoll;
    closeSync(output);
  }
  const record = {
    number,
    capMs: CAP_MS,
    timedOut,
    overflow,
    cache,
    gatewayStartedAt,
    readyAt,
    processToHealthMs:
      gatewayStartedAt && readyAt ? Date.parse(readyAt) - Date.parse(gatewayStartedAt) : null,
    exitCode: result.exitCode,
    failure: result.failure ?? null,
    cleanupConfirmed: true,
    events,
    samples,
  };
  writeFileSync(join(reports, `${label}.json`), JSON.stringify(record, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  if (overflow || (!timedOut && (result.failure !== undefined || result.exitCode !== 0)))
    throw new Error("Measurement child failed; inspect its retained report");
  if (
    !timedOut &&
    (!gatewayStartedAt || !readyAt || !events.some((event) => event.kind === "marker"))
  )
    throw new Error("Measurement omitted its startup or readiness boundary");
  return record;
}

export async function main() {
  if (
    process.platform !== "win32" ||
    process.env.GITHUB_ACTIONS !== "true" ||
    process.env.CI !== "true"
  )
    throw new Error("This diagnostic requires an isolated GitHub-hosted Windows job");
  if (
    process.env.TSX_DISABLE_CACHE ||
    process.env.NODE_COMPILE_CACHE ||
    process.env.PLAYWRIGHT_TRANSFORM_CACHE_DIR ||
    process.env.PWTEST_CACHE_DIR
  )
    throw new Error("Unsupported transform cache profile");
  const runnerTemp = process.env.RUNNER_TEMP;
  if (!runnerTemp || !isAbsolute(runnerTemp)) throw new Error("Runner scratch is unavailable");
  const reports = join(realpathSync(runnerTemp), "portal-startup-measurement-reports");
  mkdirSync(reports, { mode: 0o700 });
  const scratch = mkdtempSync(join(realpathSync(runnerTemp), "portal-startup-measurement-"));
  const baseline = join(scratch, "baseline");
  mkdirSync(baseline, { mode: 0o700 });
  const cacheNames = [`tsx-${userInfo().username}`, "playwright-transform-cache"];
  const originalTemporary = realpathSync(tmpdir());
  const baselineCache = cacheNames.map((name) =>
    copyCache(join(originalTemporary, name), join(baseline, name)),
  );
  const { runWindowsJob } = await bootstrapWindowsPlatform();
  const results = [];
  try {
    for (let number = 1; number <= RUNS; number++) {
      results.push(
        await measure(
          runWindowsJob,
          number,
          scratch,
          reports,
          baseline,
          cacheNames,
          originalTemporary,
        ),
      );
      process.stdout.write(`Measured portal startup ${number}/${RUNS}; no correctness verdict\n`);
    }
  } finally {
    writeFileSync(
      join(reports, "summary.json"),
      JSON.stringify(
        {
          purpose: "diagnostic measurement, not portal correctness qualification",
          status: results.length === RUNS ? "measured" : "incomplete",
          requestedRuns: RUNS,
          completedRuns: results.length,
          capMs: CAP_MS,
          baselineCache,
          originalCorrectnessBudgetMs: 90_000,
          homePreserved: true,
          nativeCachePreserved: true,
          observedOverOriginalBudget: results.filter((result) => result.processToHealthMs > 90_000)
            .length,
          timedOutRuns: results.filter((result) => result.timedOut).length,
          profile: "fresh process/config, per-run clone of post-prerequisite transform caches",
          results,
        },
        null,
        2,
      ),
      { flag: "wx", mode: 0o600 },
    );
  }
}

if (isEntryScript(import.meta.url)) {
  try {
    await main();
  } catch {
    process.stderr.write("Portal startup measurement failed; inspect its bounded reports\n");
    process.exitCode = 1;
  }
}
