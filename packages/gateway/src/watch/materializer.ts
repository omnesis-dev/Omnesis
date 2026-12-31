// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The materializer — the gateway half of the journal contract.
 *
 * A watch does not subscribe to the event bus. The bus is in-memory and
 * at-most-once, people are resolved after a document is written, and embeddings
 * land later still, so an event taken straight off it is unordered, unpeopled
 * and blind to the semantic clock. This turns that raw signal into the durable,
 * ordered, enriched feed the runtime actually reads.
 *
 * Everything expensive happens here rather than in the handlers, because the
 * bus runs handlers synchronously on the main thread while this drain is a
 * scheduler task whose batch is capped. Four things it does that the bus
 * cannot:
 *
 * - **Defers a document until its people settle.** Person resolution runs after
 *   the upsert, so a bus-time event carries no person ids at all and every
 *   person-keyed predicate would be undefined. The document waits, bounded; on
 *   timeout it ships with what mentions it has and says `degraded`.
 * - **Deduplicates analytics rows** against their last-seen stable-column hash,
 *   because the ingest signal re-fires for every row on every page.
 * - **Sweeps the semantic clock** — `indexed_documents(event_indexed_at, id)` —
 *   which is the only clock a semantic match can ride.
 * - **Recovers what the bus lost while the gateway was down**, by sweeping
 *   documents past a persisted checkpoint at startup.
 *
 * And one thing it derives: for a document that declares items, the
 * `doc.item` events saying which of them were added, edited or removed since
 * the journal last read it (`item-journal.ts`). They are written after the
 * document's own event, in the same commit as the ledger rows that account
 * for them. A write that changes a document's item declaration and nothing
 * else is read for its items too, and journals no event about the document.
 *
 * ## The checkpoint discipline
 *
 * The checkpoint is the claim "every document at or before this point is in the
 * journal", and every rule about how it moves exists to keep that claim true,
 * because the startup sweep is going to trust it. Three rules, and each costs a
 * little duplication in exchange for never stepping over an event:
 *
 * - **It does not move while the startup sweep is still catching up.** The
 *   sweep walks a historical gap while live documents keep arriving, and a live
 *   document is newer than the whole gap by construction; letting one push the
 *   checkpoint to now would declare the unwalked remainder already done.
 * - **It does not move while any document is held back.** A deferred document —
 *   waiting for its people, or left over by the batch cap — is one the journal
 *   does not hold yet, so a checkpoint past it would tell the sweep to skip
 *   exactly what a crash would lose. On an install whose queue runs deeper than
 *   the batch cap, that means the checkpoint waits for the backlog to clear.
 * - **It does not move into a timestamp it might still be receiving.** One
 *   `upsertDocuments` call stamps a whole page with a single `updated_at`, and
 *   the bus delivers that page in sub-batches with yields between them, so a
 *   drain can see half a tie group. Document ids are random, so "the last one I
 *   processed" is not "the last one there is". The checkpoint therefore stops
 *   *before* the newest timestamp it journaled — a restart re-emits that one
 *   group rather than skipping the half it never saw.
 *
 * Duplicates are the safe direction: a re-emitted `updated` event carries
 * `contentChanged: false`, which the runtime's re-nomination rule already
 * treats as nothing new.
 *
 * What the sweep does **not** rescue is a document event the bus delivered and
 * the queue then dropped for want of capacity. Analytics rows do not share
 * that failure mode: they are pages in DuckDB's transactional outbox until the
 * Watch cursor commits them. Once the document sweep has finished, its
 * checkpoint follows the live path, and a dropped document older than one the
 * live path journaled sits behind it. Overflow is therefore a real document
 * loss, and the queue says so and counts it rather than claiming otherwise.
 */

import { createLogger, type Logger } from "@omnesis/core";
import { sourceTypeOf } from "@omnesis/types";
import { toJournalInstant } from "@omnesis/watch";
import { bindingTokens, type BindingToken } from "@omnesis/watch/journal";
import { ANALYTICS_STREAM_COLUMN } from "@omnesis/source-sdk";
import { extractPeopleFromMetadata } from "../data/document-projection.js";
import { newestDocumentDeletionSeq, readDocumentDeletions } from "../data/document-deletions.js";
import { decodeCheckpoint, encodeCheckpoint, isAfter, type Checkpoint } from "./checkpoint.js";
import { declaredMetadata, parseMetadata } from "./declared-metadata.js";
import { canonicalizeDeclaredTemporals } from "./canonical-row.js";
import { ItemJournalBatch, type ItemJournalDocument } from "./item-journal.js";
import { hashKey, primaryKeyOf, stableEventHash, stableRowHash, type RowKey } from "./row-hash.js";
import { seenKey } from "./store.js";
import {
  itemContextOf,
  mergeItemContexts,
  type MaterializerQueue,
  type QueuedDocument,
  type QueuedItemContext,
  type QueuedRow,
} from "./queue.js";
import type { AnalyticsTableSchema, DocumentEventProfile } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";
import type { Db } from "../data/types.js";
import type { NewJournalEvent, WatchJournalStore } from "./store.js";
import type { WatchOutboxBatch, WatchOutboxCursor } from "../analytics/watch-outbox-store.js";

const log: Logger = createLogger("gateway").child("watch-v2:materializer");

/** How long a document waits for its people before it ships degraded. */
const DEFAULT_SETTLEMENT_MS = 60_000;
/** Rows read per sweep page, for both the recovery and indexed sweeps. */
const SWEEP_PAGE = 200;
/** Where the indexed sweep and the recovery sweep last reached. */
const INDEXED_CURSOR = "doc.indexed.cursor";
/** The last `document_deletions.seq` journaled. */
const DELETED_CURSOR = "doc.deleted.cursor";
const DOCUMENT_CHECKPOINT = "documents.checkpoint";
const ANALYTICS_OUTBOX_CURSOR = "analytics.outbox.cursor";
/**
 * Item work per drain across every document read, in items examined (an item
 * announced counts as several; see `ItemJournalBatch.spent`). A document's
 * items are compared on the main thread, so this is a stall budget: a few
 * thousand id-and-fingerprint pairs compare in a few milliseconds, and a few
 * hundred announcements take about as long. A document that would take the
 * drain past it waits for the next one, except the first, so one very long
 * day cannot stop the journal.
 */
const DEFAULT_ITEMS_PER_DRAIN = 5_000;
/**
 * Rows of other device streams the newest-first search for a stream's last
 * store walks past before it asks the stream's own index instead. A source
 * with one stream finds its answer in the first row.
 */
const DEFAULT_PRIOR_STORE_SCAN = 1_000;

/**
 * The newest documents of a source stored at or before an instant, newest
 * first. Served by `idx_documents_source_id_updated_at`; exported so a test
 * can hold the query plan.
 */
export const PRIOR_STORES_SQL = `SELECT id, stream_id, updated_at FROM documents
  WHERE source_id = ? AND updated_at <= ?
  ORDER BY updated_at DESC LIMIT ?`;

/**
 * A row's key as the analytics store holds it.
 *
 * A partitioned source's table is keyed by the declared primary key PLUS the
 * device stream that wrote the row, so two phones' identically-keyed rows are
 * two rows. Dedupe on the declared key alone and they are one journal identity:
 * the second phone's row is dropped as a redelivery when the two agree, and
 * when they disagree the stored hash flips between them on every page, so the
 * journal reports an endless run of updates to a row nobody changed.
 *
 * The column is absent — not empty — on a source with one stream, which is
 * exactly how the store leaves it, so a non-partitioned row's key is unchanged.
 */
function withStreamKey(pk: RowKey, row: Readonly<Record<string, unknown>>): RowKey {
  const stream = row[ANALYTICS_STREAM_COLUMN];
  if (typeof stream !== "string" || stream === "") return pk;
  return { ...pk, [ANALYTICS_STREAM_COLUMN]: stream };
}

/**
 * The parts of an analytics table's declaration the journal reads.
 *
 * Narrower than `AnalyticsTableSchema` on purpose: the catalog's stored schema
 * carries no `description` or `record` block, so asking for the full type here
 * would force a cast that fabricates fields — and a later reader of one of
 * those fields would be a runtime error the compiler had blessed.
 */
export type JournalTableSchema = Pick<
  AnalyticsTableSchema,
  "columns" | "primaryKey" | "semanticTimeColumn"
>;

export interface MaterializerDeps {
  /** Read handle on the documents/people store. */
  readonly db: Db;
  /**
   * Read handle on `index.db`, or null when the gateway runs without one.
   * Absent means no semantic clock: `doc.indexed` is simply not produced, and
   * a semantic watch is never nominated, which is honest rather than silent —
   * the alternative would be a watch that validates and can never fire.
   */
  readonly indexDb: Db | null;
  readonly store: WatchJournalStore;
  readonly queue: MaterializerQueue;
  /** Durable analytics pages; absent for standalone/unit hosts. */
  readonly analyticsOutbox?: {
    readWatchOutbox(cursor: WatchOutboxCursor, limit: number): Promise<WatchOutboxBatch>;
  };
  /** The analytics schema for a table, for the stable-column hash. */
  readonly tableSchema: (table: string) => Promise<JournalTableSchema | null>;
  /** What a source declared its documents can be asked about. */
  readonly documentProfile: (sourceType: string) => DocumentEventProfile | null;
  readonly now?: () => number;
  /** In replay, keep physical sweep cursors but stamp arrivals on virtual time. */
  readonly replayNow?: () => number;
  readonly settlementMs?: number;
  /**
   * Journal events written per drain, and queue entries examined per drain.
   *
   * Bounds one tick's time on the main thread in both directions: an entry
   * that produces no event still costs a read, so a queue full of unsettled
   * documents would otherwise be re-examined in full on every tick.
   */
  readonly batchSize?: number;
  /** Items examined per drain; see {@link DEFAULT_ITEMS_PER_DRAIN}. */
  readonly itemsPerDrain?: number;
  /** Sibling-stream rows a last-store search walks; see {@link DEFAULT_PRIOR_STORE_SCAN}. */
  readonly priorStoreScan?: number;
}

/** What one drain did, for the resource accounting shadow mode reports. */
export interface DrainResult {
  documents: number;
  /** `doc.item` events journaled for the documents read. */
  items: number;
  rows: number;
  indexed: number;
  /** Documents a sync deleted, journaled from the deleting transaction's record. */
  deleted: number;
  recovered: number;
  /** Documents held back: deferred for people, or beyond the batch cap. */
  deferred: number;
  /** Analytics rows the batch cap did not reach. */
  pending: number;
  degraded: number;
  droppedRedeliveries: number;
  /** Every index publication there was has been journaled. */
  indexSwept: boolean;
  /** True when nothing was pending and nothing swept — the idle signal. */
  idle: boolean;
}

/** The document facts a `doc.event` and each of its `doc.item` events carry. */
interface DocumentFacts {
  docId: string;
  bindings?: BindingToken[];
  sourceId: string;
  providerId: string;
  documentType: string | null;
  title: string;
  contentHash?: string;
  metadata: Record<string, unknown>;
  people: { personId: string | null; role: string; isSelf: boolean }[];
  degraded?: boolean;
}

interface DocumentRow {
  id: string;
  ingested_at: string;
  source_id: string;
  stream_id: string;
  provider_id: string;
  title: string;
  content_hash: string;
  metadata: string;
  source_created_at: string;
  updated_at: string;
  people_resolved_at: string | null;
}

export class Materializer {
  private readonly now: () => number;
  private readonly settlementMs: number;
  private readonly batchSize: number;
  private readonly itemsPerDrain: number;
  private readonly priorStoreScan: number;
  /** Set while the startup sweep still has pages to walk. */
  private recovering = true;
  /** Prepared on first use: a drain asks it once per journalled document. */
  private peopleStatement: Database.Statement<
    [string],
    { person_id: string; role: string; is_self: number }
  > | null = null;

  constructor(private readonly deps: MaterializerDeps) {
    this.now = deps.replayNow ?? deps.now ?? Date.now;
    this.settlementMs = deps.settlementMs ?? DEFAULT_SETTLEMENT_MS;
    this.batchSize = deps.batchSize ?? 500;
    this.itemsPerDrain = deps.itemsPerDrain ?? DEFAULT_ITEMS_PER_DRAIN;
    this.priorStoreScan = deps.priorStoreScan ?? DEFAULT_PRIOR_STORE_SCAN;
  }

  /** Whether documents written before this process may still be missing from the journal. */
  get catchingUp(): boolean {
    return this.recovering;
  }

  /** Next durable analytics page/row this materializer owes the journal. */
  outboxCursor(): WatchOutboxCursor {
    return decodeOutboxCursor(this.deps.store.getState(ANALYTICS_OUTBOX_CURSOR));
  }

  /** Read and decode DuckDB input before taking the single Watch write turn. */
  loadAnalyticsBatch(): Promise<WatchOutboxBatch | null> {
    if (!this.deps.analyticsOutbox) return Promise.resolve(null);
    return this.deps.analyticsOutbox.readWatchOutbox(this.outboxCursor(), this.batchSize);
  }

  /**
   * One pass: recover what was lost, drain what is queued, sweep the semantic
   * clock, and commit all of it with its cursors in a single transaction.
   *
   * A batch that fails anywhere before the commit goes back to the queue whole.
   * The alternative is that one transient analytics-catalog error or one busy
   * database silently discards everything the drain had taken, which for
   * documents the recovery sweep would eventually undo and for rows nothing
   * would.
   */
  async drain(preloadedAnalytics?: WatchOutboxBatch | null): Promise<DrainResult> {
    const result: DrainResult = {
      documents: 0,
      items: 0,
      rows: 0,
      indexed: 0,
      deleted: 0,
      recovered: 0,
      deferred: 0,
      pending: 0,
      degraded: 0,
      droppedRedeliveries: 0,
      indexSwept: true,
      idle: false,
    };

    const events: NewJournalEvent[] = [];
    const state: Record<string, string> = {};
    const seenRows: { table: string; pkHash: string; rowHash: string }[] = [];
    const seenDocuments: { docId: string; eventHash: string }[] = [];
    const items = new ItemJournalBatch(this.deps.db, this.deps.store, this.now);

    // Whether this pass finished the sweep is only knowable once it is written.
    // Recording it before the commit would let one failed drain leave the
    // materializer believing a gap it never journaled had been closed, and the
    // next drain would move the checkpoint straight past it.
    const sweptToTheEnd = this.recovering ? this.recover(events, state, result, items) : true;

    const pending = this.deps.queue.take();
    let heldBack: QueuedDocument[];
    let unread: QueuedRow[];
    try {
      heldBack = this.materializeDocuments(
        pending.documents,
        events,
        state,
        result,
        seenDocuments,
        items,
      );
      result.deferred = heldBack.length;

      let remaining = this.batchSize;
      if (this.deps.analyticsOutbox) {
        const cursor = decodeOutboxCursor(this.deps.store.getState(ANALYTICS_OUTBOX_CURSOR));
        const batch =
          preloadedAnalytics ??
          (await this.deps.analyticsOutbox.readWatchOutbox(cursor, remaining));
        const outboxRows: QueuedRow[] = batch.rows.map((entry) => ({
          at: this.deps.replayNow?.() ?? entry.at,
          table: entry.table,
          sourceId: entry.sourceId,
          row: entry.row,
          schema: entry.schema,
          backfill: entry.backfill,
        }));
        await this.materializeRows(outboxRows, events, seenRows, result, outboxRows.length);
        if (batch.next.pageSeq !== cursor.pageSeq || batch.next.rowOffset !== cursor.rowOffset) {
          state[ANALYTICS_OUTBOX_CURSOR] = JSON.stringify(batch.next);
        }
        remaining -= outboxRows.length;
        if (batch.pending) result.pending += 1;
      }
      unread = await this.materializeRows(pending.rows, events, seenRows, result, remaining);
      result.pending += unread.length;
      this.sweepIndexed(events, state, result);
      this.sweepDeleted(events, state, result, items);

      if (
        events.length > 0 ||
        Object.keys(state).length > 0 ||
        seenRows.length > 0 ||
        seenDocuments.length > 0 ||
        items.dirty
      ) {
        this.deps.store.commit({ events, state, seenRows, seenDocuments, ...items.writes() });
      }
    } catch (err) {
      // Nothing was committed, so nothing was consumed. Put the whole snapshot
      // back rather than reporting a drain that lost its input.
      this.deps.queue.returnDocuments(pending.documents);
      this.deps.queue.returnRows(pending.rows);
      throw err;
    }
    this.recovering = !sweptToTheEnd;
    this.deps.queue.returnDocuments(heldBack);
    this.deps.queue.returnRows(unread);

    result.idle =
      result.documents === 0 &&
      result.items === 0 &&
      result.rows === 0 &&
      result.indexed === 0 &&
      result.deleted === 0 &&
      result.pending === 0 &&
      result.recovered === 0 &&
      result.deferred === 0;
    return result;
  }

  /**
   * Documents the journal is missing — because the gateway was down, because
   * the bus fired before this subscribed, or because the queue overflowed.
   *
   * The checkpoint is `(updated_at, id)` rather than `updated_at` alone: a
   * batch write stamps the same millisecond on many rows, and a cursor that
   * moved strictly past a timestamp would step over every row tied at the
   * boundary. Recovered events say `updated` and carry no `changedFields`,
   * because the before-image is gone — what changed is genuinely unknown, and
   * a guess would be worse than an empty list.
   *
   * One page per call, returning whether it is caught up, so a gateway down for
   * a week does not materialize the whole outage in one tick.
   */
  private recover(
    events: NewJournalEvent[],
    state: Record<string, string>,
    result: DrainResult,
    items: ItemJournalBatch,
  ): boolean {
    const checkpoint = decodeCheckpoint(this.deps.store.getState(DOCUMENT_CHECKPOINT));
    // A journal that has never run starts from now rather than from the whole
    // corpus: replaying every document ever indexed as an `updated` event is
    // not recovery, it is a synthetic storm on first boot.
    if (checkpoint === null) {
      const newest = this.deps.db
        .prepare<[], { updated_at: string; id: string }>(
          "SELECT updated_at, id FROM documents ORDER BY updated_at DESC, id DESC LIMIT 1",
        )
        .get();
      state[DOCUMENT_CHECKPOINT] = encodeCheckpoint({
        at: newest?.updated_at ?? "",
        id: newest?.id ?? "",
      });
      return true;
    }

    // A row-value comparison: SQLite seeks to the checkpoint's timestamp in
    // `idx_documents_updated_at_id` and walks only the rows tied with it. The
    // equivalent `a > ? OR (a = ? AND b > ?)` walks that index from its start
    // on every page.
    const rows = this.deps.db
      .prepare<[string, string, number], DocumentRow>(
        `SELECT id, source_id, stream_id, provider_id, title, content_hash, metadata,
                source_created_at, ingested_at, updated_at, people_resolved_at
           FROM documents
          WHERE (updated_at, id) > (?, ?)
          ORDER BY updated_at ASC, id ASC
          LIMIT ?`,
      )
      .all(checkpoint.at, checkpoint.id, SWEEP_PAGE);
    if (rows.length === 0) return true;

    // What the journal already accounts for ends at the checkpoint: a document
    // first stored after it arrived while nothing was listening, and any other
    // was held, as it stood at the checkpoint or earlier, before the change
    // being recovered.
    const checkpointMs = Date.parse(checkpoint.at);
    let cursor = checkpoint;
    let recovered = 0;
    for (const row of rows) {
      // The page stops where the item budget runs out; the cursor stops with
      // it, so the rest is the next drain's page.
      if (this.overItemBudget(items, row.id)) break;
      const settled = row.people_resolved_at !== null;
      const event = this.docEvent(
        row,
        "updated",
        [],
        false,
        settled ? this.peopleOf(row.id) : [],
        settled ? undefined : true,
      );
      events.push(event);
      const read = items.readDocument(itemDocument(event.payload, row.stream_id), {
        created: Number.isNaN(checkpointMs) || Date.parse(row.ingested_at) > checkpointMs,
        replaying: false,
        capturedAtMs: this.now(),
        declaresItems: this.declaresItems(row.source_id),
        bodyHeldAtMs: Number.isNaN(checkpointMs) ? null : checkpointMs,
        // Every store of the stream at or before the checkpoint came before
        // the gap being recovered. A stream with none first reached the
        // gateway inside the gap, and the sweep walks the gap oldest first.
        liveSince: () =>
          this.priorStoreMs(row, checkpoint.at, NO_DOCUMENTS) ??
          finiteOr(Date.parse(row.updated_at), this.now()),
      });
      events.push(...read.events);
      result.items += read.events.length;
      if (!settled) result.degraded += 1;
      result.recovered += 1;
      recovered += 1;
      cursor = { at: row.updated_at, id: row.id };
    }
    state[DOCUMENT_CHECKPOINT] = encodeCheckpoint(cursor);
    log.info(`recovered ${recovered} document(s) the journal was missing`);
    return recovered === rows.length && rows.length < SWEEP_PAGE;
  }

  /**
   * Turn queued upserts into journal events, holding back the ones whose people
   * have not settled and whose deadline has not run out.
   *
   * Returns what the caller should put back: everything deferred, plus whatever
   * the batch cap left unexamined.
   */
  private materializeDocuments(
    queued: readonly QueuedDocument[],
    events: NewJournalEvent[],
    state: Record<string, string>,
    result: DrainResult,
    seenDocuments: { docId: string; eventHash: string }[],
    items: ItemJournalBatch,
  ): QueuedDocument[] {
    const heldBack: QueuedDocument[] = [];
    // What the last journalled event about each queued document looked like.
    // Read once for the batch rather than per entry, like the analytics path.
    const examinedQueue = queued.slice(0, this.batchSize);
    const lastSeen = this.deps.store.seenDocuments([
      ...new Set(examinedQueue.map((q) => q.document.id)),
    ]);
    const deadline = this.now() - this.settlementMs;
    const documentState = this.deps.db.prepare<
      [string],
      Pick<DocumentRow, "people_resolved_at" | "updated_at" | "stream_id">
    >("SELECT people_resolved_at, updated_at, stream_id FROM documents WHERE id = ?");
    const bodyHeldAt = bodiesHeldAt(queued);
    const firstWrites = new Map<string, QueuedSourceWrites>();
    // Items are read once per document, at its newest queued write: the items
    // stored now are that write's, and only its projection describes them.
    // An older write journals its own event and hands what it knows about
    // the items to that one.
    const newestEntry = new Map<string, number>();
    queued.forEach((entry, index) => newestEntry.set(entry.document.id, index));
    const priorWrites = new Map<string, QueuedItemContext>();
    const carrying = (entry: QueuedDocument): QueuedDocument => {
      const prior = priorWrites.get(entry.document.id);
      if (!prior) return entry;
      return {
        ...entry,
        priorWrites: entry.priorWrites ? mergeItemContexts(prior, entry.priorWrites) : prior,
      };
    };
    const hold = (entry: QueuedDocument, index: number): void => {
      heldBack.push(newestEntry.get(entry.document.id) === index ? carrying(entry) : entry);
    };
    let newestJournaled: Checkpoint | null = null;
    let examined = 0;

    for (const [index, entry] of queued.entries()) {
      // Bounded on entries rather than on events: a deferred entry produces no
      // event but still costs a read, so a queue full of unsettled documents
      // would be walked in full on every tick.
      if (examined >= this.batchSize) {
        hold(entry, index);
        continue;
      }
      examined += 1;

      const projection = entry.document;
      const row = documentState.get(projection.id);
      // Gone between the commit and the drain: deleted, or a source removed.
      // Nothing to say about a document that no longer exists.
      if (!row) continue;

      const settled = row.people_resolved_at !== null;
      if (!settled && entry.at > deadline) {
        hold(entry, index);
        continue;
      }

      const readsItems = newestEntry.get(projection.id) === index;
      // A document whose items would take this drain past its item budget
      // waits, whole: its own event and its items are journaled together.
      if (readsItems && this.overItemBudget(items, projection.id)) {
        hold(entry, index);
        continue;
      }

      const people = settled
        ? withUnlinkedRoles(this.peopleOf(projection.id), projection.people)
        : projection.people.map((mention) => ({
            personId: null,
            role: mention.role,
            isSelf: false,
          }));
      if (!settled) result.degraded += 1;

      const event = this.docEvent(
        {
          id: projection.id,
          source_id: projection.sourceId,
          provider_id: projection.providerId,
          title: projection.title,
          content_hash: projection.contentHash,
          metadata: JSON.stringify(projection.metadata),
          source_created_at: projection.sourceCreatedAt,
        },
        entry.op,
        entry.changedFields,
        entry.contentChanged,
        people,
        settled ? undefined : true,
      );
      let itemEvents: NewJournalEvent[] = [];
      if (readsItems) {
        const context = itemContextOf(carrying(entry));
        // Read whether or not the document's own event turns out to be a
        // repeat: an item declaration can change under an event that says
        // nothing new about the document.
        itemEvents = items.readDocument(this.itemFacts(event.payload, row, items), {
          created: context.created,
          // An edit is history only when every write that could have made it
          // was replaying. When a replayed write and a live one both changed
          // the words, which made the edit cannot be told, and an edit of
          // unknown age is not news.
          replaying: context.replayedItems || (!context.liveItems && entry.replaying),
          capturedAtMs: entry.at,
          declaresItems: this.declaresItems(projection.sourceId),
          bodyHeldAtMs: context.bodyHeldAtMs ?? null,
          liveSince: () => {
            let writes = firstWrites.get(projection.sourceId);
            if (!writes) {
              writes = queuedWritesOf(queued, projection.sourceId);
              firstWrites.set(projection.sourceId, writes);
            }
            let lastStored = this.priorStoreMs(
              {
                provider_id: projection.providerId,
                source_id: projection.sourceId,
                stream_id: row.stream_id,
              },
              new Date(writes.firstAt).toISOString(),
              writes.stored,
            );
            // A document the queue stored again no longer carries the time it
            // was stored before, which may be the latest the stream has: the
            // day a new message lands in is the day stored last.
            for (const id of writes.stored) {
              const heldAt = bodyHeldAt.get(id);
              if (heldAt === undefined || (lastStored !== null && heldAt <= lastStored)) continue;
              if (documentState.get(id)?.stream_id === row.stream_id) lastStored = heldAt;
            }
            return lastStored ?? writes.firstAt;
          },
        }).events;
        result.items += itemEvents.length;
      } else {
        const own = itemContextOf(entry);
        const prior = priorWrites.get(projection.id);
        priorWrites.set(projection.id, prior ? mergeItemContexts(prior, own) : own);
      }

      // A write that changed the declaration alone: the document has nothing
      // new to say, so it gets no event, no dedup record and no say in the
      // checkpoint, which its unchanged `updated_at` could not move anyway.
      if (entry.itemsOnly) {
        events.push(...itemEvents);
        continue;
      }

      // The document mirror of the analytics dedup, and deliberately no more
      // than that: an event identical to the last one journalled about this
      // document — same op, same changed fields, same people, same semantic
      // time — is a redelivery, and the writer emits several per change often
      // enough to be worth dropping. Only exact repeats go; anything that
      // differs is a change this cannot judge the significance of, and
      // deciding an event is uninteresting is nomination's job, not the
      // journal's.
      const eventHash = stableEventHash(event.payload);
      const checkpointHere = { at: row.updated_at, id: projection.id };
      if (lastSeen.get(projection.id) === eventHash) {
        result.droppedRedeliveries += 1;
        // A dropped duplicate still counts toward the checkpoint: the document
        // is accounted for, it simply had nothing new to say. Leaving it out
        // would make a drain of only duplicates look like a drain that
        // journaled nothing, and hold the checkpoint back on a batch that was
        // in fact fully handled.
        if (newestJournaled === null || isAfter(checkpointHere, newestJournaled)) {
          newestJournaled = checkpointHere;
        }
        events.push(...itemEvents);
        continue;
      }
      lastSeen.set(projection.id, eventHash);
      seenDocuments.push({ docId: projection.id, eventHash });

      events.push(event, ...itemEvents);
      result.documents += 1;
      if (newestJournaled === null || isAfter(checkpointHere, newestJournaled)) {
        newestJournaled = checkpointHere;
      }
    }

    this.advanceCheckpoint(newestJournaled, heldBack, state);
    return heldBack;
  }

  /**
   * Move the checkpoint to a point the recovery sweep can trust.
   *
   * Two things stop it. While the recovery sweep is mid-gap, its own cursor is
   * the only honest position and a live document must not overwrite it. And
   * even in the steady state it stops *before* the newest timestamp journaled,
   * because one write stamps a whole page and this drain may have seen only
   * part of it — the sweep re-emits that group after a crash rather than
   * stepping over the half that never arrived.
   */
  private advanceCheckpoint(
    newestJournaled: Checkpoint | null,
    heldBack: readonly QueuedDocument[],
    state: Record<string, string>,
  ): void {
    if (newestJournaled === null) return;
    if (this.recovering) return;
    // A deferred document is one the journal does not hold yet; a checkpoint
    // past it would tell the sweep to skip exactly what a crash would lose.
    if (heldBack.length > 0) return;

    const safe: Checkpoint = { at: newestJournaled.at, id: "" };
    const current =
      decodeCheckpoint(state[DOCUMENT_CHECKPOINT] ?? null) ??
      decodeCheckpoint(this.deps.store.getState(DOCUMENT_CHECKPOINT));
    if (current === null || isAfter(safe, current)) {
      state[DOCUMENT_CHECKPOINT] = encodeCheckpoint(safe);
    }
  }

  /**
   * Deduplicate the queued rows and journal what is left.
   *
   * A row nobody has seen is `inserted`. A row whose meaningful columns moved
   * is `updated`. A row that came round again unchanged produces nothing at
   * all, which is the whole point: the ingest signal fires per record per page,
   * so the third read of one activity is not a third activity.
   *
   * Returns whatever the batch cap left unread, for the caller to put back.
   */
  private async materializeRows(
    queued: readonly QueuedRow[],
    events: NewJournalEvent[],
    seenRows: { table: string; pkHash: string; rowHash: string }[],
    result: DrainResult,
    limit = this.batchSize,
  ): Promise<QueuedRow[]> {
    if (queued.length === 0) return [];

    // Capped like the document path, and for the same reason: each row costs
    // two hashes and a read, and the queue holds tens of thousands.
    const taking = queued.slice(0, limit);
    const unread = queued.slice(limit);

    const schemas = new Map<string, JournalTableSchema | null>();
    for (const table of new Set(taking.map((q) => q.table))) {
      const captured = taking.find((q) => q.table === table)?.schema;
      schemas.set(table, captured ?? (await this.deps.tableSchema(table)));
    }

    const keyed = taking.map((entry) => {
      const schema = schemas.get(entry.table) ?? null;
      // Before anything reads the row. The key, the dedup hash, the semantic
      // clock and the stored payload must all see the same spelling of a
      // timestamp, and the only way to guarantee that is to settle it once,
      // here, rather than at each of the four places that go on to use it.
      const row = canonicalizeDeclaredTemporals(entry.row, schema ?? undefined);
      const declared = schema ? primaryKeyOf(row, schema) : null;
      const pk = declared === null ? null : withStreamKey(declared, row);
      return { entry, row, schema, pk, pkHash: pk ? hashKey(pk) : null };
    });
    const seen = this.deps.store.seenRows(
      keyed
        .filter((k): k is typeof k & { pkHash: string } => k.pkHash !== null)
        .map((k) => ({ table: k.entry.table, pkHash: k.pkHash })),
    );

    // Counted per table and reported once, rather than one line per row: a
    // table whose catalog entry is missing produces every row of every page,
    // and a bootstrap would write thousands of identical lines.
    const unkeyed = new Map<string, number>();

    for (const { entry, row, schema, pk, pkHash } of keyed) {
      if (!schema || !pk || pkHash === null) {
        // A table with no catalog entry, or a row missing part of its key.
        // Journaling it would mean a row that can never be deduplicated, so
        // every later redelivery of it would read as news.
        unkeyed.set(entry.table, (unkeyed.get(entry.table) ?? 0) + 1);
        continue;
      }
      const rowHash = stableRowHash(row, schema);
      const lookup = seenKey(entry.table, pkHash);
      const previous = seen.get(lookup);
      if (previous === rowHash) {
        result.droppedRedeliveries += 1;
        continue;
      }
      seen.set(lookup, rowHash);
      seenRows.push({ table: entry.table, pkHash, rowHash });

      const declaredTime = semanticTimeOf(row, schema);
      const semanticTime =
        (declaredTime === null ? null : toJournalInstant(declaredTime)) ??
        new Date(entry.at).toISOString();
      events.push({
        kind: "analytics.row",
        occurredAt: semanticTime,
        observedAt: new Date(entry.at).toISOString(),
        payload: {
          op: previous === undefined ? "inserted" : "updated",
          table: entry.table,
          sourceId: entry.sourceId,
          pk,
          row,
          ...(entry.backfill ? { backfill: true } : {}),
        },
      });
      result.rows += 1;
    }

    for (const [table, count] of unkeyed) {
      log.warn(`${count} row(s) on ${table} have no usable primary key — not journaled`);
    }
    return unread;
  }

  /**
   * The semantic clock: a keyset sweep over `indexed_documents`, the pattern
   * the shipped semantic evaluator already proved.
   *
   * A sweep rather than an event because embeddings land after the document
   * does — there is no moment on the ingest path at which "this document is
   * searchable" is true, so nothing can emit it.
   *
   * Like the document checkpoint, a journal that has never run starts at the
   * newest indexed row rather than at the beginning. Replaying an existing
   * corpus's whole index would be hundreds of thousands of events describing
   * nothing that just happened.
   */
  private sweepIndexed(
    events: NewJournalEvent[],
    state: Record<string, string>,
    result: DrainResult,
  ): void {
    const indexDb = this.deps.indexDb;
    if (indexDb === null) return;

    const stored = decodeCheckpoint(this.deps.store.getState(INDEXED_CURSOR));
    if (stored === null) {
      const newest = indexDb
        .prepare<[], { indexed_at: string; document_id: string }>(
          `SELECT event_indexed_at AS indexed_at, document_id FROM indexed_documents
            ORDER BY event_indexed_at DESC, document_id DESC LIMIT 1`,
        )
        .get();
      state[INDEXED_CURSOR] = encodeCheckpoint({
        at: newest?.indexed_at ?? "",
        id: newest?.document_id ?? "",
      });
      return;
    }

    // A row-value comparison: SQLite seeks to the cursor's timestamp in
    // `idx_indexed_documents_event` and walks only the rows tied with it. The
    // equivalent `a > ? OR (a = ? AND b > ?)` walks the index from its start,
    // which on a drain every few seconds is every indexed document each time.
    const rows = indexDb
      .prepare<[string, string, number], { document_id: string; indexed_at: string }>(
        `SELECT document_id, event_indexed_at AS indexed_at
           FROM indexed_documents
          WHERE (event_indexed_at, document_id) > (?, ?)
          ORDER BY event_indexed_at ASC, document_id ASC
          LIMIT ?`,
      )
      .all(stored.at, stored.id, SWEEP_PAGE);
    if (rows.length === 0) return;
    result.indexSwept = rows.length < SWEEP_PAGE;

    let last = stored;
    for (const row of rows) {
      const indexedAt = this.deps.replayNow
        ? new Date(this.now()).toISOString()
        : (toJournalInstant(row.indexed_at) ?? new Date(this.now()).toISOString());
      events.push({
        kind: "doc.indexed",
        occurredAt: indexedAt,
        observedAt: indexedAt,
        payload: { docId: row.document_id, eventIndexedAt: indexedAt },
      });
      result.indexed += 1;
      last = { at: row.indexed_at, id: row.document_id };
    }
    state[INDEXED_CURSOR] = encodeCheckpoint(last);
  }

  /**
   * Journal the documents a sync has deleted since the last pass.
   *
   * Read from the record the deleting transaction wrote, because nothing else
   * knows: the row is gone, so there is no `updated_at` for the recovery sweep
   * to find it by, and a bus event would be lost with the process. Like the
   * other cursors, a journal that has never run starts at the newest record
   * rather than replaying a week of deletions as though they had just
   * happened.
   *
   * A deleted document's event is never compared with the last one journaled
   * about it: a deletion is not a redelivery of anything, and the same id can
   * only be deleted once.
   */
  private sweepDeleted(
    events: NewJournalEvent[],
    state: Record<string, string>,
    result: DrainResult,
    items: ItemJournalBatch,
  ): void {
    const stored = this.deps.store.getState(DELETED_CURSOR);
    if (stored === null) {
      state[DELETED_CURSOR] = String(newestDocumentDeletionSeq(this.deps.db));
      return;
    }
    const cursor = Number(stored);
    const rows = readDocumentDeletions(
      this.deps.db,
      Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0,
      SWEEP_PAGE,
    );
    if (rows.length === 0) return;
    let last: number | null = null;
    for (const row of rows) {
      // Every item the ledger placed in the document goes with it, so a long
      // day's deletion is bounded like its arrival: the sweep stops where the
      // item budget runs out and resumes there next drain.
      if (items.spent > 0 && items.spent + items.placedCount(row.documentId) > this.itemsPerDrain) {
        break;
      }
      const event = this.docEvent(
        {
          id: row.documentId,
          source_id: row.sourceId,
          provider_id: row.providerId,
          title: row.title,
          content_hash: row.contentHash ?? "",
          metadata: row.metadata,
          source_created_at: row.sourceCreatedAt ?? "",
        },
        "deleted",
        [],
        false,
        row.people,
      );
      // The stream is each ledger row's own: the record of a deletion does
      // not carry one.
      const removed = items.removeDocument(itemDocument(event.payload, "")).events;
      events.push(event, ...removed);
      result.items += removed.length;
      result.deleted += 1;
      last = row.seq;
    }
    if (last !== null) state[DELETED_CURSOR] = String(last);
  }

  /**
   * When the gateway last stored a document of this source and stream, at or
   * before `through` and leaving out the documents in `except`; `null` when it
   * held none.
   *
   * This is what a stream's live-since instant is taken from the first time
   * the ledger reads an item declaration from it: whatever the stream held
   * when it was last stored is history, and what arrived since is not. It runs
   * once in a stream's life, on the main thread.
   *
   * The search walks the source's documents newest first on
   * `idx_documents_source_id_updated_at` and stops at the first one of the
   * stream. For a source with one stream that is the first row it does not
   * skip. Only a stream that has been quiet while its siblings stored more
   * than {@link DEFAULT_PRIOR_STORE_SCAN} documents falls through to an exact read of
   * the stream's own documents, whose cost is the stream's size.
   */
  private priorStoreMs(
    stream: Pick<DocumentRow, "provider_id" | "source_id" | "stream_id">,
    through: string,
    except: ReadonlySet<string>,
  ): number | null {
    const limit = except.size + this.priorStoreScan;
    let walked = 0;
    for (const row of this.deps.db
      .prepare<[string, string, number], Pick<DocumentRow, "id" | "stream_id" | "updated_at">>(
        PRIOR_STORES_SQL,
      )
      .iterate(stream.source_id, through, limit)) {
      walked += 1;
      if (row.stream_id !== stream.stream_id || except.has(row.id)) continue;
      const storedAt = Date.parse(row.updated_at);
      if (!Number.isNaN(storedAt)) return storedAt;
    }
    if (walked < limit) return null;
    const newest = this.deps.db
      .prepare<[string, string, string, string, string], { updated_at: string | null }>(
        `SELECT MAX(updated_at) AS updated_at FROM documents
          WHERE provider_id = ? AND source_id = ? AND stream_id = ? AND updated_at <= ?
            AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .get(
        stream.provider_id,
        stream.source_id,
        stream.stream_id,
        through,
        JSON.stringify([...except]),
      )?.updated_at;
    const storedAt = newest ? Date.parse(newest) : Number.NaN;
    return Number.isNaN(storedAt) ? null : storedAt;
  }

  /**
   * The document facts a reading of its items carries: those of the write
   * whose items are stored.
   *
   * That is the queued write being read, unless a later write has stored a
   * different body before its own event reached the queue. The stored row
   * then describes the stored items and the queued projection does not.
   */
  private itemFacts(
    facts: DocumentFacts,
    stored: Pick<DocumentRow, "people_resolved_at" | "stream_id">,
    items: ItemJournalBatch,
  ): ItemJournalDocument {
    const declaredBody = items.declaredBody(facts.docId);
    if (declaredBody === undefined || declaredBody === facts.contentHash) {
      return itemDocument(facts, stored.stream_id);
    }
    const row = this.deps.db
      .prepare<[string], DocumentRow>(
        `SELECT id, source_id, stream_id, provider_id, title, content_hash, metadata,
                source_created_at, ingested_at, updated_at, people_resolved_at
           FROM documents WHERE id = ?`,
      )
      .get(facts.docId);
    if (!row) return itemDocument(facts, stored.stream_id);
    const settled = row.people_resolved_at !== null;
    const mentions = extractPeopleFromMetadata(parseMetadata(row.metadata));
    const people = settled
      ? withUnlinkedRoles(this.peopleOf(row.id), mentions)
      : mentions.map((mention) => ({
          personId: null,
          role: mention.role,
          isSelf: false,
        }));
    const latest = this.docEvent(row, "updated", [], false, people, settled ? undefined : true);
    return itemDocument(latest.payload, row.stream_id);
  }

  /** Whether reading this document's items would take the drain past its item budget. */
  private overItemBudget(items: ItemJournalBatch, docId: string): boolean {
    return items.spent > 0 && items.spent + items.cost(docId) > this.itemsPerDrain;
  }

  /** Whether the source's profile says its documents declare items. */
  private declaresItems(sourceId: string): boolean {
    return this.deps.documentProfile(sourceTypeOf(sourceId))?.items !== undefined;
  }

  /** The canonical people on a document, following the merge chain in SQL. */
  private peopleOf(docId: string): {
    personId: string | null;
    role: string;
    isSelf: boolean;
  }[] {
    this.peopleStatement ??= this.deps.db.prepare<
      [string],
      { person_id: string; role: string; is_self: number }
    >(
      `SELECT COALESCE(p.merged_into, p.id) AS person_id, dp.role,
              COALESCE(canon.is_self, p.is_self) AS is_self
         FROM document_people dp
         JOIN people p ON p.id = dp.person_id
         LEFT JOIN people canon ON canon.id = p.merged_into
        WHERE dp.document_id = ?
        ORDER BY dp.role, person_id`,
    );
    return this.peopleStatement.all(docId).map((row) => ({
      personId: row.person_id,
      role: row.role,
      isSelf: row.is_self === 1,
    }));
  }

  /**
   * Build the journal's document event, projecting metadata down to what the
   * source declared.
   *
   * A journal that shipped whatever the source happened to write would let a
   * watch depend on a field nobody promised — and the drift discipline that
   * pauses a watch when its ontology moves would have nothing to check
   * against, because the field was never in the ontology.
   */
  private docEvent(
    row: Pick<
      DocumentRow,
      | "id"
      | "source_id"
      | "provider_id"
      | "title"
      | "content_hash"
      | "metadata"
      | "source_created_at"
    >,
    op: "created" | "updated" | "deleted",
    changedFields: readonly string[],
    contentChanged: boolean,
    people: { personId: string | null; role: string; isSelf: boolean }[],
    degraded?: true,
  ): NewJournalEvent & { payload: DocumentFacts } {
    const metadata = parseMetadata(row.metadata);
    const profile = this.deps.documentProfile(sourceTypeOf(row.source_id));
    const documentType = metadata["documentType"];
    const roles: readonly string[] = profile?.personRoles ?? [];
    const bindings = roles.length
      ? bindingTokens(row.source_id, metadata.people).filter(({ role }) => roles.includes(role))
      : [];

    // The document's own timestamp, in the journal's canonical spelling. A
    // source is free to have stored a perfectly valid instant in some other
    // form, and one that reached here verbatim made every event that source
    // produced unreadable to the consumer. Falling back to arrival time when it
    // cannot be normalized matches what an analytics row does with a missing
    // one: an event with an approximate semantic time is worth incomparably
    // more than an event nothing can read.
    const observedAt = new Date(this.now()).toISOString();
    const semanticTime = toJournalInstant(row.source_created_at) ?? observedAt;

    return {
      kind: "doc.event",
      occurredAt: semanticTime,
      observedAt,
      payload: {
        op,
        docId: row.id,
        sourceId: row.source_id,
        providerId: row.provider_id,
        documentType: typeof documentType === "string" && documentType ? documentType : null,
        title: row.title,
        ...(row.content_hash ? { contentHash: row.content_hash } : {}),
        semanticTime,
        changedFields: [...changedFields],
        contentChanged,
        metadata: declaredMetadata(metadata, profile),
        people,
        ...(bindings.length ? { bindings } : {}),
        ...(degraded ? { degraded: true } : {}),
      },
    };
  }
}

/**
 * For each queued document, when the gateway last stored it before the oldest
 * queued write that changed its body.
 *
 * A document's items are read once per drain, as they stand after every write
 * queued about it, so the instant that separates what was held from what is
 * new is the one before the first of those writes, whichever entry the read
 * happens on.
 */
function bodiesHeldAt(queued: readonly QueuedDocument[]): Map<string, number> {
  const heldAt = new Map<string, number>();
  for (const entry of queued) {
    const entryHeldAt = itemContextOf(entry).bodyHeldAtMs;
    if (entryHeldAt === undefined) continue;
    const id = entry.document.id;
    heldAt.set(id, Math.min(heldAt.get(id) ?? Number.POSITIVE_INFINITY, entryHeldAt));
  }
  return heldAt;
}

const NO_DOCUMENTS: ReadonlySet<string> = new Set();

/** The writes a drain holds about one source. */
interface QueuedSourceWrites {
  /** When the oldest of them was captured. */
  readonly firstAt: number;
  /**
   * The documents they stored. Each carries the time of a queued write, not of
   * a store that came before every queued one, so none of them says when the
   * source was last heard from before the queue. A declaration-only write
   * stores nothing and is left out.
   */
  readonly stored: ReadonlySet<string>;
}

function queuedWritesOf(queued: readonly QueuedDocument[], sourceId: string): QueuedSourceWrites {
  let firstAt = Number.POSITIVE_INFINITY;
  const stored = new Set<string>();
  for (const entry of queued) {
    if (entry.document.sourceId !== sourceId) continue;
    firstAt = Math.min(firstAt, itemContextOf(entry).firstAt);
    if (!entry.itemsOnly) stored.add(entry.document.id);
  }
  return { firstAt, stored };
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/** A document event's facts, as its item events repeat them. */
function itemDocument(facts: DocumentFacts, streamId: string): ItemJournalDocument {
  return {
    docId: facts.docId,
    sourceId: facts.sourceId,
    streamId,
    providerId: facts.providerId,
    documentType: facts.documentType,
    title: facts.title,
    ...(facts.contentHash ? { contentHash: facts.contentHash } : {}),
    metadata: facts.metadata,
    people: facts.people,
    ...(facts.degraded ? { degraded: true } : {}),
  };
}

function decodeOutboxCursor(value: string | null): WatchOutboxCursor {
  if (value === null) return { pageSeq: 0, rowOffset: 0 };
  try {
    const parsed = JSON.parse(value) as Partial<WatchOutboxCursor>;
    if (
      typeof parsed.pageSeq === "number" &&
      Number.isSafeInteger(parsed.pageSeq) &&
      parsed.pageSeq >= 0 &&
      typeof parsed.rowOffset === "number" &&
      Number.isSafeInteger(parsed.rowOffset) &&
      parsed.rowOffset >= 0
    ) {
      return { pageSeq: parsed.pageSeq, rowOffset: parsed.rowOffset };
    }
  } catch {
    // A corrupt cursor replays retained pages; analytics_seen removes repeats.
  }
  return { pageSeq: 0, rowOffset: 0 };
}

/**
 * When the row says it happened, per its own declared semantic-time column.
 *
 * `null` whenever the row cannot supply one, and the caller treats every such
 * case the same — it falls back to arrival time, because that is the only
 * instant anyone knows. That covers a table the source declared **timeless**, a
 * declared column that is **empty on this row** (which some sources use to mean
 * the row is not timeline-eligible), and a value that is **not a readable
 * instant** at all.
 *
 * A journal consumer therefore cannot tell "this happened now" from "nobody
 * knows when this happened". Windowed operators are unaffected — they clamp
 * semantic time against the replay clock either way — but a watch keyed on a
 * timeless table's `occurredAt` is keying on arrival, and should be read that
 * way.
 */
function semanticTimeOf(
  row: Readonly<Record<string, unknown>>,
  schema: JournalTableSchema,
): string | null {
  const column = schema.semanticTimeColumn;
  if (!column) return null;
  const value = row[column];
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/**
 * The people resolution linked, plus a placeholder for every role the document
 * named that it linked nobody to.
 *
 * Resolution declines to make a person out of an address that identifies
 * nobody — a no-reply mailbox, a list server — so a settled document can have a
 * sender in its headers and none in `document_people`. Journaled as it stands,
 * that message has no sender at all, and a watch that asks for mail "from
 * someone other than me" never sees it: the filter needs a sender to test.
 * Automated mail is a large share of any inbox, so that is a large share of
 * what such a watch exists to catch.
 *
 * The placeholder says only that the role was filled, by nobody the graph
 * knows: no person id, and not the owner, whose own addresses always resolve.
 * It is the same shape an unsettled document ships with for every mention.
 */
function withUnlinkedRoles(
  linked: { personId: string | null; role: string; isSelf: boolean }[],
  mentions: readonly { role: string }[],
): { personId: string | null; role: string; isSelf: boolean }[] {
  const filled = new Set(linked.map((person) => person.role));
  const unlinked = [...new Set(mentions.map((mention) => mention.role))].filter(
    (role) => !filled.has(role),
  );
  if (unlinked.length === 0) return linked;
  return [...linked, ...unlinked.map((role) => ({ personId: null, role, isSelf: false }))].sort(
    (a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0),
  );
}
