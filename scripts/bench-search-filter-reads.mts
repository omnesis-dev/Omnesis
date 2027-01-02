// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Benchmark for how a search resolves its `source:` and person filters, on a
 * large, encrypted, invented corpus where one person is on most documents.
 *
 *   npx tsx scripts/bench-search-filter-reads.mts build   <dir> [documents=300000]
 *   npx tsx scripts/bench-search-filter-reads.mts measure <dir> [runs=7] [out.json]
 *
 * `build` creates `<dir>/omnesis.db` (the full gateway schema, keyed like a
 * production store) and `<dir>/index.db`. Documents are spread over twelve
 * invented sources; "maya" (with a merged-away alias) is on about 60% of them
 * and "jamie" on about 10%. One document in a hundred is indexed for text, so
 * the candidate stage stays small and the filter resolution is what varies.
 * The store has no planner statistics: with statistics showing that the
 * source pair repeats, SQLite skips ahead through a `SELECT DISTINCT` on its
 * own, and the scan this measures does not happen.
 *
 * `measure` runs real searches through `SearchPipeline` with a real io worker,
 * one after another, while a 1 ms timer ticks and `monitorEventLoopDelay`
 * samples the main thread. On a checkout whose pipeline takes filter reads
 * (`setFilterReads`) they go to the worker; on one that does not, they run on
 * the main handle, as before. It works on both, so run it from a worktree of
 * the base commit and of the branch against the same `<dir>`. For each query
 * it reports search latency (p50, p95, worst), the main thread's longest
 * blocked stretch (median and worst of the per-run maxima), and the process's
 * peak RSS. With `out.json`, it also writes each query's results and notices,
 * so two checkouts can be compared byte for byte.
 *
 * Never point it at a live config directory; it writes the store it measures.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

import { createDatabase, openReadOnlyDatabase } from "../packages/gateway/src/db.js";
import {
  createIndexDatabase,
  EMBEDDING_DIM,
  setIndexedDocument,
  upsertChunks,
} from "../packages/gateway/src/indexer/db.js";
import { Scheduler } from "../packages/gateway/src/scheduler/scheduler.js";
import { IoTaskRunner } from "../packages/gateway/src/scheduler/runners/io.js";
import { ioGateFromScheduler } from "../packages/gateway/src/scheduler/io-ops.js";
import { SearchPipeline } from "../packages/gateway/src/search/pipeline.js";

const [mode, dir, ...rest] = process.argv.slice(2);
if ((mode !== "build" && mode !== "measure") || !dir) {
  console.error("usage: bench-search-filter-reads.mts build|measure <dir> [args]");
  process.exit(2);
}
const dbPath = join(dir, "omnesis.db");
const indexPath = join(dir, "index.db");
const keyPath = join(dir, "key.hex");
/** The main read handle's and an io worker's page caches (`runtime-settings.ts`). */
const MAIN_READ_CACHE_BYTES = 256 * 1024 * 1024;
const IO_READ_CACHE_BYTES = 64 * 1024 * 1024;
const NOW = "2026-01-01T00:00:00Z";

const SOURCES: Array<[string, string]> = [
  ["google:maya@example.com", "gmail:maya@example.com"],
  ["google:maya@example.com", "gcal:maya@example.com"],
  ["google:maya@example.com", "gdrive:maya@example.com"],
  ["google:jamie@example.org", "gmail:jamie@example.org"],
  ["outlook:maya@example.io", "outlook-mail:maya@example.io"],
  ["whatsapp:local", "whatsapp:local"],
  ["imessage:local", "imessage:local"],
  ["obsidian:vault", "obsidian-notes:vault"],
  ["notion:studio-northstar", "notion:studio-northstar"],
  ["slack:riverside", "slack:riverside"],
  ["web:local", "web:local"],
  ["apple:local", "apple-notes:local"],
];

const QUERIES = [
  "source:gmail budget review",
  "source:google budget review",
  "from:maya budget review",
  "with:maya budget review",
  "from:maya to:jamie budget review",
  "source:gmail from:maya budget review",
];

let seed = 0x5eed1234;
function random(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function build(): void {
  const documents = Number(rest[0] ?? 300_000);
  if (existsSync(dbPath)) throw new Error(`${dbPath} exists; use a fresh directory`);
  mkdirSync(dir, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(keyPath, key.toString("hex"));
  const db = createDatabase(dbPath, { encryptionKey: key });
  const index = createIndexDatabase(indexPath);
  const person = db.prepare(
    `INSERT INTO people (id,canonical_name,merged_into,source,first_seen,last_seen,created_at,updated_at)
     VALUES (?,?,?,'extracted',?,?,?,?)`,
  );
  person.run("maya", "Example person maya", null, NOW, NOW, NOW, NOW);
  person.run("maya-alias", "Example person maya (alias)", "maya", NOW, NOW, NOW, NOW);
  person.run("jamie", "Example person jamie", null, NOW, NOW, NOW, NOW);
  const insert = db.prepare(
    `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES (?,?,?,?,'Notes',?,?,'{"documentType":"email"}',?,?,?,?)`,
  );
  const link = db.prepare(
    "INSERT INTO document_people (document_id,person_id,role) VALUES (?,?,?)",
  );
  const batch = 5_000;
  for (let start = 0; start < documents; start += batch) {
    const chunks: Parameters<typeof upsertChunks>[1] = [];
    db.transaction(() => {
      for (let i = start; i < Math.min(documents, start + batch); i++) {
        const id = `doc-${i}`;
        const [providerId, sourceId] = SOURCES[Math.floor(random() * SOURCES.length)];
        const content = `Invented notes ${i}: quarterly budget review, venue schedule and draft invoice.`;
        insert.run(id, providerId, sourceId, id, content, `h-${id}`, NOW, NOW, NOW, NOW);
        const r = random();
        if (r < 0.6)
          link.run(id, r < 0.45 ? "maya" : "maya-alias", r < 0.3 ? "recipient" : "sender");
        if (random() < 0.1) link.run(id, "jamie", random() < 0.5 ? "recipient" : "sender");
        if (i % 100 === 0)
          chunks.push({
            id: `chunk-${id}`,
            documentId: id,
            chunkIndex: 0,
            content,
            embedding: new Float32Array(EMBEDDING_DIM),
            sourceId,
            documentType: "email",
            title: "Notes",
            sourceCreatedAt: NOW,
          });
      }
    })();
    if (chunks.length) {
      upsertChunks(index, chunks);
      for (const c of chunks) setIndexedDocument(index, c.documentId, `h-${c.documentId}`, 1);
    }
  }
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  index.close();
  console.log(JSON.stringify({ documents, sources: SOURCES.length }));
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

async function measure(): Promise<void> {
  const runs = Number(rest[0] ?? 7);
  const out = rest[1];
  const keyHex = readFileSync(keyPath, "utf8").trim();
  const main = openReadOnlyDatabase(dbPath, {
    encryptionKey: Buffer.from(keyHex, "hex"),
    cacheSizeBytes: MAIN_READ_CACHE_BYTES,
  });
  const index = createIndexDatabase(indexPath);
  const scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: dbPath,
      gatewayDbKeyHex: keyHex,
      concurrency: 1,
      cacheSizeBytes: IO_READ_CACHE_BYTES,
      heartbeatIntervalMs: 1_000,
      heartbeatWarnGapMs: 60_000,
      workerUrl: new URL("../packages/gateway/src/workers/io-worker.ts", import.meta.url),
      workerExecArgv: [
        "--import",
        new URL("../packages/gateway/src/workers/register-tsx.mjs", import.meta.url).href,
      ],
    }),
  );
  await scheduler.start();
  const gate = ioGateFromScheduler(scheduler);
  const pipeline = new SearchPipeline({
    indexDb: index,
    queryEnricher: { resolvePersonIds: (ref) => [ref], getSelfPersonId: () => "maya" },
  });
  pipeline.setGatewayDb(main);
  const withPort = pipeline as unknown as { setFilterReads?: (reads: unknown) => void };
  const offMain = typeof withPort.setFilterReads === "function";
  if (offMain) withPort.setFilterReads!(gate);

  const golden: Record<string, unknown> = {};
  const report: Record<string, unknown> = {};
  // Warm both handles' caches once per query, as a gateway that has been up a while has.
  for (const text of QUERIES) await pipeline.search({ text, limit: 20 });
  for (const text of QUERIES) {
    const latency: number[] = [];
    const blocked: number[] = [];
    for (let run = 0; run < runs; run++) {
      const histogram = monitorEventLoopDelay({ resolution: 1 });
      let last = performance.now();
      let gap = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        gap = Math.max(gap, now - last);
        last = now;
      }, 1);
      histogram.enable();
      const t = performance.now();
      const response = await pipeline.search({ text, limit: 20 });
      latency.push(performance.now() - t);
      clearInterval(timer);
      histogram.disable();
      gap = Math.max(gap, performance.now() - last);
      blocked.push(Math.max(gap, histogram.max / 1e6));
      if (run === 0)
        golden[text] = {
          results: response.results.map((r) => [r.documentId, r.score]),
          notices: response.notices ?? [],
        };
    }
    report[text] = {
      latencyMs: {
        p50: Math.round(percentile(latency, 0.5)),
        p95: Math.round(percentile(latency, 0.95)),
        worst: Math.round(Math.max(...latency)),
      },
      blockedMs: {
        median: Math.round(percentile(blocked, 0.5)),
        worst: Math.round(Math.max(...blocked)),
      },
    };
  }
  await scheduler.dispose();
  main.close();
  index.close();
  if (out) writeFileSync(out, JSON.stringify(golden, null, 1));
  console.log(
    JSON.stringify(
      {
        offMain,
        runs,
        peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
        queries: report,
      },
      null,
      1,
    ),
  );
}

if (mode === "build") build();
else await measure();
// The io runner's worker can keep the process alive after its scheduler is
// disposed; the measurement is printed, so end here.
process.exit(0);
