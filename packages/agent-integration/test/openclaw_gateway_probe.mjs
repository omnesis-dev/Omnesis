// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { gatewayBootBudgetMs } from "../../../scripts/lib/boot-budget.mjs";
import { bootstrapWindowsPlatform } from "../../../scripts/lib/bootstrap-platform.mjs";
import { stopOwnedProbeHost } from "../../../scripts/lib/owned-probe-host.mjs";
import { startFictionalGateway } from "./fictional-mcp-gateway.ts";
import { listPublishablePackages, stagePackage } from "../../../scripts/release/stage-packages.mjs";

const require = createRequire(import.meta.url);
const { resolveNpmInvocation } = await import(
  new URL("./node-command.ts", pathToFileURL(require.resolve("@omnesis/core"))).href
);

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// Execute the pinned package entry directly; Windows cannot exec a .cmd shim.
const openClawEntry = join(repositoryRoot, "node_modules", "openclaw", "openclaw.mjs");

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function unusedPort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("could not allocate a probe port");
  await new Promise((resolveClose) => server.close(resolveClose));
  return address.port;
}

async function waitForState(path, child, output, deadline, timeoutMs) {
  while (performance.now() < deadline) {
    if (existsSync(path)) {
      const observed = performance.now();
      if (observed <= deadline) return observed;
      break;
    }
    if (child.exitCode !== null) {
      throw new Error(`OpenClaw exited before starting Omnesis:\n${output()}`);
    }
    await delay(50);
  }
  throw new Error(`OpenClaw did not start Omnesis within ${timeoutMs}ms:\n${output()}`);
}

async function stop(child, joined) {
  if (joined) return stopOwnedProbeHost(child, joined);
  if (child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  child.kill("SIGINT");
  await Promise.race([exited, delay(5_000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

const probeRoot = mkdtempSync(join(tmpdir(), "omnesis-openclaw-gateway-probe-"));
const inheritedRoot = mkdtempSync(join(tmpdir(), "omnesis-openclaw-inherited-config-"));
const inheritedConfigPath = join(inheritedRoot, "outside-openclaw.json");
const inheritedConfig = '{"fictionalOutsideConfig":"must remain untouched"}\n';
writeFileSync(inheritedConfigPath, inheritedConfig);
const stateDir = join(probeRoot, "state");
const configPath = join(stateDir, "openclaw.json");
let gateway;
let gatewayJoined;
const gatewayErrors = [];
let omnesis;
let failure;
let failed = false;
let cleanupUncertain = false;
function markedCleanup(error) {
  return (
    error !== null &&
    (typeof error === "object" || typeof error === "function") &&
    Object.hasOwn(error, "cleanupFailure")
  );
}
function recordFailure(error, message) {
  const marked = markedCleanup(error) ? error : markedCleanup(failure) ? failure : undefined;
  if (failed) {
    const aggregate = new AggregateError([failure, error], message, { cause: marked ?? error });
    if (marked !== undefined) Object.assign(aggregate, { cleanupFailure: marked.cleanupFailure });
    failure = aggregate;
  } else failure = error;
  failed = true;
  if (marked !== undefined) cleanupUncertain = true;
}

const FICTIONAL_CAPTURE_ID = "3f0c9a52-6d1e-4b8a-9c77-2a5e1d4b8f10";
const GATEWAY_TOKEN = randomBytes(24).toString("hex");

/**
 * Invoke one tool through the running OpenClaw gateway, the way an agent run
 * resolves and executes it, retrying while the plugin's service is starting.
 */
async function invokeTool(environment, port, name, args, deadline = Date.now() + 30_000) {
  for (;;) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        openClawEntry,
        "gateway",
        "call",
        "tools.invoke",
        "--port",
        String(port),
        "--token",
        GATEWAY_TOKEN,
        "--json",
        "--params",
        JSON.stringify({ name, args }),
      ],
      { cwd: repositoryRoot, env: environment, encoding: "utf8" },
    );
    const outcome = JSON.parse(stdout);
    if (outcome.ok || outcome.error?.code !== "not_found" || Date.now() > deadline) {
      return outcome;
    }
    await delay(250);
  }
}

try {
  // The standalone archive includes canonical private helpers rather than
  // depending on an unpublished workspace package at plugin installation.
  const compiler = join(repositoryRoot, "node_modules", "typescript", "bin", "tsc");
  execFileSync(
    process.execPath,
    [
      compiler,
      "--build",
      join(repositoryRoot, "packages", "platform"),
      join(repositoryRoot, "packages", "agent-integration"),
    ],
    { cwd: repositoryRoot, stdio: ["ignore", "pipe", "pipe"] },
  );
  const integration = listPublishablePackages().find(
    ({ pkg }) => pkg.name === "@omnesis/agent-integration",
  );
  if (!integration) throw new Error("Missing standalone integration package");
  const stagedIntegration = stagePackage(integration, join(probeRoot, "staging"));
  const npmPack = await resolveNpmInvocation([
    "pack",
    stagedIntegration,
    "--pack-destination",
    probeRoot,
    "--silent",
  ]);
  execFileSync(npmPack.command, npmPack.args, { cwd: repositoryRoot, stdio: "ignore" });
  const archive = readdirSync(probeRoot).find((file) => file.endsWith(".tgz"));
  if (!archive) throw new Error("npm pack did not produce an OpenClaw plugin archive");

  const environment = {
    ...process.env,
    // Exercise the isolation guard on every run: an inherited explicit config
    // and plugin overrides must not influence or be mutated by this probe.
    OPENCLAW_CONFIG_PATH: inheritedConfigPath,
    OPENCLAW_PROFILE: "fictional-outside-profile",
    OPENCLAW_ALLOW_PLUGIN_INSTALL_OVERRIDES: "1",
    OPENCLAW_PLUGIN_INSTALL_OVERRIDES: '{"omnesis-integration":"file:/fictional/outside"}',
    OPENCLAW_BUNDLED_PLUGINS_DIR: "/fictional/outside-bundled-plugins",
  };
  for (const key of [
    "OPENCLAW_AGENT_DIR",
    "OPENCLAW_ALLOW_PLUGIN_INSTALL_OVERRIDES",
    "OPENCLAW_BUNDLED_PLUGINS_DIR",
    "OPENCLAW_CONFIG_PATH",
    "OPENCLAW_DEV_SOURCE_ROOT",
    "OPENCLAW_DISABLE_BUNDLED_PLUGINS",
    "OPENCLAW_DISABLE_PERSISTED_PLUGIN_REGISTRY",
    "OPENCLAW_DISABLE_PLUGIN_REGISTRY_MIGRATION",
    "OPENCLAW_DOCKER_PROFILE_ENV_ONLY",
    "OPENCLAW_FORCE_PLUGIN_REGISTRY_MIGRATION",
    "OPENCLAW_HOME",
    "OPENCLAW_PACKAGE_DIR",
    "OPENCLAW_PLUGIN_CATALOG_PATHS",
    "OPENCLAW_PLUGIN_INSTALL_OVERRIDES",
    "OPENCLAW_PLUGIN_STAGE_DIR",
    "OPENCLAW_PROFILE",
    "OPENCLAW_PROFILE_FILE",
    "OPENCLAW_STATE_DIR",
    "OPENCLAW_WORKSPACE_DIR",
  ]) {
    delete environment[key];
  }
  Object.assign(environment, {
    HOME: probeRoot,
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_CONFIG_PATH: configPath,
    OPENCLAW_SKIP_UPDATE_CHECK: "1",
  });
  // The pinned OpenClaw gates plugin installs on capability consent, which
  // `omnesis connect` gives on the operator's behalf; the probe does the same.
  execFileSync(
    process.execPath,
    [
      openClawEntry,
      "plugins",
      "install",
      "--force",
      "--accept-capabilities",
      `npm-pack:${join(probeRoot, archive)}`,
    ],
    { cwd: repositoryRoot, env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  const inspection = JSON.parse(
    execFileSync(
      process.execPath,
      [openClawEntry, "plugins", "inspect", "omnesis-integration", "--runtime", "--json"],
      {
        cwd: repositoryRoot,
        env: environment,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    ),
  );
  const expectedTools = [
    "omnesis_answer",
    "omnesis_subscription_answer",
    "omnesis_subscriptions",
    ...[
      "search_many",
      "fetch_many",
      "lookup_document_by_url",
      "lookup_people",
      "trace_connections",
      "run_sql",
      "temporal_query",
      "entity_context",
      "search_loops",
      "list_loops",
      "fetch_loop",
      "list_tables",
      "list_sources",
      "add_note",
    ].map((name) => `omnesis_${name}`),
  ].sort();
  const actualTools = Array.isArray(inspection.plugin?.toolNames)
    ? [...inspection.plugin.toolNames].sort()
    : [];
  // `plugins inspect --runtime` loads plugins in tool-discovery mode, where the
  // integration registers only its tools. Its hook and service register in the
  // gateway's full mode, which the run below exercises: the service's start is
  // what creates the integration database it waits for.
  if (
    inspection.plugin?.status !== "loaded" ||
    JSON.stringify(actualTools) !== JSON.stringify(expectedTools) ||
    inspection.diagnostics?.length
  ) {
    throw new Error(`OpenClaw runtime inspection rejected Omnesis:\n${JSON.stringify(inspection)}`);
  }

  // A connection granted Direct and Notes: the plugin must offer and forward
  // exactly what this gateway lists for it.
  omnesis = await startFictionalGateway(["answer", "direct", "notes"]);
  const integrationDir = join(stateDir, "omnesis");
  mkdirSync(integrationDir, { recursive: true });
  writeFileSync(
    join(integrationDir, "integration.json"),
    `${JSON.stringify({
      gatewayUrl: omnesis.url,
      deliveryToken: "omn_fictional_delivery",
      ingestionToken: "omn_fictional_ingestion",
      managementToken: "omn_fictional_management",
      oauth: {
        redirectUri: "http://127.0.0.1:48123/callback",
        clientInformation: { client_id: "client_fictional" },
        tokens: {
          access_token: "omn_oat_fictional",
          refresh_token: "omn_ort_fictional",
          token_type: "Bearer",
          scope: "omnesis:access offline_access",
        },
        tokensObtainedAt: Date.now(),
      },
      maxConcurrentRuns: 2,
    })}\n`,
    { mode: 0o600 },
  );

  const port = await unusedPort();
  const chunks = [];
  const capture = (chunk) => {
    chunks.push(chunk.toString());
    if (chunks.length > 200) chunks.splice(0, chunks.length - 200);
  };
  const output = () => chunks.join("").slice(-20_000);
  const bootBudgetMs = gatewayBootBudgetMs();
  const bootStarted = performance.now();
  const bootDeadline = bootStarted + bootBudgetMs;
  let stateReady = false,
    observedReady;
  try {
    const args = [
      openClawEntry,
      "gateway",
      "run",
      "--port",
      String(port),
      "--allow-unconfigured",
      "--auth",
      "token",
      "--token",
      GATEWAY_TOKEN,
      "--bind",
      "loopback",
    ];
    const options = { cwd: repositoryRoot, env: environment };
    if (process.platform === "win32") {
      const { spawnWindowsJob } = await bootstrapWindowsPlatform();
      if (performance.now() >= bootDeadline)
        throw new Error("OpenClaw startup preparation exceeded the shared boot budget");
      gateway = spawnWindowsJob(process.execPath, args, options);
      const rawClosed = new Promise((resolveClose) => gateway.once("close", resolveClose));
      gateway.on("error", (error) => gatewayErrors.push(error));
      gatewayJoined = Promise.allSettled([rawClosed, gateway.jobClosed]).then((results) => {
        const rejected = results.filter((result) => result.status === "rejected");
        if (rejected.length) {
          const errors = rejected.map((result) => result.reason);
          const receipt = errors.find(markedCleanup);
          throw Object.assign(
            new AggregateError(errors, "OpenClaw raw close and kernel proof did not join", {
              cause: receipt ?? errors[0],
            }),
            { cleanupFailure: receipt !== undefined ? receipt.cleanupFailure : errors[0] },
          );
        }
      });
      void gatewayJoined.catch(() => {});
      gateway.stdin.on("error", () => {});
      gateway.stdin.end();
    } else {
      gateway = spawn(process.execPath, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    }
    gateway.stdout.on("data", capture);
    gateway.stderr.on("data", capture);
    if (process.platform === "win32") await gateway.jobReady;
    observedReady = await waitForState(
      join(integrationDir, "integration.sqlite"),
      gateway,
      output,
      bootDeadline,
      bootBudgetMs,
    );
    stateReady = true;
  } finally {
    process.stderr.write(
      JSON.stringify({
        phase: "openclaw-startup-observation",
        ready: stateReady,
        elapsedMs: Math.round((observedReady ?? performance.now()) - bootStarted),
        budgetMs: bootBudgetMs,
      }) + "\n",
    );
  }
  await delay(200);
  const startup = output();
  if (startup.includes("failed during register") || startup.includes("plugin service failed")) {
    throw new Error(`OpenClaw rejected the Omnesis plugin:\n${startup}`);
  }

  // Full mode, through OpenClaw's own tool resolution and execution.
  const tables = await invokeTool(environment, port, "omnesis_list_tables", {});
  if (!tables.ok || !JSON.stringify(tables.output).includes("fictional_readings")) {
    throw new Error(`OpenClaw did not forward omnesis_list_tables:\n${JSON.stringify(tables)}`);
  }
  const rows = await invokeTool(environment, port, "omnesis_run_sql", {
    sql: "SELECT day, value FROM fictional_readings",
  });
  if (!rows.ok || rows.output?.details?.structuredContent?.rows?.[0]?.value !== 7) {
    throw new Error(`OpenClaw did not forward omnesis_run_sql:\n${JSON.stringify(rows)}`);
  }
  const note = await invokeTool(environment, port, "omnesis_add_note", {
    id: FICTIONAL_CAPTURE_ID,
    text: "Book the fictional piano tuning.",
  });
  if (!note.ok || note.output?.details?.structuredContent?.captureId !== FICTIONAL_CAPTURE_ID) {
    throw new Error(`OpenClaw did not forward omnesis_add_note:\n${JSON.stringify(note)}`);
  }
  // A Direct tool the gateway did not list is not offered at all.
  const unlisted = await invokeTool(environment, port, "omnesis_lookup_people", {}, 0);
  if (unlisted.ok || unlisted.error?.code !== "not_found") {
    throw new Error(`OpenClaw offered an unlisted tool:\n${JSON.stringify(unlisted)}`);
  }
  const forwarded = omnesis.calls.map((call) => call.name).join(",");
  if (forwarded !== "list_tables,run_sql,add_note") {
    throw new Error(`the fictional gateway saw ${forwarded}`);
  }
} catch (error) {
  recordFailure(error, "OpenClaw probe operations failed");
} finally {
  if (gateway) {
    try {
      await stop(gateway, gatewayJoined);
    } catch (cleanupError) {
      recordFailure(cleanupError, "OpenClaw probe failed while stopping its host");
    }
  }
  for (const error of gatewayErrors) {
    if (!failed || failure !== error)
      recordFailure(error, "OpenClaw host process reported an error");
  }
  if (omnesis) {
    try {
      await omnesis.close();
    } catch (error) {
      recordFailure(error, "Fictional gateway cleanup failed");
    }
  }
  if (!cleanupUncertain) {
    const inheritedConfigAfter = existsSync(inheritedConfigPath)
      ? readFileSync(inheritedConfigPath, "utf8")
      : undefined;
    rmSync(probeRoot, { recursive: true, force: true });
    rmSync(inheritedRoot, { recursive: true, force: true });
    if (inheritedConfigAfter !== inheritedConfig) {
      failure = new Error(
        "OpenClaw probe mutated an inherited config outside its temporary state",
        failed ? { cause: failure } : undefined,
      );
      failed = true;
    }
  }
}

if (failed) throw failure;
process.stdout.write("OpenClaw managed-install runtime probe passed\n");
