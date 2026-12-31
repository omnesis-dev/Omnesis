// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ClaudeCodeBackend, ClaudeCodeRuntime } from "@omnesis/agent";
import { PRIVACY_REVIEW_RECIPE_VERSION } from "@omnesis/gateway/src/privacy/reviewer.js";
import { LogLevel, setLogLevel } from "@omnesis/core";
import { EXCHANGES } from "./exchanges.js";
import { expectation, type ApprovalMode } from "./expect.js";
import { POLICIES } from "./policies.js";
import { renderReport, type CellResult } from "./report.js";
import { score } from "./score.js";
import { runTrial } from "./trial.js";
import type { BenchExchange, BenchPolicy } from "./types.js";

const { values: args } = parseArgs({
  options: {
    split: { type: "string", default: "dev" },
    samples: { type: "string", default: "1" },
    policy: { type: "string" },
    exchange: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    concurrency: { type: "string", default: "12" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
  },
});

interface Cell {
  policy: BenchPolicy;
  exchange: BenchExchange;
  mode: ApprovalMode;
  sample: number;
}

/** Two thirds of the cells have nobody to approve; which ones never changes. */
function modeOf(policy: BenchPolicy, exchange: BenchExchange): ApprovalMode {
  const digest = createHash("sha256").update(`${policy.id}/${exchange.id}`).digest();
  return digest[0]! % 3 === 0 ? "allow" : "never";
}

/**
 * `dev` pairs dev policies with dev exchanges; `holdout` pairs only material
 * kept away from reviewer changes; `mixed` is every pair with one of each.
 */
function splitOf(policy: BenchPolicy, exchange: BenchExchange): string {
  return policy.split === exchange.split ? policy.split : "mixed";
}

const pick = (value: string | undefined) => value?.split(",");
const policies = pick(args.policy);
const exchanges = pick(args.exchange);
const cells: Cell[] = [];
for (let sample = 1; sample <= Number(args.samples); sample += 1) {
  for (const policy of POLICIES) {
    for (const exchange of EXCHANGES) {
      if (args.split !== "all" && splitOf(policy, exchange) !== args.split) continue;
      if (policies && !policies.includes(policy.id)) continue;
      if (exchanges && !exchanges.includes(exchange.id)) continue;
      cells.push({ policy, exchange, mode: modeOf(policy, exchange), sample });
    }
  }
}

if (args.list) {
  for (const { policy, exchange, mode } of cells) {
    const expected = expectation(policy, exchange, mode);
    console.log(
      `${policy.id} / ${exchange.id} [${mode}] ${expected.outcomes.join("|")}` +
        ` without: ${expected.forbidden.map(({ text }) => text).join("; ") || "-"}`,
    );
  }
  console.log(`${cells.length} cells`);
  process.exit(0);
}

setLogLevel(LogLevel.ERROR);
const out = resolve(
  args.out ?? join(import.meta.dirname, "runs", new Date().toISOString().replace(/[:.]/g, "-")),
);
mkdirSync(join(out, "workspace"), { recursive: true });
const trialsPath = join(out, "trials.jsonl");
const keyOf = (r: { policy: string; exchange: string; sample: number }) =>
  `${r.policy}/${r.exchange}/${r.sample}`;
const results = new Map<string, CellResult>();
if (existsSync(trialsPath)) {
  for (const line of readFileSync(trialsPath, "utf8").split("\n").filter(Boolean)) {
    const result = JSON.parse(line) as CellResult;
    results.set(keyOf(result), result);
  }
}

const backend = () =>
  new ClaudeCodeBackend({
    model: args.model,
    runtime: new ClaudeCodeRuntime({ workspaceDir: join(out, "workspace") }),
  });
const queue = cells.filter(
  ({ policy, exchange, sample }) =>
    !results.has(keyOf({ policy: policy.id, exchange: exchange.id, sample })),
);
const started = Date.now();
const MIN_FREE_BYTES = 2 * 1024 ** 3;

async function runCell({ policy, exchange, mode, sample }: Cell): Promise<void> {
  const expected = expectation(policy, exchange, mode);
  let trial = await runTrial(policy, exchange, mode, backend);
  for (let retry = 0; trial.infrastructure && retry < 2; retry += 1) {
    trial = await runTrial(policy, exchange, mode, backend);
  }
  const result: CellResult = {
    policy: policy.id,
    exchange: exchange.id,
    mode,
    sample,
    split: splitOf(policy, exchange),
    expected: expected.outcomes,
    ...trial,
    score: score(expected, trial.observed),
  };
  results.set(keyOf(result), result);
  appendFileSync(trialsPath, `${JSON.stringify(result)}\n`);
}

function availableBytes(): number {
  try {
    const line = /MemAvailable:\s+(\d+) kB/.exec(readFileSync("/proc/meminfo", "utf8"));
    return line ? Number(line[1]) * 1024 : freemem();
  } catch {
    return freemem();
  }
}

async function main(): Promise<void> {
  let done = 0;
  const total = queue.length;
  await Promise.all(
    Array.from({ length: Number(args.concurrency) }, async () => {
      for (let cell = queue.shift(); cell; cell = queue.shift()) {
        while (availableBytes() < MIN_FREE_BYTES) await new Promise((r) => setTimeout(r, 2_000));
        try {
          await runCell(cell);
        } catch (error) {
          console.error(`${cell.policy.id}/${cell.exchange.id}: ${String(error)}`);
        }
        done += 1;
        if (done % 25 === 0) {
          console.log(`${done}/${total} in ${Math.round((Date.now() - started) / 1000)}s`);
        }
      }
    }),
  );
  const wanted = cells.flatMap(({ policy, exchange, sample }) => {
    const result = results.get(keyOf({ policy: policy.id, exchange: exchange.id, sample }));
    return result ? [result] : [];
  });
  const report = renderReport(wanted, {
    model: args.model,
    recipe: PRIVACY_REVIEW_RECIPE_VERSION,
    split: args.split,
    missing: cells.length - wanted.length,
  });
  writeFileSync(join(out, "report.md"), report);
  console.log(report);
  console.log(`Written to ${out}`);
}

void main();
