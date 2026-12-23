// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Benchmark for the Watch materializer's item ledger when a messaging source
 * re-cuts its documents: many day documents whose messages the ledger knows
 * are deleted, and a few long conversation documents holding the same
 * messages are stored in their place.
 *
 *   npx tsx scripts/bench-watch-item-ledger.mts <dir> [runs=5] [days=600] [perDay=20] [filler=3000]
 *
 * Each run builds, under `<dir>/run-N/`, an encrypted gateway store with the
 * full schema and an encrypted watch journal: one chat source holding `filler`
 * documents without items and `days` day documents of `perDay` messages each,
 * every message already in the item ledger. It then measures two drains-until-
 * idle, each on its own fresh fixture:
 *
 * - `sweep`: the day documents are deleted and three conversation documents
 *   holding all their messages are stored but not yet queued, as when the
 *   conversations wait for their people to settle. The deletion sweep finds
 *   each message in its new document.
 * - `read`: the three conversations are stored and queued while the day
 *   documents still stand. Reading each conversation looks its messages up in
 *   the ledger.
 *
 * A drain runs synchronously on the main thread, so its wall time is the time
 * the event loop is blocked. Each scenario reports the total and the longest
 * drain, and a digest of the journal and ledger it leaves, so two builds can be
 * compared for identical output.
 *
 * Never point it at a live config directory; it writes the stores it measures.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { createFreshTestDatabase } from "../packages/gateway/src/testing/fresh-database.js";
import { chatDay, type ChatDayMessage } from "../packages/gateway/src/testing/chat-day.js";
import {
  deleteDocumentsByIds,
  upsertDocuments,
} from "../packages/gateway/src/data/repositories/DocumentRepository.js";
import { Materializer } from "../packages/gateway/src/watch/materializer.js";
import { capture, MaterializerQueue } from "../packages/gateway/src/watch/queue.js";
import { WatchJournalStore, type LedgerItem } from "../packages/gateway/src/watch/store.js";
import type { Db } from "../packages/gateway/src/data/types.js";
import type { DocumentProjection } from "../packages/gateway/src/events.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";

const [dir, runsArg, daysArg, perDayArg, fillerArg] = process.argv.slice(2);
if (!dir) {
  console.error("usage: bench-watch-item-ledger.mts <dir> [runs] [days] [perDay] [filler]");
  process.exit(2);
}
const RUNS = Number(runsArg ?? 5);
const DAYS = Number(daysArg ?? 600);
const PER_DAY = Number(perDayArg ?? 20);
const FILLER = Number(fillerArg ?? 3000);
const CONVERSATIONS = 3;

const SOURCE = "synth-chat:team";
const PROFILE = {
  documentTypes: ["chat-day"],
  personRoles: [],
  metadataFields: [],
  items: { noun: "message" },
} as unknown as DocumentEventProfile;
const START = Date.UTC(2025, 0, 1, 8);
const NOW = START + (DAYS + 30) * 86_400_000;
const NAMES = ["Maya Reeves", "Jamie Lopez", "David Lin", "Sarah Mendez"];

function messagesOfDay(day: number): ChatDayMessage[] {
  return Array.from({ length: PER_DAY }, (_, i) => ({
    id: `msg-${String(day * PER_DAY + i).padStart(8, "0")}`,
    at: new Date(START + day * 86_400_000 + i * 60_000).toISOString(),
    name: NAMES[(day + i) % NAMES.length]!,
    words: `Invented message ${i} of day ${day} about the quarterly plan.`,
  }));
}

function settle(db: Db, externalId: string): void {
  const at = new Date(NOW - 3_600_000).toISOString();
  db.prepare(
    "UPDATE documents SET updated_at = ?, people_resolved_at = ?, ingested_at = ? WHERE external_id = ?",
  ).run(at, at, at, externalId);
}

/** Document ids by external id, for a digest that does not depend on random ids. */
const externalIds = new Map<string, string>();

function projection(db: Db, externalId: string): DocumentProjection {
  const row = db
    .prepare<[string], { id: string; content_hash: string }>(
      "SELECT id, content_hash FROM documents WHERE external_id = ?",
    )
    .get(externalId)!;
  externalIds.set(row.id, externalId);
  return {
    id: row.id,
    providerId: "synth-chat",
    sourceId: SOURCE,
    externalId,
    documentType: "chat-day",
    title: externalId,
    contentHash: row.content_hash,
    metadata: { documentType: "chat-day" },
    sourceCreatedAt: new Date(START).toISOString(),
    sourceUpdatedAt: new Date(START).toISOString(),
    people: [],
  } as unknown as DocumentProjection;
}

interface Fixture {
  db: Db;
  store: WatchJournalStore;
  queue: MaterializerQueue;
  dayIds: string[];
  materializer: Materializer;
}

function build(runDir: string): Fixture {
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const db = createFreshTestDatabase(join(runDir, "omnesis.db"), {
    encryptionKey: randomBytes(32),
  }) as unknown as Db;
  const store = WatchJournalStore.open(join(runDir, "watch.db"), randomBytes(32));

  const filler = Array.from({ length: FILLER }, (_, n) => ({
    providerId: "synth-chat",
    sourceId: SOURCE,
    externalId: `note/${n}`,
    title: `Note ${n}`,
    content: `An invented note without messages, number ${n}.`,
    contentHash: `hash:note:${n}`,
    metadata: {},
    sourceCreatedAt: new Date(START).toISOString(),
    sourceUpdatedAt: new Date(START).toISOString(),
  }));
  for (let i = 0; i < filler.length; i += 500) {
    upsertDocuments(db, filler.slice(i, i + 500) as never);
  }

  const days = Array.from({ length: DAYS }, (_, day) =>
    chatDay({
      sourceId: SOURCE,
      externalId: `team/day-${day}`,
      messages: messagesOfDay(day),
      metadata: { documentType: "chat-day" },
    }),
  );
  for (let i = 0; i < days.length; i += 100) upsertDocuments(db, days.slice(i, i + 100));
  for (let day = 0; day < DAYS; day++) settle(db, `team/day-${day}`);

  const dayIds: string[] = [];
  const ledgerItems: LedgerItem[] = [];
  const ledgerDocuments = new Map<string, string>();
  for (let day = 0; day < DAYS; day++) {
    const id = projection(db, `team/day-${day}`).id;
    dayIds.push(id);
    const head = db
      .prepare<[string], { items_hash: string }>(
        "SELECT items_hash FROM document_item_layouts WHERE document_id = ?",
      )
      .get(id)!;
    ledgerDocuments.set(id, head.items_hash);
    for (const row of db
      .prepare<[string], { item_id: string; fingerprint: string; at_ms: number }>(
        "SELECT item_id, fingerprint, at_ms FROM document_items WHERE document_id = ?",
      )
      .all(id)) {
      ledgerItems.push({
        sourceId: SOURCE,
        streamId: "",
        itemId: row.item_id,
        docId: id,
        fingerprint: row.fingerprint,
        atMs: row.at_ms,
      });
    }
  }
  store.commit({
    events: [],
    ledgerItems,
    ledgerDocuments,
    ledgerStreams: [{ sourceId: SOURCE, streamId: "", liveSinceMs: START - 86_400_000 }],
  });
  const queue = new MaterializerQueue();
  const materializer = new Materializer({
    db,
    indexDb: null,
    store,
    queue,
    tableSchema: () => Promise.resolve(null),
    documentProfile: (type) => (type === "synth-chat" ? PROFILE : null),
    now: () => NOW,
    settlementMs: 60_000,
  });
  return { db, store, queue, dayIds, materializer };
}

/** Run the materializer's first-boot bookkeeping, so what follows is a change. */
async function boot(fixture: Fixture): Promise<void> {
  await fixture.materializer.drain();
}

function storeConversations(db: Db): string[] {
  const perConversation = Math.ceil(DAYS / CONVERSATIONS);
  const externalIds: string[] = [];
  for (let c = 0; c < CONVERSATIONS; c++) {
    const messages: ChatDayMessage[] = [];
    for (let day = c * perConversation; day < Math.min(DAYS, (c + 1) * perConversation); day++) {
      messages.push(...messagesOfDay(day));
    }
    const externalId = `team/conversation-${c}`;
    upsertDocuments(db, [
      chatDay({ sourceId: SOURCE, externalId, messages, metadata: { documentType: "chat-day" } }),
    ]);
    settle(db, externalId);
    externalIds.push(externalId);
  }
  return externalIds;
}

async function drainAll(
  fixture: Fixture,
): Promise<{ total: number; worst: number; drains: number }> {
  const { materializer } = fixture;
  let total = 0;
  let worst = 0;
  let drains = 0;
  for (;;) {
    const start = performance.now();
    const result = await materializer.drain();
    const spent = performance.now() - start;
    total += spent;
    worst = Math.max(worst, spent);
    drains += 1;
    if (result.idle || drains > 1_000) break;
  }
  return { total, worst, drains };
}

function digest(fixture: Fixture): string {
  const hash = createHash("sha256");
  const ids = new Map(externalIds);
  for (const row of fixture.db
    .prepare<[], { id: string; external_id: string }>("SELECT id, external_id FROM documents")
    .all()) {
    ids.set(row.id, row.external_id);
  }
  const named = (text: string): string =>
    text.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      (id) => ids.get(id) ?? "?",
    );
  // Sorted, because the deletion sweep meets the deleted documents in the
  // order of their random ids, which differs between runs.
  const lines = fixture.store.read(0, 10_000_000).map((event) => {
    const { observedAt: _o, seq: _s, ...rest } = event as unknown as Record<string, unknown>;
    return named(JSON.stringify(rest));
  });
  for (const line of lines.sort()) hash.update(line);
  const ledger = (fixture.store as unknown as { db: Db }).db
    .prepare<[], { item_id: string; doc_id: string; fingerprint: string; at_ms: number }>(
      "SELECT item_id, doc_id, fingerprint, at_ms FROM item_ledger ORDER BY item_id",
    )
    .all();
  for (const row of ledger) {
    hash.update(`${row.item_id}|${ids.get(row.doc_id) ?? "gone"}|${row.fingerprint}|${row.at_ms}`);
  }
  return `${hash.digest("hex").slice(0, 16)} (${ledger.length} ledger rows)`;
}

function close(fixture: Fixture): void {
  fixture.store.close();
  fixture.db.close();
}

const results: Record<string, { total: number; worst: number; drains: number }[]> = {
  sweep: [],
  read: [],
};
for (let run = 0; run < RUNS; run++) {
  {
    const fixture = build(join(dir, `run-${run}-sweep`));
    await boot(fixture);
    deleteDocumentsByIds(fixture.db, fixture.dayIds);
    storeConversations(fixture.db);
    const measured = await drainAll(fixture);
    results.sweep!.push(measured);
    console.log(
      `run ${run} sweep: total ${measured.total.toFixed(0)} ms, worst drain ${measured.worst.toFixed(0)} ms, ${measured.drains} drains, digest ${digest(fixture)}`,
    );
    close(fixture);
  }
  {
    const fixture = build(join(dir, `run-${run}-read`));
    await boot(fixture);
    for (const externalId of storeConversations(fixture.db)) {
      fixture.queue.pushDocument(
        capture(
          {
            before: null,
            after: projection(fixture.db, externalId),
            afterContent: "",
            changedFields: [],
            contentChanged: true,
          } as never,
          NOW,
        ),
      );
    }
    const measured = await drainAll(fixture);
    results.read!.push(measured);
    console.log(
      `run ${run} read:  total ${measured.total.toFixed(0)} ms, worst drain ${measured.worst.toFixed(0)} ms, ${measured.drains} drains, digest ${digest(fixture)}`,
    );
    close(fixture);
  }
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
for (const [scenario, runs] of Object.entries(results)) {
  console.log(
    `${scenario}: total median ${median(runs.map((r) => r.total)).toFixed(0)} ms, worst ${Math.max(...runs.map((r) => r.total)).toFixed(0)} ms; ` +
      `longest drain median ${median(runs.map((r) => r.worst)).toFixed(0)} ms, worst ${Math.max(...runs.map((r) => r.worst)).toFixed(0)} ms`,
  );
}
rmSync(dir, { recursive: true, force: true });
