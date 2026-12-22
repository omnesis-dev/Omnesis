// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Compare a vector search that reads every candidate row with one that skips
 * the rows its compact codes rule out (`search.vector.compactRerank`), on the
 * same index, the same graph and the same query vectors, in alternation.
 *
 * Give it a COPY of an index: it writes the codes that are missing. It prints
 * counts and timings only, never a query or a result.
 *
 *   npx tsx scripts/bench-compact-rerank.mts --config-dir DIR --questions FILE
 *       [--embedder http://localhost:8001/v1] [--model NAME] [--prefix TEXT]
 *       [--truth FILE] [--readers 0,4,8] [--limit 50] [--over-fetch 10]
 *       [--seconds 50] [--warm]
 *
 * FILE is a JSON array of `{ "text": string, "filters"?: SearchFilters }`.
 * `--truth` is a JSON array with, per question, the rowids of its exact nearest
 * neighbours, best first; with it the report adds recall against them.
 * `--over-fetch` is how many candidates the graph names per result.
 * Every search is preceded by asking the operating system to forget index.db
 * (Linux), unless `--warm` is given.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { resolveWorkerEntry } from "@omnesis/core";
import { openIndexDb, purgeUsearchSidecars } from "../packages/gateway/src/indexer/db.js";
import { prepareEncryptedGraphForBoot } from "../packages/gateway/src/indexer/usearch-sidecar-boot.js";
import { UsearchReadRegistry } from "../packages/gateway/src/indexer/usearch-read-registry.js";
import { vectorCodesStep } from "../packages/gateway/src/indexer/vector-codes.js";
import {
  hnswSearchCandidates,
  type VectorSearchCost,
} from "../packages/gateway/src/search/vector-hnsw.js";
import { resolveGatewayStorageEncryptionKeys } from "../packages/gateway/src/storage-encryption.js";
import { ThreadedRowReaders } from "../packages/gateway/src/workers/row-readers.js";
import type { SearchFilters } from "../packages/gateway/src/search/types.js";

const { values: args } = parseArgs({
  options: {
    "config-dir": { type: "string" },
    questions: { type: "string" },
    embedder: { type: "string", default: "http://localhost:8001/v1" },
    model: { type: "string", default: "Qwen/Qwen3-Embedding-0.6B" },
    prefix: {
      type: "string",
      default:
        "Instruct: Given a search query, retrieve relevant documents that answer it\nQuery: ",
    },
    truth: { type: "string" },
    readers: { type: "string", default: "4" },
    limit: { type: "string", default: "50" },
    "over-fetch": { type: "string", default: "10" },
    seconds: { type: "string", default: "50" },
    warm: { type: "boolean", default: false },
  },
});
const configDir = args["config-dir"];
if (!configDir || !args.questions) throw new Error("--config-dir and --questions are required");

const questions = JSON.parse(readFileSync(args.questions, "utf8")) as Array<{
  text: string;
  filters?: SearchFilters;
}>;
const truth = args.truth ? (JSON.parse(readFileSync(args.truth, "utf8")) as number[][]) : null;
const limit = Number(args.limit);
const path = join(configDir, "index.db");
const keys = await resolveGatewayStorageEncryptionKeys(configDir);
const encryption = keys?.indexDbKey ? { encryptionKey: keys.indexDbKey } : {};

const writer = openIndexDb(path, encryption);
const fillStart = performance.now();
let batches = 0;
for (;;) {
  const step = vectorCodesStep(writer, { enabled: true, batchSize: 500 });
  if (step === "idle") break;
  if (step === "filled-batch") batches++;
}
if (batches > 0) {
  console.log(
    `wrote ${batches} batches of codes in ${((performance.now() - fillStart) / 1000).toFixed(0)}s`,
  );
}
// An encrypted install keeps its graph sealed between runs; open it as a gateway boot does.
if (keys?.indexDbKey) prepareEncryptedGraphForBoot(writer, configDir, keys.indexDbKey);
writer.close();

const vectors: Float32Array[] = [];
for (let i = 0; i < questions.length; i += 16) {
  const reply = await fetch(`${args.embedder}/embeddings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: args.model,
      input: questions.slice(i, i + 16).map((q) => args.prefix + q.text),
    }),
  });
  if (!reply.ok) throw new Error(`embedder answered ${reply.status}`);
  const { data } = (await reply.json()) as { data: Array<{ embedding: number[] }> };
  vectors.push(...data.map((d) => new Float32Array(d.embedding)));
}

const db = openIndexDb(path, {
  readonly: true,
  mmapBytes: 0,
  cacheSizeBytes: 64 * 1024 * 1024,
  ...encryption,
});
db.exec("PRAGMA temp_store = MEMORY");
const graph = new UsearchReadRegistry(db, configDir);
if (graph.size() === 0) throw new Error("the vector graph is empty: nothing would be measured");
const entry = resolveWorkerEntry(
  "../packages/gateway/src/workers/row-reader-worker.ts",
  import.meta.url,
  "../packages/gateway/src/workers/register-tsx.mjs",
);
const arms = [
  { name: "every row", readers: undefined },
  ...args.readers.split(",").map((count) => ({
    name: `skipping, ${count} readers`,
    readers: new ThreadedRowReaders(
      Number(count),
      entry,
      {
        indexDbPath: path,
        backgroundWorkerNice: 0,
        ...(keys?.indexDbKeyHex ? { indexDbKeyHex: keys.indexDbKeyHex } : {}),
      },
      (reason) => console.error(`row reader stopped: ${reason}`),
    ),
  })),
];
await new Promise((resolve) => setTimeout(resolve, 2_000));

const samples = arms.map(() => ({
  ms: [] as number[],
  graph: [] as number[],
  bounds: [] as number[],
  read: [] as number[],
  rows: [] as number[],
  identical: 0,
  recall10: [] as number[],
  recall50: [] as number[],
}));
const deadline = Date.now() + Number(args.seconds) * 1000;
let asked = 0;
for (let q = 0; q < questions.length && Date.now() < deadline; q++) {
  const answers: string[] = [];
  for (let k = 0; k < arms.length; k++) {
    // Rotate which arm goes first, so none profits from another's reads.
    const a = (q + k) % arms.length;
    if (!args.warm) execFileSync("dd", [`if=${path}`, "iflag=nocache", "count=0", "status=none"]);
    const cost: VectorSearchCost = { rowsRead: 0, graphMs: 0, boundsMs: 0, readMs: 0 };
    const start = performance.now();
    const results = hnswSearchCandidates(graph, db, vectors[q], questions[q].filters ?? {}, limit, {
      alwaysOverFetch: true,
      hnswOverFetch: Number(args["over-fetch"]),
      readers: arms[a].readers,
      cost,
    });
    const s = samples[a];
    s.ms.push(performance.now() - start);
    s.graph.push(cost.graphMs);
    s.bounds.push(cost.boundsMs);
    s.read.push(cost.readMs);
    s.rows.push(cost.rowsRead);
    answers[a] = JSON.stringify(results);
    if (truth && !questions[q].filters) {
      const recall = (n: number) => {
        const found = new Set(results.slice(0, n).map((r) => r.chunkRowid));
        const nearest = truth[q].slice(0, n);
        return nearest.filter((r) => found.has(r)).length / nearest.length;
      };
      s.recall10.push(recall(10));
      s.recall50.push(recall(50));
    }
  }
  answers.forEach((answer, a) => (samples[a].identical += answer === answers[0] ? 1 : 0));
  asked++;
}

const at = (xs: number[], f: number) =>
  [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * f))].toFixed(1);
const mean = (xs: number[]) => (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4);
console.log(`${asked} questions, ${args.warm ? "warm" : "index.db evicted before each search"}`);
arms.forEach((arm, a) => {
  const s = samples[a];
  console.log(
    `${arm.name}: p50 ${at(s.ms, 0.5)} p90 ${at(s.ms, 0.9)} p99 ${at(s.ms, 0.99)} ms` +
      ` | graph ${at(s.graph, 0.5)} bounds ${at(s.bounds, 0.5)} rows ${at(s.read, 0.5)}` +
      ` | rows read p50 ${at(s.rows, 0.5)} p90 ${at(s.rows, 0.9)}` +
      ` | identical ${s.identical}/${asked}` +
      (truth ? ` | recall@10 ${mean(s.recall10)} recall@50 ${mean(s.recall50)}` : ""),
  );
});
for (const arm of arms) await arm.readers?.close();
graph.close();
if (keys?.indexDbKey) purgeUsearchSidecars(configDir);
db.close();
