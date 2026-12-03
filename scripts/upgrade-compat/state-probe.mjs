// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Exercise real released storage functions and candidate migrations in separate runtimes. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedEnvironment } from "./wire-process.mjs";

const worker = fileURLToPath(new URL("./state-worker.mjs", import.meta.url));

function revision(checkout) {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
  assert.equal(git.status, 0, `Cannot resolve checkout revision: ${checkout}`);
  return git.stdout.trim();
}

function inside(path, root) {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (!rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      rel !== ".." &&
      !isAbsolute(rel))
  );
}

export function prepareProbeOutput(output, checkouts) {
  assert.ok(isAbsolute(output), "--output must be an absolute scratch path");
  const path = resolve(output);
  for (const checkout of checkouts)
    assert.equal(
      inside(path, realpathSync(checkout)),
      false,
      "Probe output must be outside both checkouts",
    );
  // Resolve the nearest existing ancestor before creating anything: a scratch
  // path below a symlink must not create files inside a source checkout.
  let ancestor = path;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const destination = resolve(realpathSync(ancestor), relative(ancestor, path));
  for (const checkout of checkouts)
    assert.equal(
      inside(destination, realpathSync(checkout)),
      false,
      "Probe output resolves inside a checkout",
    );
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const actual = realpathSync(path);
  for (const checkout of checkouts)
    assert.equal(
      inside(actual, realpathSync(checkout)),
      false,
      "Probe output resolves inside a checkout",
    );
  assert.equal(
    readdirSync(path).length,
    0,
    "Probe output must be new or empty; refusing to overwrite an earlier run",
  );
  return actual;
}

export function stateEnvironment(directory) {
  return isolatedEnvironment(directory, {
    XDG_STATE_HOME: join(directory, "xdg-state"),
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
    OMNESIS_CONFIG_DIR: join(directory, "config"),
    OMNESIS_EXPERIMENTAL: "0",
    OMNESIS_SYNTHETIC: "0",
  });
}

function phase(phaseName, checkout, output, input) {
  const require = createRequire(join(checkout, "package.json"));
  const core = realpathSync(require.resolve("@omnesis/core"));
  assert.ok(
    inside(core, join(checkout, "packages/core")),
    "Runtime dependencies resolve outside the requested checkout",
  );
  const loader = require.resolve("tsx/esm");
  mkdirSync(join(output, `${phaseName}-runtime`), { recursive: true, mode: 0o700 });
  const result = spawnSync(
    process.execPath,
    ["--import", loader, worker, phaseName, checkout, output],
    {
      cwd: checkout,
      env: stateEnvironment(join(output, `${phaseName}-runtime`)),
      input: input === undefined ? "" : JSON.stringify(input),
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe", "pipe"],
    },
  );
  writeFileSync(join(output, `${phaseName}.log`), `${result.stdout ?? ""}${result.stderr ?? ""}`, {
    mode: 0o600,
  });
  if (result.error || result.status !== 0)
    throw new Error(`${phaseName} failed; see ${phaseName}.log`, { cause: result.error });
  return JSON.parse(result.output[3]);
}

export function runStateProbe({ baselineCheckout, candidateCheckout, output }) {
  assert.ok(
    isAbsolute(baselineCheckout) && isAbsolute(candidateCheckout),
    "Both checkout paths must be absolute",
  );
  const baseline = realpathSync(baselineCheckout);
  const candidate = realpathSync(candidateCheckout);
  const scratch = prepareProbeOutput(output, [baseline, candidate]);
  const provenance = {
    baselineRevision: revision(baseline),
    candidateRevision: revision(candidate),
  };
  try {
    const modes = [];
    for (const encrypted of [false, true]) {
      const mode = encrypted ? "encrypted" : "plaintext";
      const directory = join(scratch, mode);
      mkdirSync(directory, { mode: 0o700 });
      const state = phase("seed", baseline, directory, { encrypted });
      const sqliteHeader = readFileSync(join(directory, "gateway.db")).subarray(0, 16);
      assert.equal(
        sqliteHeader.equals(Buffer.from("SQLite format 3\0")),
        !encrypted,
        "Historical database encoding does not match the requested encryption mode",
      );
      // Token and encryption key values stay in inherited pipes, never artifacts.
      const { private: _private, ...publicState } = state;
      writeFileSync(join(directory, "baseline.json"), JSON.stringify(publicState, null, 2), {
        mode: 0o600,
      });
      const result = phase("upgrade", candidate, directory, state);
      modes.push({
        mode,
        baselineSchema: state.schema,
        candidateSchema: result.schema,
        keyedMigrations: result.keys,
        checks: result.checks,
        downgrade: result.downgrade,
      });
    }
    assert.equal(
      modes[0].candidateSchema,
      modes[1].candidateSchema,
      "Encrypted and plaintext upgrades reached different schema heads",
    );
    const report = {
      format: 1,
      status: "passed",
      ...provenance,
      baselineSchema: modes[0].baselineSchema,
      candidateSchema: modes[0].candidateSchema,
      keyedMigrations: modes[0].keyedMigrations,
      checks: modes.flatMap(({ mode, checks }) => checks.map((check) => `${mode}:${check}`)),
      downgrade: modes[0].downgrade,
      modes,
    };
    writeFileSync(join(scratch, "report.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
    return report;
  } catch (error) {
    writeFileSync(
      join(scratch, "report.json"),
      JSON.stringify({ format: 1, status: "failed", ...provenance, error: error.message }, null, 2),
      { mode: 0o600 },
    );
    throw error;
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const values = {};
    for (let index = 0; index < args.length; index += 2) {
      const key = {
        "--baseline-checkout": "baselineCheckout",
        "--candidate-checkout": "candidateCheckout",
        "--output": "output",
      }[args[index]];
      assert.ok(
        key && args[index + 1] && !values[key],
        "Usage: state-probe.mjs --baseline-checkout ABS --candidate-checkout ABS --output ABS",
      );
      values[key] = args[index + 1];
    }
    assert.ok(
      values.baselineCheckout && values.candidateCheckout && values.output,
      "All three probe arguments are required",
    );
    const report = runStateProbe(values);
    process.stdout.write(
      `State upgrade passed: schema ${report.baselineSchema} -> ${report.candidateSchema}; ${report.checks.length} checks\n`,
    );
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
