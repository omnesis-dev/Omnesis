// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual, metered planner. All searches are in separate offline workers.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { model } from "../luna.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { checkPinnedServer, endpoint } from "../archive/vectors.mjs";
import { prepare } from "./prepare-ahead.mjs";
import { digest } from "./cases.mjs";
import { format, phrases } from "./mixed-query.mjs";
import type { Retrieval, measure } from "./mixed-worker.mjs";

export function retrieval(
  input: Retrieval,
  candidate?: string,
): Awaited<ReturnType<typeof measure>> {
  const file = candidate
    ? join(candidate, "evals/brain-life/decisions/mixed-worker.mts")
    : fileURLToPath(new URL("mixed-worker.mts", import.meta.url));
  const child = spawnSync(process.execPath, ["--import", "tsx", file], {
    input: JSON.stringify(input),
    stdio: ["pipe", "ignore", "inherit", "pipe"],
    encoding: "utf8",
    timeout: 15 * 60_000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      NODE_ENV: "test",
      OMNESIS_RUNTIME_MODE: "test",
      OMNESIS_TELEMETRY: "off",
      ARCHIVE_EVAL_WORKER: "1",
    },
  });
  if (child.status !== 0 || child.error || !child.output[3])
    throw child.error ?? Error("Mixed library worker failed");
  return JSON.parse(child.output[3]);
}

export function config() {
  const advance = process.argv[2] === "--ahead";
  if (advance) process.argv.splice(2, 1);
  const full = process.argv[2] === "--wide";
  if (full) process.argv.splice(2, 1);
  const vectors = process.argv[2] === "--cache" ? process.argv.splice(2, 2)[1] : undefined;
  const server =
    vectors && process.argv[2] === "--populate"
      ? endpoint(process.argv.splice(2, 2)[1]!)
      : undefined;
  return {
    advance,
    full,
    session: argumentsFor(["practice", "alternates", "contrast", "crowded"] as const),
    index: vectors ? { cache: vectors, server } : undefined,
  };
}

async function compare({ session, index, full, advance }: ReturnType<typeof config>) {
  if (index?.server) await checkPinnedServer(index.server);
  const input = { bank: session.bank, index, full };
  if (advance) {
    const init = retrieval({ bank: session.bank, prepare: true });
    const { receipt, proposed, tokens } = await prepare(session, init.units);
    const run = retrieval({
      ...input,
      evaluate: { keywords: true, ...(session.mode === "dry" ? {} : { ahead: [...proposed] }) },
    });
    if (init.intake !== run.intake) throw Error("Changed advance inputs");
    return {
      receipt,
      tokens,
      valid: proposed.size,
      nonempty: [...proposed.values()].filter((s) => s.length).length,
      entries: init.units.reduce((n, u) => n + u.rows.length, 0),
      available: run.available,
      recordsPerLibrary: run.recordsPerLibrary,
      engines: run.engines,
      rosterDigest: run.rosterDigest,
      reads: full ? 8 : 6,
      grades:
        session.mode === "dry" || receipt.completed === receipt.assigned ? run.grades : undefined,
    };
  }
  return (await plannedReads({ session, index, full, advance })).summary;
}

// Reading experiments replay the planner receipts without asking it again.
export async function plannedReads(
  { session, index, full }: ReturnType<typeof config>,
  collect = false,
) {
  const input = { bank: session.bank, index, full };
  const { snapshot, prompts } = retrieval(input);
  const search = prompts.map((input, i) => ({
    arm: "plan",
    dir: join(session.root, "request-" + i),
    unit: { i, input },
  }));
  const plan = {
    model,
    bank: session.bank,
    format,
    snapshot,
    requests: prompts.map((s) => digest(s)),
  };
  const proposed = new Map<number, string[]>();
  const tokens = { input: 0, cached: 0, output: 0 };
  const receipt = await replay(
    session,
    plan,
    search,
    () => format,
    (_, row, raw, usage) => {
      if (usage) {
        tokens.input += usage.inputTokens + usage.cachedTokens;
        tokens.cached += usage.cachedTokens;
        tokens.output += usage.outputTokens;
      }
      const value = phrases(raw);
      if (value) proposed.set(row.i, value);
    },
  );
  const run = retrieval({
    ...input,
    evaluate: session.mode === "dry" ? {} : { guided: [...proposed] },
    ...(collect ? { collect: "read" as const } : {}),
  });
  if (run.snapshot !== snapshot) throw Error("Changed inputs");
  return {
    run,
    summary: {
      receipt,
      tokens,
      valid: proposed.size,
      nonempty: [...proposed.values()].filter((s) => s.length).length,
      recordsPerLibrary: run.recordsPerLibrary,
      engines: run.engines,
      rosterDigest: run.rosterDigest,
      reads: full ? 8 : 6,
      grades:
        session.mode === "dry" || receipt.completed === receipt.assigned ? run.grades : undefined,
    },
  };
}
// Exercise the search engine with many recent distractors without
// preparing a model reservation or mixing these traces with reader runs.
async function main() {
  if (process.argv[2] !== "--traffic") return compare(config());
  process.argv.splice(2, 1);
  const { session, full, advance, index } = config();
  if (session.mode !== "dry" || advance || !["alternates", "contrast"].includes(session.bank))
    throw Error("Traffic supports only dry alternates and dry contrast");
  if (index?.server) await checkPinnedServer(index.server);
  const run = retrieval({ bank: session.bank, index, full, traffic: true, evaluate: {} });
  return {
    traffic: true,
    reads: full ? 8 : 6,
    recordsPerLibrary: run.recordsPerLibrary,
    engines: run.engines,
    snapshot: run.snapshot,
    rosterDigest: run.rosterDigest,
    grades: run.grades,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(JSON.stringify(await main()) + "\n");
