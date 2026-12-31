// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the bus handlers are allowed to do: append to an array.
 *
 * The gateway's event bus runs its handlers *synchronously on the main thread*
 * immediately after the writer commits. Anything a handler does is time the
 * gateway is not serving requests, so a handler that read a person, hashed a
 * row or opened a transaction would put the materializer's whole cost on the
 * ingest path — and during a bootstrap that path runs thousands of times a
 * minute.
 *
 * So the handler captures the fields the drain will need and the two things
 * that are only knowable at that instant — when the event arrived, and whether
 * the source was replaying history — and returns. Everything that needs a
 * read, a hash or a write happens later, in the drain task, where the batch is
 * capped in both directions.
 *
 * A write that changes only a document's item declaration is queued the same
 * way, marked so the drain reads its items and says nothing of the document.
 *
 * **Only document events use this live queue.** Analytics ingest is captured
 * transactionally in DuckDB and read from its durable outbox by the drain. A
 * `DocumentUpsertedEvent` carries the
 * document's full body, and the drain never reads it. Holding the event
 * whole would pin every queued document's text in memory for a drain interval
 * — or for the full people-settlement window, for a deferred one — where
 * ingest would otherwise drop it immediately. At a bootstrap's queue depth
 * that is hundreds of megabytes of strings nothing will ever look at.
 *
 * The queue is capacity-bounded, and that is a deliberate choice between two
 * bad outcomes rather than an oversight. Unbounded, a source pushing faster
 * than the drain empties grows the array until the process dies — and killing
 * the gateway is a far worse failure than missing a shadow-mode event.
 *
 * **Document overflow is a real loss.** The materializer's recovery
 * sweep runs at startup, against a gap the checkpoint describes; once it has
 * caught up the checkpoint follows the live path, so a document dropped here
 * ends up behind it and is never swept. So the drop is counted and the drain says so out loud — a silent loss
 * would read as a quiet corpus, which is the one thing an operator watching a
 * shadow deployment cannot tell apart from a working one.
 *
 * Overflow is also the loudest possible signal that the drain is behind, and it
 * cannot happen quietly: a queue at capacity is by definition deeper than one
 * drain's batch, so the materializer is holding work back and its checkpoint is
 * frozen. The config schema keeps `batchSize` at or below `queueCapacity` for
 * exactly that reason.
 */

import type { AnalyticsTableSchema } from "@omnesis/source-sdk";
import type {
  DocumentItemsDeclaredEvent,
  DocumentProjection,
  DocumentUpsertedEvent,
} from "../events.js";

/** A document upsert, reduced to what the drain reads. */
export interface QueuedDocument {
  /** Wall clock at capture — what the people-settlement deadline counts from. */
  readonly at: number;
  /** The post-write projection. Carries no body. */
  readonly document: DocumentProjection;
  /** Insert or update, derived from whether the bus carried a `before`. */
  readonly op: "created" | "updated";
  readonly changedFields: readonly string[];
  readonly contentChanged: boolean;
  /**
   * Set when the write changed only what the document declares about its
   * items. The drain reads the items and journals no event about the
   * document, which did not change.
   */
  readonly itemsOnly?: true;
  /**
   * When the gateway had last stored the document before a write that changed
   * its body. An item written after this cannot have been in the body the
   * gateway held, which is what makes it news on the first reading of a
   * document that was already there. Absent on an insert, and on a write that
   * left the body as it was: every item of an unchanged body was already held.
   */
  readonly bodyHeldAtMs?: number;
  /**
   * Whether the source was replaying its history when this arrived. A fact
   * about the moment, like {@link QueuedRow.backfill}: by the time the queue
   * drains, the bootstrap that produced the document may have finished. Read
   * only for edits to the document's items: a replay that finds different
   * words in a message found a change of unknown age. The document's own
   * event is journaled either way, and whether an item is new is decided by
   * when it was written, not by what the source was doing.
   */
  readonly replaying: boolean;
  /**
   * What earlier writes of the same document, already journaled, add to the
   * reading of its items. Set by the drain on the document's newest entry when
   * it journals the older ones and holds this one back.
   */
  readonly priorWrites?: QueuedItemContext;
}

/**
 * The circumstances of every write a reading of a document's items covers.
 *
 * Items are read once per document, at its newest queued write: the stored
 * items are those of that write, so only its projection describes them.
 * Whatever the older writes knew that the newest does not is folded in here.
 */
export interface QueuedItemContext {
  /** One of the writes created the document. */
  readonly created: boolean;
  /** The earliest time the gateway had held the body before any of the writes. */
  readonly bodyHeldAtMs?: number;
  /** When the oldest of the writes was captured. */
  readonly firstAt: number;
  /** A write that changed the body or the declaration arrived while the source replayed history. */
  readonly replayedItems: boolean;
  /** A write that changed the body or the declaration arrived live. */
  readonly liveItems: boolean;
}

/** One write's own contribution to a {@link QueuedItemContext}. */
export function itemContextOf(entry: QueuedDocument): QueuedItemContext {
  const changedItems = entry.contentChanged || entry.itemsOnly === true;
  const own: QueuedItemContext = {
    created: entry.op === "created",
    ...(entry.bodyHeldAtMs === undefined ? {} : { bodyHeldAtMs: entry.bodyHeldAtMs }),
    firstAt: entry.at,
    replayedItems: changedItems && entry.replaying,
    liveItems: changedItems && !entry.replaying,
  };
  return entry.priorWrites ? mergeItemContexts(entry.priorWrites, own) : own;
}

/** Two contexts as one, for writes that are read together. */
export function mergeItemContexts(a: QueuedItemContext, b: QueuedItemContext): QueuedItemContext {
  const heldAt = Math.min(
    a.bodyHeldAtMs ?? Number.POSITIVE_INFINITY,
    b.bodyHeldAtMs ?? Number.POSITIVE_INFINITY,
  );
  return {
    created: a.created || b.created,
    ...(Number.isFinite(heldAt) ? { bodyHeldAtMs: heldAt } : {}),
    firstAt: Math.min(a.firstAt, b.firstAt),
    replayedItems: a.replayedItems || b.replayedItems,
    liveItems: a.liveItems || b.liveItems,
  };
}

/** An analytics row handed to the drain by its durable outbox (or a unit fixture). */
export interface QueuedRow {
  readonly at: number;
  readonly table: string;
  readonly sourceId: string;
  readonly row: Record<string, unknown>;
  /** Durable outbox pages carry the declaration used when the row committed. */
  readonly schema?: Pick<AnalyticsTableSchema, "columns" | "primaryKey" | "semanticTimeColumn">;
  /**
   * Whether the source was replaying history when this arrived.
   *
   * Captured here rather than at drain time because it is a fact about the
   * moment: by the time the queue drains, the bootstrap that produced the row
   * may have finished, and the row would then be read as live.
   */
  readonly backfill: boolean;
}

export interface QueueSnapshot {
  readonly documents: QueuedDocument[];
  readonly rows: QueuedRow[];
}

/** Default document-event ceiling. Roughly a minute of a fast bootstrap. */
export const DEFAULT_QUEUE_CAPACITY = 50_000;

/** Reduce a bus event to the fields the drain reads, dropping the bodies. */
export function capture(
  event: DocumentUpsertedEvent,
  at: number,
  replaying = false,
): QueuedDocument {
  const heldAt =
    event.before !== null && event.contentChanged && event.before.storedAt !== undefined
      ? Date.parse(event.before.storedAt)
      : Number.NaN;
  return {
    at,
    replaying,
    document: event.after,
    op: event.before === null ? "created" : "updated",
    changedFields: event.changedFields,
    contentChanged: event.contentChanged,
    ...(Number.isNaN(heldAt) ? {} : { bodyHeldAtMs: heldAt }),
  };
}

/** A change to a document's item declaration alone, as the drain reads it. */
export function captureDeclaration(
  event: DocumentItemsDeclaredEvent,
  at: number,
  replaying = false,
): QueuedDocument {
  return {
    at,
    replaying,
    document: event.document,
    op: "updated",
    changedFields: [],
    contentChanged: false,
    itemsOnly: true,
  };
}

export class MaterializerQueue {
  private documents: QueuedDocument[] = [];
  private rows: QueuedRow[] = [];
  private droppedDocuments = 0;
  private droppedRows = 0;

  constructor(private readonly capacity: number = DEFAULT_QUEUE_CAPACITY) {}

  pushDocument(entry: QueuedDocument): void {
    if (this.documents.length >= this.capacity) {
      this.droppedDocuments += 1;
      return;
    }
    this.documents.push(entry);
  }

  pushRow(entry: QueuedRow): void {
    if (this.rows.length >= this.capacity) {
      this.droppedRows += 1;
      return;
    }
    this.rows.push(entry);
  }

  get depth(): number {
    return this.documents.length + this.rows.length;
  }

  /** When the oldest thing still waiting was captured, or null when nothing is. */
  get oldestAt(): number | null {
    let oldest: number | null = null;
    for (const entry of [...this.documents, ...this.rows]) {
      if (oldest === null || entry.at < oldest) oldest = entry.at;
    }
    return oldest;
  }

  /** How much was thrown away because the drain fell behind. Never resets. */
  get dropped(): { documents: number; rows: number } {
    return { documents: this.droppedDocuments, rows: this.droppedRows };
  }

  /**
   * Hand the drain everything queued and start fresh.
   *
   * Swapped rather than spliced so a handler firing during the drain lands in
   * the new array and is picked up next tick, instead of mutating the one
   * being walked.
   */
  take(): QueueSnapshot {
    const snapshot = { documents: this.documents, rows: this.rows };
    this.documents = [];
    this.rows = [];
    return snapshot;
  }

  /**
   * Put back what a drain did not finish with — documents still waiting for
   * their people to settle, whatever a batch cap left over, and everything in
   * a batch that failed before it committed.
   *
   * Returned entries go to the front, because they are older than anything
   * that arrived while the drain ran, and a deferred one has a deadline already
   * running. They are admitted past the ordinary capacity check, because these
   * are events the queue already accepted and refusing them would lose exactly
   * the work a transient failure was about to retry.
   *
   * "Past the check" is not "unbounded", though. A drain that keeps failing
   * returns its batch every tick while new events keep arriving, so the ceiling
   * has to be raised rather than removed: twice capacity, after which a return
   * is dropped and counted like any other overflow.
   */
  returnDocuments(entries: readonly QueuedDocument[]): void {
    this.documents = this.admitReturned(entries, this.documents, (n) => {
      this.droppedDocuments += n;
    });
  }

  returnRows(entries: readonly QueuedRow[]): void {
    this.rows = this.admitReturned(entries, this.rows, (n) => {
      this.droppedRows += n;
    });
  }

  private admitReturned<T>(entries: readonly T[], current: T[], drop: (n: number) => void): T[] {
    if (entries.length === 0) return current;
    const room = Math.max(0, this.capacity * 2 - current.length);
    if (entries.length <= room) return [...entries, ...current];
    // Keep the oldest, which are the ones with a deadline running.
    drop(entries.length - room);
    return [...entries.slice(0, room), ...current];
  }
}
