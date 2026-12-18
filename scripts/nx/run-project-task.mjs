// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runCheckCommand, checkFailureMessage } from "../lib/check-process.mjs";
import { assertTreeFingerprint } from "./tree-state.mjs";

function run(command, args) {
  return runCheckCommand(command, args, { env: process.env, detached: false });
}

export async function main([kind, projectRoot]) {
  if (!kind || !projectRoot) throw new Error("Expected task kind and project root");
  if (process.env.OMNESIS_TREE_FINGERPRINT) {
    assertTreeFingerprint(process.env.OMNESIS_TREE_BASE, process.env.OMNESIS_TREE_FINGERPRINT);
  }
  if (kind === "unit") {
    const hasTests =
      existsSync(projectRoot) &&
      [...walk(projectRoot)].some(
        (path) => /\.test\.(?:ts|mjs)$/.test(path) && !path.endsWith(".e2e.test.ts"),
      );
    if (!hasTests) {
      const allowlist = JSON.parse(readFileSync("scripts/nx/no-unit-test-projects.json", "utf8"));
      if (allowlist.includes(projectRoot)) {
        process.stdout.write(`[nx] ${projectRoot} has a reviewed no-unit-test exception.\n`);
        return 0;
      }
      throw new Error(
        `${projectRoot} has no unit tests and no reviewed exception; refusing a zero-test green task.`,
      );
    }
    return run(process.execPath, ["scripts/run-check.mjs", "unit", projectRoot, ...shardArgs()]);
  }
  if (kind === "typecheck") {
    const configs = [
      join(projectRoot, "tsconfig.json"),
      join(projectRoot, "tsconfig.tests.json"),
    ].filter(existsSync);
    if (configs.length === 0) {
      process.stdout.write(`[nx] ${projectRoot} has no TypeScript config; typecheck is a no-op.\n`);
      return 0;
    }
    for (const config of configs) {
      const code = await run(process.execPath, ["scripts/run-check.mjs", "typecheck", config]);
      if (code !== 0) return code;
    }
    return 0;
  }
  throw new Error(`Unknown Nx project task: ${kind}`);
}

/**
 * CI spreads an affected unit run across parallel jobs by giving each the same
 * OMNESIS_UNIT_SHARD (K/N): every project then runs only its K-th slice of
 * files. A small project may have none in a slice, which is not a failure
 * there because the other slices run its files.
 */
export function shardArgs(env = process.env) {
  const shard = env.OMNESIS_UNIT_SHARD;
  if (!shard) return [];
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard);
  if (!match || Number(match[1]) > Number(match[2]))
    throw new Error(`OMNESIS_UNIT_SHARD must be K/N with 1 <= K <= N, got ${shard}`);
  return [`--shard=${shard}`, "--passWithNoTests"];
}

function* walk(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (["node_modules", "dist", ".build", "build"].includes(entry.name)) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => (process.exitCode = code))
    .catch((error) => {
      process.stderr.write(`${checkFailureMessage(error)}\n`);
      process.exitCode = 1;
    });
}
