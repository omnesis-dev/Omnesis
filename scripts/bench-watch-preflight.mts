// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Benchmark for a span-bounded Watch preflight (`POST /admin/watch/preflight`
 * with `days`) on a large, encrypted, invented watch journal.
 *
 *   npx tsx scripts/bench-watch-preflight.mts build   <dir> [events=200000] [people=20000]
 *   npx tsx scripts/bench-watch-preflight.mts measure <dir> [runs=5]
 *
 * `build` creates `<dir>/omnesis.db` (the full gateway schema, keyed like a
 * production store) holding one source profile and an invented person
 * directory, and `<dir>/watch.db` (the watch journal, keyed) holding `events`
 * invented events over the last 120 days: document events about a few
 * thousand documents, and one index event for every fifth of them, stamped a
 * few hours behind it, as a sweep catching up does.
 *
 * `measure` opens both the way the gateway does — the journal through
 * `WatchJournalStore`, the corpus read-only, and a real io worker over both —
 * then runs a 90-day preflight of a procedural candidate `runs` times. Each run
 * reports the wall time, the longest main-thread block and the total blocked
 * time over 50 ms (from a 5 ms ticker), and `monitorEventLoopDelay`'s maximum.
 * It also times each journal read the preflight makes — where the window
 * starts and its 60,000-event read — called directly on a second connection,
 * which is what the io worker spends on them. A run's result is printed as a digest, so two builds
 * can be compared for identical output.
 *
 * Never point it at a live config directory; it writes the stores it measures.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

import { Ontology, type AnalyticsPort } from "../packages/watch/src/index.js";
import { createDatabase, openReadOnlyDatabase } from "../packages/gateway/src/db.js";
import { Scheduler } from "../packages/gateway/src/scheduler/scheduler.js";
import { IoTaskRunner } from "../packages/gateway/src/scheduler/runners/io.js";
import { ioGateFromScheduler } from "../packages/gateway/src/scheduler/io-ops.js";
import { buildOntologySnapshot } from "../packages/gateway/src/watch/ontology.js";
import { preflight } from "../packages/gateway/src/watch/preflight.js";
import { WatchJournalStore, type NewJournalEvent } from "../packages/gateway/src/watch/store.js";
import {
  journalEventsAfter,
  journalReplayStart,
} from "../packages/gateway/src/watch/journal-document.js";
import { openEncryptedSqlite } from "../packages/gateway/src/sqlite-encryption.js";

const [mode, dir, arg1, arg2] = process.argv.slice(2);
if ((mode !== "build" && mode !== "measure") || !dir) {
  console.error("usage: bench-watch-preflight.mts build|measure <dir> [args]");
  process.exit(2);
}
const dbPath = join(dir, "omnesis.db");
const journalPath = join(dir, "watch.db");
const keyPath = join(dir, "key.hex");
const WORKER_URL = new URL("../packages/gateway/src/workers/io-worker.ts", import.meta.url);
const LOADER_URL = new URL("../packages/gateway/src/workers/register-tsx.mjs", import.meta.url)
  .href;

/** The clock every run is measured against, so the 90-day window is fixed. */
const NOW = Date.UTC(2026, 5, 1, 12);
const DAY = 86_400_000;
const SENDER = "b3f2a9d4-0000-4000-8000-000000000002";
const SELF = "0a1b2c3d-0000-4000-8000-000000000001";

let seed = 0x5eed1234;
function random(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function uuid(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

const WORDS =
  "budget review quarterly marathon entry form venue schedule invoice notes draft planning".split(
    " ",
  );
function title(): string {
  const words: string[] = [];
  for (let i = 0; i < 6; i++) words.push(WORDS[Math.floor(random() * WORDS.length)]!);
  return words.join(" ");
}

function build(): void {
  const events = Number(arg1 ?? 200_000);
  const people = Number(arg2 ?? 20_000);
  if (existsSync(dbPath)) throw new Error(`${dbPath} exists; use a fresh directory`);
  mkdirSync(dir, { recursive: true });
  const key = randomBytes(32);
  writeFileSync(keyPath, key.toString("hex"));

  const db = createDatabase(dbPath, { encryptionKey: key });
  db.prepare(
    `INSERT INTO source_document_profiles (source_type, profile_json, published_at) VALUES ('gmail', ?, 0)`,
  ).run(
    JSON.stringify({
      documentTypes: ["email"],
      personRoles: ["sender", "recipient"],
      metadataFields: [],
    }),
  );
  const at = "2026-01-01T00:00:00Z";
  const person = db.prepare(
    `INSERT INTO people (id, canonical_name, merged_into, source, is_self, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, NULL, 'test', ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    person.run(SELF, "Owner", 1, at, at, at, at);
    person.run(SENDER, "Sender", 0, at, at, at, at);
    for (let i = 0; i < people; i++)
      person.run(uuid("c0ffee00", i), `Person ${i}`, 0, at, at, at, at);
  })();
  db.close();

  const journal = WatchJournalStore.open(journalPath, key);
  const documents = Math.max(1, Math.floor(events / 8));
  const start = NOW - 120 * DAY;
  const step = (120 * DAY) / events;
  const batch: NewJournalEvent[] = [];
  const flush = () => {
    journal.commit({ events: batch });
    batch.length = 0;
  };
  for (let i = 0; i < events; i++) {
    const observed = new Date(start + i * step).toISOString();
    const docId = uuid("d0c00000", Math.floor(random() * documents));
    if (i % 5 === 4) {
      // A sweep stamps the corpus's own indexed-at, hours behind.
      const stamped = new Date(start + i * step - 3 * 3_600_000).toISOString();
      batch.push({
        kind: "doc.indexed",
        occurredAt: stamped,
        observedAt: stamped,
        payload: { docId, eventIndexedAt: stamped },
      });
    } else {
      batch.push({
        kind: "doc.event",
        occurredAt: observed,
        observedAt: observed,
        payload: {
          op: random() < 0.3 ? "created" : "updated",
          docId,
          sourceId: "gmail",
          providerId: "google",
          documentType: "email",
          title: title(),
          semanticTime: observed,
          changedFields: [],
          contentChanged: true,
          metadata: { extra: {} },
          people: [
            {
              personId: random() < 0.05 ? SENDER : uuid("c0ffee00", Math.floor(random() * people)),
              role: "sender",
              isSelf: false,
            },
            { personId: SELF, role: "recipient", isSelf: true },
          ],
        },
      });
    }
    if (batch.length >= 5_000) flush();
  }
  if (batch.length > 0) flush();
  console.log(JSON.stringify({ events: journal.count(), people: people + 2 }));
}

function candidate(fingerprint: string): unknown {
  return {
    name: "sender-writes",
    firing_policy: "stays_active",
    ontology_fingerprint: fingerprint,
    nodes: [
      {
        id: "mail",
        type: "source.document_event",
        filter: {
          source: "gmail",
          event: ["created", "updated"],
          documentType: "email",
          people: [{ role: "sender", person: SENDER }],
        },
        output_map: { doc_id: "$e.docId" },
      },
    ],
    sink: { input: "mail", output_map: { doc_id: "$n.mail.doc_id" } },
  };
}

const NO_ANALYTICS: AnalyticsPort = {
  query: () => Promise.resolve({ rows: [], columns: [] } as never),
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** Longest and total main-thread blocks over 50 ms, seen from a 5 ms ticker. */
function blockWatcher() {
  let last = performance.now();
  let worst = 0;
  let total = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - last - 5;
    if (gap > worst) worst = gap;
    if (gap > 50) total += gap;
    last = now;
  }, 5);
  return {
    stop: () => {
      clearInterval(timer);
      return { worstMs: Math.round(worst), blockedMs: Math.round(total) };
    },
  };
}

function timed<T>(fn: () => T): [T, number] {
  const t = performance.now();
  const out = fn();
  return [out, Math.round(performance.now() - t)];
}

async function measure(): Promise<void> {
  const runs = Number(arg1 ?? 5);
  const key = Buffer.from(readFileSync(keyPath, "utf8").trim(), "hex");
  const results: Array<Record<string, number | string>> = [];
  for (let run = 0; run < runs; run++) {
    // Fresh handles per run: the first read pays decryption, as it does once
    // the page cache has turned over on a busy gateway.
    const journal = WatchJournalStore.open(journalPath, key);
    const db = openReadOnlyDatabase(dbPath, { encryptionKey: key });
    const scheduler = new Scheduler({ enablePreemption: false });
    scheduler.registerRunner(
      new IoTaskRunner({
        gatewayDbPath: dbPath,
        gatewayDbKeyHex: key.toString("hex"),
        workerUrl: WORKER_URL,
        workerExecArgv: ["--import", LOADER_URL],
        watchJournal: { path: journalPath, keyHex: key.toString("hex") },
      }),
    );
    await scheduler.start();
    const io = ioGateFromScheduler(scheduler);
    const ontology = async () =>
      Ontology.parse(
        await buildOntologySnapshot({ db, analyticsDb: null, semanticallyIndexed: () => true }),
      );
    const fingerprint = (await ontology()).fingerprint;
    const deps = {
      journal,
      replay: {
        start: io.watchReplayStart,
        page: async (afterSeq: number, limit: number) => {
          const page = await io.watchJournalEvents(afterSeq, limit);
          journal.reportUnreadable(page.unreadable);
          return page;
        },
      },
      journalHistories: io.watchDocumentHistories,
      now: () => NOW,
      ontology,
      analytics: () => NO_ANALYTICS,
      recall: { score: () => 0 },
      canScore: () => true,
    };

    const delay = monitorEventLoopDelay({ resolution: 5 });
    const blocks = blockWatcher();
    delay.enable();
    // Let the histogram's own timer start: it measures from its first tick, so
    // a block in the same turn as `enable()` would go unseen.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const t = performance.now();
    const outcome = await preflight(deps as never, candidate(fingerprint) as never, { days: 90 });
    const wallMs = Math.round(performance.now() - t);
    delay.disable();
    const { worstMs, blockedMs } = blocks.stop();
    const digest = createHash("sha256").update(JSON.stringify(outcome)).digest("hex").slice(0, 16);

    // Each journal read the preflight makes, timed on its own on a second
    // connection like the io worker's (after the run, so warm): what the io
    // worker now spends, off the main thread.
    const reader = openEncryptedSqlite(journalPath, { key, readonly: true });
    const [head, headMs] = timed(() => journal.head());
    const [start, firstSeqMs] = timed(() =>
      journalReplayStart(reader, new Date(NOW - 90 * DAY).toISOString(), head - 60_000),
    );
    const [, readMs] = timed(() => journalEventsAfter(reader, start.afterSeq, 60_000));
    reader.close();
    const [, ontologyMs] = await (async () => {
      const t0 = performance.now();
      const o = await ontology();
      return [o, Math.round(performance.now() - t0)] as const;
    })();

    results.push({
      run,
      wallMs,
      worstBlockMs: worstMs,
      blockedMs,
      loopDelayMaxMs: Math.round(delay.max / 1e6),
      warmHeadMs: headMs,
      warmFirstSeqMs: firstSeqMs,
      warmRead60kMs: readMs,
      warmOntologyMs: ontologyMs,
      digest,
    });
    console.log(JSON.stringify(results[results.length - 1]));
    await scheduler.dispose();
    db.close();
    journal.close();
  }
  const summary: Record<string, unknown> = {};
  for (const field of [
    "wallMs",
    "worstBlockMs",
    "blockedMs",
    "loopDelayMaxMs",
    "warmFirstSeqMs",
    "warmRead60kMs",
    "warmOntologyMs",
  ]) {
    const values = results.map((r) => r[field] as number);
    summary[field] = { median: median(values), worst: Math.max(...values) };
  }
  summary.digests = [...new Set(results.map((r) => r.digest))];
  console.log(JSON.stringify({ summary }));
}

if (mode === "build") build();
else await measure();
