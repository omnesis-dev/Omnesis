// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// TEMPORARY diagnostic for #1650: where does a real CLI `--version` spend its
// time on Windows? Removed before merge.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { e2eGatewayEnv, e2eTsxCommand } from "./gateway-env.js";
import { getOwnedE2EProcess, spawnE2ESubprocess, e2eProcessExit } from "./e2e-owned-process.js";
import { killSubprocessGroup, registerSubprocessGroup } from "./subprocess-reaper.js";
import { tailnetFixtureEnv, tailnetMachineEnv } from "./tailnet-machine-env.js";
import { GATEWAY_TAILNET_ORIGIN } from "./tailnet-fixture-addresses.js";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
function log(line: string): void {
  process.stderr.write(`[diag-1650] ${line}\n`);
}
function cliEnv(extra: NodeJS.ProcessEnv = {}, proxy = true): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-tailnet cli literal-"));
  roots.push(dir);
  const configDir = join(dir, "omnesis");
  mkdirSync(configDir, { recursive: true });
  const machine = proxy ? tailnetMachineEnv(dir, "http://127.0.0.1:32145", "") : {};
  return tailnetFixtureEnv({
    ...e2eGatewayEnv(),
    ...machine,
    OMNESIS_CONFIG_DIR: configDir,
    OMNESIS_LOG_LEVEL: "error",
    OMNESIS_GATEWAY_URL: GATEWAY_TAILNET_ORIGIN,
    OMNESIS_TOKEN: undefined,
    NODE_TLS_REJECT_UNAUTHORIZED: undefined,
    ...extra,
  });
}

async function viaJob(label: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const command = e2eTsxCommand("packages/cli/src/index.ts");
  const t0 = performance.now();
  const child = spawnE2ESubprocess(command.command, [...command.args, ...args], {
    cwd: REPO_ROOT,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let firstOut = NaN;
  let appExit = NaN;
  child.stdout!.on("data", () => {
    if (Number.isNaN(firstOut)) firstOut = performance.now() - t0;
  });
  const owned = getOwnedE2EProcess(child);
  const poll = setInterval(() => {
    if (owned?.applicationExit && Number.isNaN(appExit)) appExit = performance.now() - t0;
  }, 10);
  let ready = NaN;
  const readyP = registerSubprocessGroup(child).then(() => {
    ready = performance.now() - t0;
  });
  const code = await Promise.all([readyP, e2eProcessExit(child)]).then(([, c]) => c);
  const joined = performance.now() - t0;
  clearInterval(poll);
  await killSubprocessGroup(child);
  const stopped = performance.now() - t0;
  log(
    `${label} code=${code} ready=${ready.toFixed(0)} firstStdout=${firstOut.toFixed(0)} appExit=${appExit.toFixed(0)} joined=${joined.toFixed(0)} stopped=${stopped.toFixed(0)}`,
  );
}

async function plain(label: string, argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const t0 = performance.now();
  const child = spawn(process.execPath, argv, {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let firstOut = NaN;
  let out = "";
  child.stdout.on("data", (b: Buffer) => {
    if (Number.isNaN(firstOut)) firstOut = performance.now() - t0;
    out += b.toString();
  });
  child.stderr.on("data", (b: Buffer) => {
    out += b.toString();
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  log(
    `${label} code=${code} firstStdout=${firstOut.toFixed(0)} exit=${(performance.now() - t0).toFixed(0)} out=${JSON.stringify(out.slice(0, 160))}`,
  );
}

const FETCH = `
const t=performance.now();
try { const r = await fetch("${GATEWAY_TAILNET_ORIGIN}/health",{signal:AbortSignal.timeout(300)}); await r.json(); console.log("ok", performance.now()-t); }
catch (e) { console.log("caught", e?.name, e?.cause?.code ?? "", (performance.now()-t).toFixed(0)); }
process.exit(0);
`;

test("diagnose real CLI --version timing", async () => {
  const tsx = e2eTsxCommand("packages/cli/src/index.ts");
  log(`platform=${process.platform} node=${process.version} tmp=${tmpdir()}`);
  // Cold: the tsx transform cache disabled, so every module compiles.
  for (let i = 0; i < 3; i++)
    await plain(
      `plain-cold-version#${i}`,
      [...tsx.args, "--version"],
      cliEnv({ TSX_DISABLE_CACHE: "1" }),
    );
  for (let i = 0; i < 3; i++)
    await viaJob(`job-cold-version#${i}`, ["--version"], cliEnv({ TSX_DISABLE_CACHE: "1" }));
  // Warm.
  for (let i = 0; i < 40; i++) await viaJob(`job-warm-version#${i}`, ["--version"], cliEnv());
  for (let i = 0; i < 5; i++)
    await viaJob(`job-warm-invalid#${i}`, ["--fixture-invalid-option"], cliEnv());
  for (let i = 0; i < 8; i++)
    await plain(`plain-warm-version#${i}`, [...tsx.args, "--version"], cliEnv());
  for (let i = 0; i < 5; i++)
    await plain(`plain-warm-version-noproxy#${i}`, [...tsx.args, "--version"], cliEnv({}, false));
  for (let i = 0; i < 8; i++)
    await plain(`fetch-only-proxy#${i}`, ["--input-type=module", "-e", FETCH], cliEnv());
  for (let i = 0; i < 3; i++)
    await plain(`fetch-only-noproxy#${i}`, ["--input-type=module", "-e", FETCH], cliEnv({}, false));
  for (let i = 0; i < 5; i++)
    await plain(`tsx-baseline#${i}`, [tsx.args[0]!, tsx.args[1]!, "-e", "0"], cliEnv());
  for (let i = 0; i < 5; i++) await plain(`node-baseline#${i}`, ["-e", "0"], cliEnv());
}, 900_000);
