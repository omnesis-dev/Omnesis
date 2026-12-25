// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Turning a document's item declaration into `doc.item` journal events.
 *
 * A document that declares items — a day of a chat, a day of notes — changes
 * many times while staying one document, and each change re-sends every item
 * it holds. What happened is the difference between the items stored now and
 * the items the journal last knew, so the journal keeps a ledger: one row per
 * item, keyed by the item's source, device stream and own id, holding the
 * document it sat in and the fingerprint of its words.
 *
 * ## What a difference means
 *
 * - An item the ledger has never held was **added**.
 * - An item whose fingerprint differs from the ledger's was **edited**. Any
 *   other change to it — its position, its flags, the document it sits in — is
 *   recorded and announced by nothing, because nobody's words changed.
 * - An item the ledger places in a document whose declaration no longer lists
 *   it, and that no other document of the same source and stream holds either,
 *   was **removed**. One that another document holds has moved: a source that
 *   splits a long day into parts moves items between them as the day grows.
 *
 * ## A body that says nothing about items
 *
 * A source hosted by several devices can have one that declares items and one
 * that does not, and the one that does not re-sends the same documents with a
 * newer body. Storage drops the declaration it held, because its positions
 * describe a body the document no longer has. To the ledger that body is no
 * statement at all: the rows it holds for the document stay, and nothing is
 * journaled. When a declaration returns it is compared against those rows, so
 * a message announced before the gap is not announced again after it, one
 * edited during the gap is announced edited, and one the returning declaration
 * leaves out is announced removed then.
 *
 * The same holds across the parts of a split whole. A device that does not
 * split sends the whole as one document, and the later parts are deleted as
 * no longer written. Their items are kept, placed in the first part, for as
 * long as that part stands without a declaration; they are removed when a
 * declaration that does not list them arrives, or when the first part is
 * itself deleted.
 *
 * The key includes the stream because a partitioned source keeps one stream of
 * documents per device, and two phones may each hold an item with the same id.
 *
 * ## When a difference is not news
 *
 * The ledger is always brought up to date; an event is written only for a
 * change that is news. An item is announced as added when the ledger has never
 * held it and all of these hold:
 *
 * - **It was written after its stream went live.** The ledger keeps, for each
 *   source and device stream, the instant its items count as live from
 *   ({@link ItemJournalMode.liveSince}): in effect when the account was
 *   connected. Everything a source holds from before that instant is history
 *   however it arrives and whatever the source says it is doing — a first
 *   sync, a resync, an import, a re-send after an upgrade. Everything written
 *   after it is news, including a message that arrives while the source is
 *   still walking its history. The instant is written once and never moves; it
 *   outlives the source's documents, so an account removed and added back, or
 *   resynced from scratch, has the same one.
 * - **It was not in a body the gateway already held.** A document the gateway
 *   held before the ledger first reads it is a source that has started
 *   declaring items over a body it had already sent. What that body held is
 *   history; what the write being read added to it is not. The two are told
 *   apart by time: an item written after the gateway last stored the document,
 *   before that write, cannot have been in what it held (see
 *   {@link ItemJournalMode.bodyHeldAtMs}). An item at or before that instant
 *   is taken as held, and so is every item of such a first reading that comes
 *   with no such instant.
 * - **It is not older than {@link ITEM_NEWS_HORIZON_MS}.** A message from last
 *   year is not news however it got here.
 *
 * An edit is announced unless the item is older than the horizon, falls under
 * the held-body rule, or was found while the source was replaying its history
 * (`replaying-history.ts`): a bootstrap, a resync or an import that meets
 * different words in a message has met a change of unknown age. The live-since
 * instant does not apply to an edit: words that change today on a message from
 * before the account was connected changed today.
 *
 * Both instants are the gateway's clock and an item's time is its source's.
 * A source whose clock runs ahead of the gateway's by some seconds has that
 * many seconds of history, counted back from the live-since instant, read as
 * written after it; one whose clock runs behind has the messages of its first
 * seconds read as history. Likewise a message written after the account was
 * connected on its device but before the gateway first heard from it is
 * history: the gateway cannot place an instant earlier than its first contact.
 *
 * A removal is always written: it exists so state kept about the item can be
 * dropped, and no source node fires on one.
 *
 * ## Cost
 *
 * Everything here runs in the materializer's drain, on the main thread. A
 * document whose declaration is unchanged costs one primary-key read. A
 * changed one costs two range reads the size of the document — its item ids
 * and fingerprints, and the ledger's — and a handful of row reads per item
 * actually announced: the item, its author's aliases, the item it answers.
 * Finding where the items a document no longer holds sit now, on a change or a
 * deletion, is one index seek per item, all of them asked in one statement.
 * The drain bounds a pass through {@link ItemJournalBatch.spent}, which counts
 * an examined item as one and an announced one as
 * {@link ANNOUNCEMENT_COST} more.
 */

import { toJournalInstant } from "@omnesis/watch";
import { decodeItemFlags } from "../data/document-items.js";
import { itemAuthorResolver, type ItemAuthorResolver } from "./item-author.js";
import {
  itemHoldersInSource,
  itemRowIn,
  itemRowsInSource,
  type ItemLayoutEntry,
} from "./item-reads.js";
import { ledgerKey } from "./store.js";
import type { Db } from "../data/types.js";
import type {
  NewJournalEvent,
  WatchJournalStore,
  LedgerItem,
  LedgerItemKey,
  LedgerStream,
  StreamWrites,
} from "./store.js";

/**
 * How old an item may be and still be announced as added or edited.
 *
 * Long enough for a phone that was offline over a long weekend to deliver what
 * it missed; short enough that a notification is still about something recent.
 */
export const ITEM_NEWS_HORIZON_MS = 7 * 24 * 60 * 60_000;

/**
 * What announcing one item costs, in items examined: comparing an item is one
 * row of a range read, and announcing it is several point reads.
 */
const ANNOUNCEMENT_COST = 20;

/**
 * What the ledger records for a document it has read and holds no declaration
 * of to compare the next one against: a new document of a source that declares
 * items, arriving without one, and a first part that was handed the items of
 * a deleted later part. Distinct from a document it has never read, and equal
 * to no declaration's hash, so the next declaration is always read.
 */
const NO_DECLARATION = "";

/** The document facts every `doc.item` event of that document carries. */
export interface ItemJournalDocument {
  readonly docId: string;
  readonly sourceId: string;
  readonly streamId: string;
  readonly providerId: string;
  readonly documentType: string | null;
  readonly title: string;
  readonly contentHash?: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly people: readonly { personId: string | null; role: string; isSelf: boolean }[];
  /** Set when the document's people never settled. */
  readonly degraded?: boolean;
}

/** The circumstances a document's items are read in. */
export interface ItemJournalMode {
  /** Whether this change created the document. */
  readonly created: boolean;
  /**
   * Whether the source was replaying its history when the document arrived.
   * Silences an edit. Says nothing about whether an item is new.
   */
  readonly replaying: boolean;
  /** When the change was captured; what the news horizon is measured from. */
  readonly capturedAtMs: number;
  /**
   * The instant to record as the stream's live-since when the ledger holds
   * none: this is its first reading of an item declaration from the stream.
   * Asked at most once per stream, and not at all for a stream the ledger
   * already knows.
   *
   * The caller answers with the last time the gateway stored anything of the
   * stream before the write being read, so that what the stream held until
   * then is history and what the write added is not; or, for a stream the
   * gateway held nothing of, with the time of that first write.
   */
  readonly liveSince: () => number;
  /** Whether the source's profile says its documents declare items. */
  readonly declaresItems: boolean;
  /**
   * When the gateway had last stored the document before the body it holds
   * now, or `null` when that is unknown or the body is the one it held. Read
   * only on the first reading of a document that was already held, where an
   * item written after it is announced and every other is recorded in silence.
   *
   * The comparison is exact, with no allowance for delivery lag. Counting
   * items slightly older than the instant as new would announce messages the
   * held body already showed, on every such first reading. The exact rule
   * instead misses a message written before the gateway's previous store and
   * delivered after it: one message, once, on the first reading of that one
   * document. The two clocks are different machines': a source whose clock
   * runs ahead of the gateway's by more than its delivery lag can still have
   * a held message read as written after the store.
   */
  readonly bodyHeldAtMs: number | null;
}

/** What reading one document's items did. */
export interface ItemJournalOutcome {
  readonly events: NewJournalEvent[];
  /** Changes recorded in the ledger and announced by no event. */
  readonly silent: number;
}

interface CurrentItem {
  item_id: string;
  fingerprint: string;
  at_ms: number;
}

/**
 * One drain's reading of items: the ledger as the store holds it, overlaid
 * with what this drain has decided and not yet committed.
 */
export class ItemJournalBatch {
  /** Ledger rows this drain wrote (`null`: forgot), by {@link ledgerKey}. */
  private readonly rows = new Map<string, LedgerItem | null>();
  private readonly forgottenKeys = new Map<string, LedgerItemKey>();
  /** Item declarations this drain recorded per document; `null` forgets one. */
  private readonly documents = new Map<string, string | null>();
  /** The first part of the whole a later part belongs to; `null` forgets it. */
  private readonly wholes = new Map<string, string | null>();
  /** Live-since instants by stream; those in `adopted` are this drain's to record. */
  private readonly streams = new Map<string, number>();
  private readonly adopted: LedgerStream[] = [];
  /** What streams of sources that declare items stored in this drain. */
  private readonly streamWrites = new Map<string, StreamWrites>();
  /** Documents already read in this drain: a second event about one finds nothing new. */
  private readonly read = new Set<string>();
  private readonly authors: ItemAuthorResolver;
  private examined = 0;

  constructor(
    private readonly db: Db,
    private readonly store: WatchJournalStore,
    private readonly now: () => number,
  ) {
    this.authors = itemAuthorResolver(db);
  }

  /** Work done so far, in items examined, for the drain's per-pass bound. */
  get spent(): number {
    return this.examined;
  }

  /** Whether anything is waiting to be committed. */
  get dirty(): boolean {
    return (
      this.rows.size > 0 ||
      this.documents.size > 0 ||
      this.wholes.size > 0 ||
      this.adopted.length > 0 ||
      this.streamWrites.size > 0
    );
  }

  /** What to hand `WatchJournalStore.commit`. */
  writes(): {
    ledgerItems: LedgerItem[];
    forgottenLedgerItems: LedgerItemKey[];
    ledgerDocuments: Map<string, string | null>;
    ledgerWholes: Map<string, string | null>;
    ledgerStreams: LedgerStream[];
    streamWrites: StreamWrites[];
  } {
    const ledgerItems: LedgerItem[] = [];
    const forgottenLedgerItems: LedgerItemKey[] = [];
    for (const [key, row] of this.rows) {
      if (row !== null) ledgerItems.push(row);
      else forgottenLedgerItems.push(this.forgottenKeys.get(key)!);
    }
    return {
      ledgerItems,
      forgottenLedgerItems,
      ledgerDocuments: this.documents,
      ledgerWholes: this.wholes,
      ledgerStreams: this.adopted,
      streamWrites: [...this.streamWrites.values()],
    };
  }

  /**
   * How many items reading this document would examine: zero when its
   * declaration is the one the ledger last read.
   */
  cost(docId: string): number {
    if (this.read.has(docId)) return 0;
    const head = this.head(docId);
    if (!head) return 0;
    return head.items_hash === this.known(docId) ? 0 : head.item_count;
  }

  /**
   * The content hash of the body a document's stored items describe, or
   * undefined when it stores none.
   */
  declaredBody(docId: string): string | undefined {
    return this.db
      .prepare<[string], { content_hash: string }>(
        "SELECT content_hash FROM document_item_layouts WHERE document_id = ?",
      )
      .get(docId)?.content_hash;
  }

  /** Read a stored document's items against the ledger. */
  readDocument(document: ItemJournalDocument, mode: ItemJournalMode): ItemJournalOutcome {
    const events: NewJournalEvent[] = [];
    let silent = 0;
    const { docId } = document;
    if (this.read.has(docId)) return { events, silent };
    const head = this.head(docId);
    const known = this.known(docId);
    if (!head) {
      // No declaration is no statement: what the ledger holds for the document
      // stays as it is until one arrives. A new document of a source that
      // declares items is remembered as read, so the items it gains later are
      // news rather than a first reading of something that was always there.
      if (known === undefined && mode.created && mode.declaresItems) {
        this.documents.set(docId, NO_DECLARATION);
      }
      // It is a statement about the producer, though. Storage keeps a
      // declaration while the body it describes is unchanged, so a body that
      // arrives without one on a source that declares items was written by a
      // producer that does not declare them.
      if (mode.declaresItems) this.noteWrite(document, "plain", mode.capturedAtMs);
      return { events, silent };
    }
    if (head.items_hash === known) return { events, silent };
    // A declaration the ledger has not read: the stream's producer is writing
    // items now. An unchanged one is a redelivery and says nothing new.
    this.noteWrite(document, "declared", mode.capturedAtMs);
    this.read.add(docId);
    this.rememberWhole(docId);
    const liveSince = this.liveSince(document.sourceId, document.streamId, mode);

    const current = this.db
      .prepare<[string], CurrentItem>(
        // Oldest first, so a drain's events about one document are in the
        // order their items were written.
        "SELECT item_id, fingerprint, at_ms FROM document_items WHERE document_id = ? ORDER BY at_ms, item_id",
      )
      .all(docId);
    const placed = this.placedIn(docId);
    this.examined += Math.max(current.length, placed.size);

    const elsewhere = this.lookup(
      document.sourceId,
      document.streamId,
      current.filter((item) => !placed.has(item.item_id)).map((item) => item.item_id),
    );
    // A document the gateway held before the ledger first reads it: only what
    // was written after the body it held is news.
    const heldBefore = known === undefined && !mode.created;
    const heldThrough = heldBefore ? (mode.bodyHeldAtMs ?? Number.POSITIVE_INFINITY) : null;
    const horizon = mode.capturedAtMs - ITEM_NEWS_HORIZON_MS;
    const announced: { itemId: string; change: "added" | "edited" }[] = [];
    const present = new Set<string>();

    for (const item of current) {
      present.add(item.item_id);
      const key: LedgerItemKey = {
        sourceId: document.sourceId,
        streamId: document.streamId,
        itemId: item.item_id,
      };
      const held = placed.get(item.item_id) ?? elsewhere.get(ledgerKey(key));
      const change =
        held === undefined ? "added" : held.fingerprint !== item.fingerprint ? "edited" : null;
      if (
        held !== undefined &&
        change === null &&
        held.docId === docId &&
        held.atMs === item.at_ms
      ) {
        continue;
      }
      this.rows.set(ledgerKey(key), {
        ...key,
        docId,
        fingerprint: item.fingerprint,
        atMs: item.at_ms,
      });
      if (change === null) continue;
      if (
        (change === "added" ? item.at_ms <= liveSince : mode.replaying) ||
        item.at_ms < horizon ||
        (heldThrough !== null && item.at_ms <= heldThrough)
      ) {
        silent += 1;
      } else announced.push({ itemId: item.item_id, change });
    }

    if (announced.length > 0) {
      this.examined += announced.length * ANNOUNCEMENT_COST;
      const hasText = this.itemsWithText(docId);
      for (const { itemId, change } of announced) {
        const event = this.itemEvent(document, itemId, change, hasText);
        if (event) events.push(event);
      }
    }
    const gone = [...placed.values()].filter((held) => !present.has(held.itemId));
    this.leaveAll(gone, () => document, null, events);
    this.documents.set(docId, head.items_hash);
    return { events, silent };
  }

  /**
   * Account for a deleted document: every item the ledger placed in it has
   * moved to another document, is kept by the undeclared first part of its
   * whole, or is gone with it.
   */
  removeDocument(document: ItemJournalDocument): ItemJournalOutcome {
    const events: NewJournalEvent[] = [];
    const placed = this.placedIn(document.docId);
    this.examined += placed.size;
    const whole = this.wholeOf(document.docId);
    const keeper = placed.size > 0 && whole !== undefined && this.undeclared(whole) ? whole : null;
    this.leaveAll(
      [...placed.values()],
      (held) => ({ ...document, streamId: held.streamId }),
      keeper,
      events,
    );
    // The first part now holds items its last declaration never listed, so
    // whatever it declares next has to be compared, even a repeat of that one.
    if (keeper !== null) this.documents.set(keeper, NO_DECLARATION);
    if (this.known(document.docId) !== undefined) this.documents.set(document.docId, null);
    if (whole !== undefined) this.wholes.set(document.docId, null);
    return { events, silent: 0 };
  }

  /** How many items the ledger places in a document. */
  placedCount(docId: string): number {
    return this.placedIn(docId).size;
  }

  /**
   * Items their document no longer holds, each re-pointed at the document of
   * the same source and stream that holds it now, or at `keeper` when no
   * document declares it, or forgotten and reported removed when there is
   * neither. The removals are appended to `removals`, in the order of
   * `leaving`: a long conversation's can be too many to spread into a call.
   *
   * `keeper` is a document with no declaration the items may still be in;
   * `facts` gives the document facts a removal of each item carries. Where the
   * items sit now is read for all of them at once, one statement per source
   * and stream rather than one per item.
   */
  private leaveAll(
    leaving: readonly LedgerItem[],
    facts: (held: LedgerItem) => ItemJournalDocument,
    keeper: string | null,
    removals: NewJournalEvent[],
  ): void {
    const byStream = new Map<string, LedgerItem[]>();
    for (const held of leaving) {
      const stream = `${held.sourceId}\u0000${held.streamId}`;
      const items = byStream.get(stream);
      if (items) items.push(held);
      else byStream.set(stream, [held]);
    }
    const holders = new Map<string, readonly string[]>();
    for (const items of byStream.values()) {
      const { sourceId, streamId } = items[0]!;
      const found = itemHoldersInSource(
        this.db,
        sourceId,
        streamId,
        items.map((held) => held.itemId),
      );
      for (const [itemId, documents] of found) {
        holders.set(ledgerKey({ sourceId, streamId, itemId }), documents);
      }
    }
    for (const held of leaving) {
      const document = facts(held);
      const holder =
        holders.get(ledgerKey(held))?.find((docId) => docId !== document.docId) ?? keeper;
      const removal = this.leave(document, held, holder);
      if (removal) removals.push(removal);
    }
  }

  /**
   * One item its document no longer holds: re-pointed at `holder`, or
   * forgotten and reported removed when there is none.
   *
   * A moved item keeps the fingerprint the ledger had, so the reading of the
   * document it moved to is what announces an edit made on the way.
   */
  private leave(
    document: ItemJournalDocument,
    held: LedgerItem,
    holder: string | null,
  ): NewJournalEvent | null {
    const key = ledgerKey(held);
    if (holder !== null) {
      this.rows.set(key, { ...held, docId: holder });
      return null;
    }
    this.rows.set(key, null);
    this.forgottenKeys.set(key, {
      sourceId: held.sourceId,
      streamId: held.streamId,
      itemId: held.itemId,
    });
    const observedAt = new Date(this.now()).toISOString();
    return {
      kind: "doc.item",
      occurredAt: instantOf(held.atMs) ?? observedAt,
      observedAt,
      payload: {
        ...documentFacts(document),
        item: {
          id: held.itemId,
          at: instantOf(held.atMs) ?? observedAt,
          change: "removed",
          // The ledger keeps an item's identity and words' fingerprint, not who
          // wrote it: a removal names the item and nothing else about it.
          author: null,
          flags: [],
          fingerprint: held.fingerprint,
          hasText: false,
        },
      },
    };
  }

  /**
   * The instant a stream's items count as live from: the ledger's, or the one
   * this reading establishes when the ledger has none.
   */
  private liveSince(sourceId: string, streamId: string, mode: ItemJournalMode): number {
    const key = `${sourceId}\u0000${streamId}`;
    let liveSinceMs = this.streams.get(key) ?? this.store.ledgerStream(sourceId, streamId);
    if (liveSinceMs === undefined) {
      liveSinceMs = mode.liveSince();
      this.adopted.push({ sourceId, streamId, liveSinceMs });
    }
    this.streams.set(key, liveSinceMs);
    return liveSinceMs;
  }

  /** The event for one stored item, or null when its row vanished mid-drain. */
  private itemEvent(
    document: ItemJournalDocument,
    itemId: string,
    change: "added" | "edited",
    hasText: ReadonlySet<string>,
  ): NewJournalEvent | null {
    const row = itemRowIn(this.db, document.docId, itemId);
    if (!row) return null;
    const observedAt = new Date(this.now()).toISOString();
    const at = instantOf(row.atMs) ?? observedAt;
    const author = this.authors(row.author);
    const bindings = author?.bindings(document.sourceId);

    let parent: { itemId: string; docId?: string; authorIsSelf?: boolean } | undefined;
    if (row.parentItemId !== null) {
      const answered =
        itemRowIn(this.db, document.docId, row.parentItemId) ??
        itemRowsInSource(this.db, document.sourceId, document.streamId, row.parentItemId)[0];
      parent = { itemId: row.parentItemId };
      if (answered) {
        if (answered.documentId !== document.docId) parent.docId = answered.documentId;
        parent.authorIsSelf =
          this.authors(answered.author)?.isSelf === true ||
          decodeItemFlags(answered.flags).includes("fromSelf");
      }
    }

    return {
      kind: "doc.item",
      occurredAt: at,
      observedAt,
      payload: {
        ...documentFacts(document),
        ...(bindings?.length ? { bindings } : {}),
        item: {
          id: itemId,
          at,
          change,
          author:
            author === null
              ? null
              : {
                  // People that never settled cannot be trusted to name anyone:
                  // the aliases an author resolves through are written by the
                  // same resolution the document is still waiting for.
                  personId: document.degraded ? null : author.personId,
                  isSelf: author.isSelf,
                  ...(author.shownName === null ? {} : { name: author.shownName }),
                  kind: author.kind,
                },
          flags: decodeItemFlags(row.flags),
          ...(parent ? { parent } : {}),
          fingerprint: row.fingerprint,
          hasText: hasText.has(itemId),
        },
      },
    };
  }

  /** The ids of a document's items that have words of their own. */
  private itemsWithText(docId: string): Set<string> {
    const withText = new Set<string>();
    const row = this.db
      .prepare<[string], { layout: string }>(
        "SELECT layout FROM document_item_layouts WHERE document_id = ?",
      )
      .get(docId);
    if (!row) return withText;
    try {
      for (const [id, , , textStart, textEnd] of JSON.parse(row.layout) as ItemLayoutEntry[]) {
        if (textStart !== null && textEnd !== null && textEnd > textStart) withText.add(id);
      }
    } catch {
      // An unreadable layout places no words; every item reads as wordless.
    }
    return withText;
  }

  /** Record what a stream of a source that declares items stored, and when. */
  private noteWrite(document: ItemJournalDocument, kind: "declared" | "plain", atMs: number): void {
    const key = `${document.sourceId}\u0000${document.streamId}`;
    const held = this.streamWrites.get(key);
    const later = (before: number | null | undefined): number =>
      before === null || before === undefined ? atMs : Math.max(before, atMs);
    this.streamWrites.set(key, {
      sourceId: document.sourceId,
      streamId: document.streamId,
      lastDeclaredMs:
        kind === "declared" ? later(held?.lastDeclaredMs) : (held?.lastDeclaredMs ?? null),
      lastPlainMs: kind === "plain" ? later(held?.lastPlainMs) : (held?.lastPlainMs ?? null),
    });
  }

  private head(docId: string): { items_hash: string; item_count: number } | undefined {
    return this.db
      .prepare<[string], { items_hash: string; item_count: number }>(
        "SELECT items_hash, item_count FROM document_item_layouts WHERE document_id = ?",
      )
      .get(docId);
  }

  /**
   * Record which document is the first part of the whole this one is a later
   * part of, when that is not what the ledger already holds.
   */
  private rememberWhole(docId: string): void {
    const first = this.db
      .prepare<[string], { id: string }>(
        `SELECT b.id FROM document_continuations AS c
           JOIN documents AS b
             ON b.provider_id = c.provider_id AND b.source_id = c.source_id
            AND b.external_id = c.base_external_id AND b.stream_id = c.stream_id
          WHERE c.document_id = ? AND c.part > 1`,
      )
      .get(docId)?.id;
    if (first === this.wholeOf(docId)) return;
    this.wholes.set(docId, first ?? null);
  }

  /** The first part of the whole a document was last read as a later part of. */
  private wholeOf(docId: string): string | undefined {
    if (this.wholes.has(docId)) return this.wholes.get(docId) ?? undefined;
    return this.store.ledgerWhole(docId);
  }

  /** Whether a document is stored and says nothing about its items. */
  private undeclared(docId: string): boolean {
    return (
      this.db
        .prepare<[string], { declared: number }>(
          `SELECT EXISTS (SELECT 1 FROM document_item_layouts WHERE document_id = d.id) AS declared
             FROM documents AS d WHERE d.id = ?`,
        )
        .get(docId)?.declared === 0
    );
  }

  /** The declaration the ledger last read for a document, this drain included. */
  private known(docId: string): string | undefined {
    if (this.documents.has(docId)) return this.documents.get(docId) ?? undefined;
    return this.store.ledgerDocument(docId);
  }

  /** The items the ledger places in a document, this drain's writes included. */
  private placedIn(docId: string): Map<string, LedgerItem> {
    const placed = new Map<string, LedgerItem>();
    for (const row of this.store.ledgerItemsOfDocument(docId)) {
      if (!this.rows.has(ledgerKey(row))) placed.set(row.itemId, row);
    }
    for (const row of this.rows.values()) {
      if (row !== null && row.docId === docId) placed.set(row.itemId, row);
    }
    return placed;
  }

  /** Ledger rows by key, this drain's writes taking precedence over the store's. */
  private lookup(
    sourceId: string,
    streamId: string,
    itemIds: readonly string[],
  ): Map<string, LedgerItem> {
    const found = new Map<string, LedgerItem>();
    const unread: string[] = [];
    for (const itemId of itemIds) {
      const key = ledgerKey({ sourceId, streamId, itemId });
      const pending = this.rows.get(key);
      if (pending === undefined) unread.push(itemId);
      else if (pending !== null) found.set(key, pending);
    }
    if (unread.length > 0) {
      for (const [key, row] of this.store.ledgerItems(sourceId, streamId, unread)) {
        found.set(key, row);
      }
    }
    return found;
  }
}

function instantOf(atMs: number): string | null {
  const date = new Date(atMs);
  return Number.isNaN(date.getTime()) ? null : toJournalInstant(date.toISOString());
}

function documentFacts(document: ItemJournalDocument): {
  docId: string;
  sourceId: string;
  streamId?: string;
  providerId: string;
  documentType: string | null;
  title: string;
  contentHash?: string;
  metadata: Record<string, unknown>;
  people: { personId: string | null; role: string; isSelf: boolean }[];
  degraded?: boolean;
} {
  return {
    docId: document.docId,
    sourceId: document.sourceId,
    // Named only where a source has more than one: it is what keeps the same
    // item id on two devices two items to a watch.
    ...(document.streamId === "" ? {} : { streamId: document.streamId }),
    providerId: document.providerId,
    documentType: document.documentType,
    title: document.title,
    ...(document.contentHash ? { contentHash: document.contentHash } : {}),
    metadata: { ...document.metadata },
    people: document.people.map((person) => ({ ...person })),
    ...(document.degraded ? { degraded: true } : {}),
  };
}
