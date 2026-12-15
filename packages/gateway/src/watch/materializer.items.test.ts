// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items in the drain: where a document's `doc.item` events sit in the journal
 * beside its own event, and what the drain's bounds and its recovery paths do
 * to them.
 *
 * The ledger's own rules are `item-journal.test.ts`; here it is the plumbing
 * that can lose or repeat a message — a held-back document, a crash between
 * capture and commit, a deletion — and when a stream's items start to count
 * as news.
 */

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Ontology,
  parseDocItemEvent,
  validateWatch,
  watchDslSchema,
  WatchEngine,
  type JournalEvent,
} from "@omnesis/watch";

import { deleteDocumentsByIds, upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { chatDay, type ChatDayMessage } from "../testing/chat-day.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { Materializer, PRIOR_STORES_SQL } from "./materializer.js";
import { capture, captureDeclaration, MaterializerQueue } from "./queue.js";
import { WatchJournalStore } from "./store.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";
import type { Db } from "../data/types.js";
import type { DocumentProjection, DocumentUpsertedEvent } from "../events.js";

const SOURCE = "synth-chat:team";
const DAY = "team/2026-03-02";
/** When the account was connected, for every case that is not about that moment. */
const CONNECTED = Date.parse("2026-02-20T09:00:00.000Z");

/** A chat source's declaration: day documents that declare their messages. */
const CHAT_PROFILE = {
  documentTypes: ["chat-day"],
  personRoles: [],
  metadataFields: [
    { path: "messageCount", type: "number", description: "How many messages the day holds." },
  ],
  items: { noun: "message" },
} as unknown as DocumentEventProfile;

let db: Db;
let dbPath: string;
let dir: string;
let store: WatchJournalStore;
let queue: MaterializerQueue;
let clock: number;
/** Stamps each write later than the last, as the writer's clock does. */
let writes: number;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  dir = mkdtempSync(join(tmpdir(), "omnesis-watch-items-"));
  store = WatchJournalStore.open(join(dir, "watch.db"), null);
  queue = new MaterializerQueue();
  clock = Date.parse("2026-03-02T12:00:00.000Z");
  writes = 0;
});

afterEach(() => {
  store.close();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  rmSync(dir, { recursive: true, force: true });
});

function message(id: string, time: string, name: string, words: string): ChatDayMessage {
  return { id, at: `2026-03-02T${time}:00.000Z`, name, words };
}

const MORNING = message("m-1", "08:10", "Jamie Lopez", "Morning all");
const INVOICE = message("m-2", "08:16", "Maya Reeves", "The invoice is attached.");
const THANKS = message("m-3", "08:20", "Jamie Lopez", "Thanks, got it");

interface Sent {
  readonly projection: DocumentProjection;
  readonly created: boolean;
}

/**
 * Store a day the way a sync does and return what the bus would carry. The
 * document's people are settled unless the case says otherwise.
 */
function send(
  messages: readonly ChatDayMessage[],
  options: {
    externalId?: string;
    settled?: boolean;
    /** Send the body with no item declaration, as a source did before it had items. */
    undeclared?: boolean;
    /** The device stream of a partitioned source. */
    stream?: string;
    /**
     * Leave the document's store time as it was, as a write that changes
     * nothing but the item declaration does.
     */
    declarationOnly?: boolean;
    /** Metadata stored beside the document type. */
    metadata?: Record<string, unknown>;
  } = {},
): Sent {
  const externalId = options.externalId ?? DAY;
  const stream = options.stream ?? "";
  const existed =
    db
      .prepare("SELECT 1 FROM documents WHERE external_id = ? AND stream_id = ?")
      .get(externalId, stream) !== undefined;
  const metadata = { documentType: "chat-day", ...options.metadata };
  const declared = chatDay({ sourceId: SOURCE, externalId, messages, metadata });
  const { items: _items, ...body } = declared;
  const input = options.undeclared ? body : declared;
  upsertDocuments(db, [input], stream === "" ? {} : { streams: { [SOURCE]: stream } });
  if (!options.declarationOnly) {
    writes += 1;
    const updatedAt = storedAt(writes);
    db.prepare(
      `UPDATE documents SET updated_at = ?, people_resolved_at = ?,
              ingested_at = CASE WHEN ? THEN ingested_at ELSE ? END
        WHERE external_id = ? AND stream_id = ?`,
    ).run(
      updatedAt,
      options.settled === false ? null : updatedAt,
      existed ? 1 : 0,
      updatedAt,
      externalId,
      stream,
    );
  }
  const row = db
    .prepare<[string, string], { id: string; content_hash: string }>(
      "SELECT id, content_hash FROM documents WHERE external_id = ? AND stream_id = ?",
    )
    .get(externalId, stream)!;
  return {
    created: !existed,
    projection: {
      id: row.id,
      providerId: "synth-chat",
      sourceId: SOURCE,
      externalId,
      documentType: "chat-day",
      title: externalId,
      contentHash: row.content_hash,
      metadata,
      sourceCreatedAt: input.sourceCreatedAt,
      sourceUpdatedAt: input.sourceUpdatedAt,
      people: [],
    } as DocumentProjection,
  };
}

/** The stamp the `n`th write of a case carries. */
function storedAt(n: number): string {
  return new Date(Date.parse("2026-03-02T09:00:00.000Z") + n * 1_000).toISOString();
}

/**
 * Put a stored change on the queue as the bus handler would. `heldAt` is when
 * the gateway had last stored the document before this change.
 */
function enqueue(sent: Sent, heldAt?: string, replaying = false, contentChanged = true): void {
  const event: DocumentUpsertedEvent = {
    before: sent.created
      ? null
      : { ...sent.projection, ...(heldAt === undefined ? {} : { storedAt: heldAt }) },
    after: sent.projection,
    afterContent: "",
    changedFields: sent.created ? [] : contentChanged ? ["content"] : ["metadata"],
    contentChanged: sent.created || contentChanged,
  };
  queue.pushDocument(capture(event, clock, replaying));
}

/** Put a stored change that left the body as it was on the queue. */
function enqueueMetadata(sent: Sent, replaying = false): void {
  enqueue(sent, undefined, replaying, false);
}

/** Put a change to a document's item declaration alone on the queue. */
function enqueueDeclaration(sent: Sent): void {
  queue.pushDocument(captureDeclaration({ document: sent.projection }, clock));
}

interface Overrides {
  itemsPerDrain?: number;
  batchSize?: number;
  declaresItems?: boolean;
  priorStoreScan?: number;
  /**
   * Leave the ledger without a live-since instant for the source, as it is
   * before the first reading of an item declaration from it.
   */
  unconnected?: boolean;
}

function build(overrides: Overrides = {}): Materializer {
  return new Materializer({
    db,
    indexDb: null,
    store,
    queue,
    tableSchema: () => Promise.resolve(null),
    documentProfile: (sourceType) =>
      sourceType === "synth-chat" && overrides.declaresItems !== false ? CHAT_PROFILE : null,
    now: () => clock,
    settlementMs: 60_000,
    ...(overrides.itemsPerDrain === undefined ? {} : { itemsPerDrain: overrides.itemsPerDrain }),
    ...(overrides.batchSize === undefined ? {} : { batchSize: overrides.batchSize }),
    ...(overrides.priorStoreScan === undefined ? {} : { priorStoreScan: overrides.priorStoreScan }),
  });
}

/**
 * A materializer past its first-boot bookkeeping, with nothing to recover,
 * reading an account that was connected long before the case begins.
 */
async function settled(overrides: Overrides = {}): Promise<Materializer> {
  if (!overrides.unconnected) {
    store.commit({
      events: [],
      ledgerStreams: [{ sourceId: SOURCE, streamId: "", liveSinceMs: CONNECTED }],
    });
  }
  const materializer = build(overrides);
  expect((await materializer.drain()).recovered).toBe(0);
  return materializer;
}

/** What the journal holds after `afterSeq`, as `kind:detail` lines. */
function journal(afterSeq = 0): string[] {
  return store.read(afterSeq, 10_000).map(line);
}

function line(event: JournalEvent): string {
  if (event.kind === "doc.event") return `doc.event:${event.payload.op}`;
  if (event.kind !== "doc.item") return event.kind;
  const parsed = parseDocItemEvent(event.payload);
  if (!parsed) throw new Error("a journaled doc.item payload did not parse");
  return `doc.item:${parsed.item.change}:${parsed.item.id}`;
}

describe("a document that declares items, in a drain", () => {
  it("is journaled as its own event followed by one event per item", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]));

    const result = await materializer.drain();
    expect(result.documents).toBe(1);
    expect(result.items).toBe(2);
    expect(journal()).toEqual(["doc.event:created", "doc.item:added:m-1", "doc.item:added:m-2"]);

    const [document, item] = store.read(0, 10);
    if (document?.kind !== "doc.event" || item?.kind !== "doc.item") throw new Error("wrong kinds");
    expect(item.payload.docId).toBe(document.payload.docId);
    expect(item.payload.sourceId).toBe(SOURCE);
    expect(item.payload.documentType).toBe("chat-day");
    expect(item.payload.contentHash).toBe(document.payload.contentHash);
    expect(item.occurredAt, "an item happened when the document did, not when it was written").toBe(
      "2026-03-02T08:10:00.000Z",
    );
  });

  it("announces only the new message when the day is sent again", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]));
    await materializer.drain();
    const head = store.head();
    enqueue(send([MORNING, INVOICE, THANKS]));

    const result = await materializer.drain();
    expect(result.items).toBe(1);
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("journals a day's items once when the writer reports one change several times", async () => {
    const materializer = await settled();
    const sent = send([MORNING, INVOICE]);
    enqueue(sent);
    enqueue(sent);
    enqueue(sent);

    const result = await materializer.drain();
    expect(result.droppedRedeliveries).toBe(2);
    expect(journal()).toEqual(["doc.event:created", "doc.item:added:m-1", "doc.item:added:m-2"]);
  });

  it("holds a document's items back with it while its people settle", async () => {
    const materializer = await settled();
    const sent = send([MORNING], { settled: false });
    enqueue(sent);

    const waiting = await materializer.drain();
    expect(waiting.deferred).toBe(1);
    expect(waiting.items, "items were journaled ahead of their document").toBe(0);
    expect(store.count()).toBe(0);

    clock += 61_000;
    const late = await materializer.drain();
    expect(late.degraded).toBe(1);
    const [, item] = store.read(0, 10);
    if (item?.kind !== "doc.item") throw new Error("expected an item event");
    expect(item.payload.degraded, "an item of an unsettled document claimed to be complete").toBe(
      true,
    );
    expect(item.payload.item.author?.personId).toBeNull();
  });

  it("reads items of a source whose profile declares none, without marking its empty documents", async () => {
    const materializer = await settled({ declaresItems: false });
    enqueue(send([MORNING]));

    await materializer.drain();
    expect(journal()).toEqual(["doc.event:created", "doc.item:added:m-1"]);
  });

  it("commits the ledger with the events, so a restart repeats neither", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]));
    await materializer.drain();
    const head = store.head();

    // A new process: the same change is redelivered through the queue.
    queue = new MaterializerQueue();
    const restarted = build();
    enqueue({ ...send([MORNING, INVOICE]), created: false });
    await restarted.drain();
    await restarted.drain();

    expect(
      journal(head).filter((entry) => entry.startsWith("doc.item")),
      "a restart announced items the journal already carried",
    ).toEqual([]);
  });
});

describe("a document the gateway held before its source declared items", () => {
  const HELD_BEFORE_THANKS = "2026-03-02T08:18:00.000Z";

  /** A day stored and journaled with no declaration, by a source whose profile has no items. */
  async function heldDay(messages: readonly ChatDayMessage[]): Promise<Materializer> {
    const materializer = await settled({ declaresItems: false });
    enqueue(send(messages, { undeclared: true }));
    await materializer.drain();
    expect(journal()).toEqual(["doc.event:created"]);
    return materializer;
  }

  it("reads a re-send that only adds the declaration, and journals nothing about the document", async () => {
    const materializer = await heldDay([MORNING, INVOICE]);
    const head = store.head();

    const resent = send([MORNING, INVOICE]);
    enqueueDeclaration(resent);
    const result = await materializer.drain();

    expect(result.documents, "a declaration was journaled as a change to its document").toBe(0);
    expect(result.items).toBe(0);
    expect(result.droppedRedeliveries).toBe(0);
    expect(journal(head)).toEqual([]);
    expect(
      store
        .ledgerItemsOfDocument(resent.projection.id)
        .map((row) => row.itemId)
        .sort(),
      "the ledger was not primed by the declaration",
    ).toEqual(["m-1", "m-2"]);

    // The next message of the day is new to a ledger that knows the day.
    enqueue(send([MORNING, INVOICE, THANKS]));
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("announces the message that arrives with the first declaration, and none the day already held", async () => {
    const materializer = await heldDay([MORNING, INVOICE]);
    const head = store.head();

    const sent = send([MORNING, INVOICE, THANKS]);
    enqueue(sent, HELD_BEFORE_THANKS);
    const result = await materializer.drain();

    expect(result.items).toBe(1);
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
    expect(store.ledgerItemsOfDocument(sent.projection.id)).toHaveLength(3);

    // Sent again, the day has nothing more to say.
    enqueue(send([MORNING, INVOICE, THANKS]), HELD_BEFORE_THANKS);
    await materializer.drain();
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:m-3",
    ]);
  });

  it("announces nothing when the gateway does not know when it held the body", async () => {
    const materializer = await heldDay([MORNING, INVOICE]);
    const head = store.head();

    enqueue(send([MORNING, INVOICE, THANKS]));
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.event:updated"]);
  });

  it("measures from before the oldest queued write when a drain reads several at once", async () => {
    const materializer = await heldDay([MORNING]);
    const head = store.head();

    // Two writes before one drain: the invoice, then the thanks. The read
    // happens on the newest entry, measured from the oldest one's held body.
    enqueue(send([MORNING, INVOICE]), "2026-03-02T08:12:00.000Z");
    enqueue(send([MORNING, INVOICE, THANKS]), HELD_BEFORE_THANKS);
    await materializer.drain();

    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:m-2",
      "doc.item:added:m-3",
    ]);
  });

  it("announces the new message when its write is queued behind the declaration's", async () => {
    const materializer = await heldDay([MORNING, INVOICE]);
    const head = store.head();

    enqueueDeclaration(send([MORNING, INVOICE]));
    enqueue(send([MORNING, INVOICE, THANKS]), HELD_BEFORE_THANKS);
    await materializer.drain();

    // The items are read at the newest write, whose projection describes them.
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("holds a declaration back while its document's people settle", async () => {
    const materializer = await heldDay([MORNING]);
    const head = store.head();
    const resent = send([MORNING], { settled: false });
    enqueueDeclaration(resent);

    const waiting = await materializer.drain();
    expect(waiting.deferred).toBe(1);
    expect(store.ledgerItemsOfDocument(resent.projection.id)).toHaveLength(0);

    clock += 61_000;
    await materializer.drain();
    expect(journal(head)).toEqual([]);
    expect(store.ledgerItemsOfDocument(resent.projection.id)).toHaveLength(1);
  });

  it("drops a declaration whose document is gone by the time it drains", async () => {
    const materializer = await heldDay([MORNING]);
    const resent = send([MORNING]);
    enqueueDeclaration(resent);
    deleteDocumentsByIds(db, [resent.projection.id]);

    await materializer.drain();
    expect(store.ledgerItemsOfDocument(resent.projection.id)).toHaveLength(0);
  });
});

describe("a declaration that arrives after its body, for a day the ledger knows", () => {
  it("announces the messages of a day that was created without them, and no document event", async () => {
    // A fleet in transition: a collector that predates items delivers a new
    // day first, and one that declares items delivers the same body after.
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE], { undeclared: true }));
    await materializer.drain();
    const head = store.head();

    enqueueDeclaration(send([MORNING, INVOICE]));
    const result = await materializer.drain();

    expect(result.documents).toBe(0);
    expect(result.items).toBe(2);
    expect(journal(head)).toEqual(["doc.item:added:m-1", "doc.item:added:m-2"]);
  });

  it("leaves the checkpoint where the document's own writes put it", async () => {
    const materializer = await settled();
    enqueue(send([MORNING], { undeclared: true }));
    await materializer.drain();
    const checkpoint = store.getState("documents.checkpoint");

    enqueueDeclaration(send([MORNING]));
    await materializer.drain();

    expect(store.getState("documents.checkpoint")).toBe(checkpoint);
  });
});

describe("a day one member declares items for and another does not", () => {
  it("journals each message once across a body re-sent without its declaration", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]));
    await materializer.drain();
    const head = store.head();

    // The member without items re-sends the day, grown by one message.
    enqueue(send([MORNING, INVOICE, THANKS], { undeclared: true }));
    const undeclared = await materializer.drain();
    expect(undeclared.items).toBe(0);
    expect(journal(head)).toEqual(["doc.event:updated"]);

    // The member with items declares the same body.
    const afterBody = store.head();
    enqueueDeclaration(send([MORNING, INVOICE, THANKS]));
    const declared = await materializer.drain();
    expect(declared.documents).toBe(0);
    expect(journal(afterBody)).toEqual(["doc.item:added:m-3"]);
    expect(
      journal().filter((entry) => entry.startsWith("doc.item:")),
      "a message was announced twice, or removed in between",
    ).toEqual(["doc.item:added:m-1", "doc.item:added:m-2", "doc.item:added:m-3"]);
  });

  it("journals only the new message when the undeclared body and the returning declaration drain together", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]));
    await materializer.drain();
    const head = store.head();

    enqueue(send([MORNING, INVOICE, THANKS], { undeclared: true }));
    enqueueDeclaration(send([MORNING, INVOICE, THANKS]));
    await materializer.drain();

    expect(journal(head).filter((entry) => entry.startsWith("doc.item:"))).toEqual([
      "doc.item:added:m-3",
    ]);
  });
});

describe("several writes of one day before a drain", () => {
  const ONE = { messageCount: 1 };
  const TWO = { messageCount: 2 };

  const ontology = Ontology.parse({
    fingerprint: "two-writes",
    sources: [
      {
        sourceId: SOURCE,
        providerId: "synth-chat",
        semanticallyIndexed: true,
        profile: {
          ...CHAT_PROFILE,
          items: { noun: "message", authored: true, threaded: false, flags: [] },
        },
      },
    ],
    analyticsTables: [],
    people: [],
  });

  /** The messages a watch on messages of days holding `count` fires on. */
  async function firedOn(count: number): Promise<string[]> {
    const raw = {
      watch: {
        name: "messages-of-busy-days",
        ontology_fingerprint: "two-writes",
        firing_policy: "stays_active",
        nodes: [
          {
            id: "msg",
            type: "source.document_item",
            filter: {
              source: SOURCE,
              metadata: [{ path: "messageCount", op: "eq", value: count }],
            },
            output_map: { item: "$e.item.id" },
          },
        ],
        sink: { input: "msg", output_map: { item: "$n.msg.item" } },
      },
    };
    expect(validateWatch(raw, ontology).diagnostics.filter((d) => d.severity === "error")).toEqual(
      [],
    );
    const trace = await new WatchEngine({
      watch: watchDslSchema.parse(raw).watch,
      ontology,
      journal: store.read(0, 10_000),
      analytics: { query: () => Promise.resolve({ columns: [], rows: [] }) },
      judge: { judge: () => Promise.reject(new Error("a procedural watch reached the judge")) },
      recall: { score: () => 0 },
    }).run();
    return trace.firings.flatMap((firing) => (firing.items ?? []).map((item) => item.id));
  }

  /** The `doc.item` payloads journaled after `afterSeq`, by item id. */
  function itemPayloads(afterSeq = 0): Map<string, Record<string, unknown>> {
    const out = new Map<string, Record<string, unknown>>();
    for (const event of store.read(afterSeq, 10_000)) {
      if (event.kind !== "doc.item") continue;
      out.set(event.payload.item.id, event.payload as unknown as Record<string, unknown>);
    }
    return out;
  }

  it("journals the message the second write added with the second write's metadata", async () => {
    const materializer = await settled();
    enqueue(send([MORNING], { metadata: ONE }));
    await materializer.drain();
    const head = store.head();

    // A change to the day's metadata, then the message that came with the
    // next one, both before the drain.
    enqueueMetadata(send([MORNING], { metadata: { ...ONE, topic: "budget" } }));
    enqueue({ ...send([MORNING, INVOICE], { metadata: TWO }), created: false });
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.event:updated", "doc.event:updated", "doc.item:added:m-2"]);
    expect(itemPayloads(head).get("m-2")?.metadata).toEqual(TWO);
    expect(await firedOn(2)).toEqual(["m-2"]);
    expect(await firedOn(1)).toEqual(["m-1"]);
  });

  it("journals a message with the metadata a later write left beside it", async () => {
    const materializer = await settled();
    enqueue(send([MORNING], { metadata: ONE }));
    await materializer.drain();
    const head = store.head();

    // The message arrives, then the count catches up with the body unchanged.
    enqueue({ ...send([MORNING, INVOICE], { metadata: ONE }), created: false });
    enqueueMetadata(send([MORNING, INVOICE], { metadata: TWO }));
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.event:updated", "doc.event:updated", "doc.item:added:m-2"]);
    expect(itemPayloads(head).get("m-2")?.metadata).toEqual(TWO);
    expect(await firedOn(2)).toEqual(["m-2"]);
  });

  it("reads the items once the newest write is reached, after a batch boundary", async () => {
    const materializer = await settled({ batchSize: 2 });
    // Another day fills the first drain's batch beside the first write, so the
    // day's second write waits for the next drain.
    enqueue(send([THANKS], { externalId: "ops/2026-03-02" }));
    enqueue(send([MORNING], { metadata: ONE }));
    enqueue({ ...send([MORNING, INVOICE], { metadata: TWO }), created: false });

    const first = await materializer.drain();
    expect(first.deferred).toBe(1);
    expect(journal()).toEqual(["doc.event:created", "doc.item:added:m-3", "doc.event:created"]);
    const head = store.head();

    await materializer.drain();
    // The first write created the day: every message in it is news, measured
    // as a new day and not as one the gateway already held.
    expect(journal(head)).toEqual([
      "doc.event:updated",
      "doc.item:added:m-1",
      "doc.item:added:m-2",
    ]);
    expect(itemPayloads(head).get("m-2")?.metadata).toEqual(TWO);
    expect(await firedOn(2)).toEqual(["m-1", "m-2"]);
  });

  it("waits for the newest write's people to settle, and journals its message whole", async () => {
    const materializer = await settled();
    enqueue(send([MORNING], { metadata: ONE }));
    await materializer.drain();
    const head = store.head();

    // The first write's settlement window runs out; the second's has not.
    enqueueMetadata(send([MORNING], { metadata: { ...ONE, topic: "budget" }, settled: false }));
    clock += 61_000;
    enqueue({
      ...send([MORNING, INVOICE], { metadata: TWO, settled: false }),
      created: false,
    });
    const waiting = await materializer.drain();
    expect(waiting.deferred).toBe(1);
    expect(journal(head), "the message was journaled with the first write").toEqual([
      "doc.event:updated",
    ]);

    db.prepare("UPDATE documents SET people_resolved_at = updated_at WHERE external_id = ?").run(
      DAY,
    );
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.event:updated", "doc.item:added:m-2"]);
    const payload = itemPayloads(head).get("m-2");
    expect(payload?.metadata).toEqual(TWO);
    expect(payload?.degraded).toBeUndefined();
    expect(await firedOn(2)).toEqual(["m-2"]);
  });

  it("takes the stored day's facts when its newest write has not reached the queue", async () => {
    const materializer = await settled();
    enqueue(send([MORNING], { metadata: ONE }));
    await materializer.drain();
    const head = store.head();

    enqueueMetadata(send([MORNING], { metadata: { ...ONE, topic: "budget" } }));
    const second = send([MORNING, INVOICE], { metadata: TWO });
    await materializer.drain();
    expect(itemPayloads(head).get("m-2")?.metadata).toEqual(TWO);

    // Its own event, arriving late, has nothing more to say about the items.
    const later = store.head();
    enqueue({ ...second, created: false });
    await materializer.drain();
    expect(journal(later)).toEqual(["doc.event:updated"]);
    expect(await firedOn(2)).toEqual(["m-2"]);
  });

  it("announces a live edit queued behind a replayed write that left the words alone", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE], { metadata: TWO }));
    await materializer.drain();
    const head = store.head();

    enqueueMetadata(send([MORNING, INVOICE], { metadata: { ...TWO, topic: "budget" } }), true);
    const edited = { ...INVOICE, words: "The corrected invoice is attached." };
    enqueue({ ...send([MORNING, edited], { metadata: TWO }), created: false });
    await materializer.drain();

    expect(journal(head)).toEqual([
      "doc.event:updated",
      "doc.event:updated",
      "doc.item:edited:m-2",
    ]);
  });

  it("does not announce a replayed edit queued behind a live write that left the words alone", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE], { metadata: TWO }));
    await materializer.drain();
    const head = store.head();

    enqueueMetadata(send([MORNING, INVOICE], { metadata: { ...TWO, topic: "budget" } }));
    const edited = { ...INVOICE, words: "The corrected invoice is attached." };
    enqueue({ ...send([MORNING, edited], { metadata: TWO }), created: false }, undefined, true);
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.event:updated", "doc.event:updated"]);
    expect(store.ledgerItemsOfDocument(send([MORNING, edited]).projection.id)).toHaveLength(2);
  });

  it("does not announce an edit when a replayed and a live write both changed the words", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE], { metadata: TWO }));
    await materializer.drain();
    const head = store.head();

    const replayed = { ...MORNING, words: "Morning everyone" };
    enqueue({ ...send([replayed, INVOICE], { metadata: TWO }), created: false }, undefined, true);
    const edited = { ...INVOICE, words: "The corrected invoice is attached." };
    enqueue({ ...send([replayed, edited], { metadata: TWO }), created: false });
    await materializer.drain();

    // Which write made which edit cannot be told from the stored day.
    expect(journal(head)).toEqual(["doc.event:updated", "doc.event:updated"]);
  });
});

describe("when a stream's items start to count as news", () => {
  /** Written after every stamp and capture time a case uses before it advances the clock. */
  const LATER = message("m-9", "12:30", "Maya Reeves", "Are we still on for tomorrow?");

  function liveSince(stream = ""): number | undefined {
    return store.ledgerStream(SOURCE, stream);
  }

  it("announces nothing an account held when the gateway first heard from it, then what is written after", async () => {
    // A source that reports no phase at all: the first page of a new account,
    // with a message from the last hour in it.
    const materializer = await settled({ unconnected: true });
    const connectedAt = clock;
    enqueue(send([MORNING, INVOICE]));
    enqueue(send([THANKS], { externalId: "ops/2026-03-02" }));

    const first = await materializer.drain();
    expect(first.documents).toBe(2);
    expect(first.items, "a first sync announced what the account already held").toBe(0);
    expect(journal()).toEqual(["doc.event:created", "doc.event:created"]);
    expect(liveSince()).toBe(connectedAt);
    expect(store.ledgerItemsOfDocument(send([MORNING, INVOICE]).projection.id)).toHaveLength(2);

    clock += 45 * 60_000;
    const head = store.head();
    enqueue({ ...send([MORNING, INVOICE, LATER]), created: false });
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-9"]);
    expect(liveSince(), "the instant moved after it was recorded").toBe(connectedAt);
  });

  it("announces a message written after the first contact while later pages still deliver history", async () => {
    const materializer = await settled({ unconnected: true });
    enqueue(send([MORNING]));
    await materializer.drain();
    const head = store.head();

    // The next page: an older day the gateway has not seen, and the first day
    // again with a message written since the account was connected.
    clock += 45 * 60_000;
    enqueue(send([message("y-1", "07:00", "Jamie Lopez", "Early")], { externalId: "ops/earlier" }));
    enqueue({ ...send([MORNING, LATER]), created: false });
    const page = await materializer.drain();

    expect(page.items).toBe(1);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:m-9",
    ]);
  });

  it("announces a message written after the first contact from a source that says it is replaying throughout", async () => {
    // A long history import: every page is captured as a replay.
    const materializer = await settled({ unconnected: true });
    enqueue(send([MORNING, INVOICE]), undefined, true);
    expect((await materializer.drain()).items).toBe(0);
    const head = store.head();

    clock += 45 * 60_000;
    enqueue({ ...send([MORNING, INVOICE, LATER]), created: false }, storedAt(writes), true);
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-9"]);
  });

  it("announces the message a held day gains while its source is replaying", async () => {
    // The first declaration for a day the gateway held arrives during an
    // import, with a message written since the day was last stored.
    const materializer = await settled({ declaresItems: false });
    enqueue(send([MORNING, INVOICE], { undeclared: true }));
    await materializer.drain();
    const heldAt = storedAt(writes);
    const head = store.head();

    const since = { ...THANKS, at: new Date(Date.parse(heldAt) + 1_000).toISOString() };
    enqueue({ ...send([MORNING, INVOICE, since]), created: false }, heldAt, true);
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("takes the first contact from the oldest write a drain holds about the source", async () => {
    const materializer = await settled({ unconnected: true });
    const firstPageAt = clock;
    enqueue(send([MORNING]));
    clock += 5_000;
    enqueue(send([INVOICE], { externalId: "ops/2026-03-02" }));

    await materializer.drain();
    expect(liveSince()).toBe(firstPageAt);
  });

  it("takes, for a source the gateway already held, the last time it stored anything of it before the write being read", async () => {
    // An upgrade: documents stored by a build that kept no ledger, then a new
    // day whose first write declares items.
    const materializer = await settled({ unconnected: true, declaresItems: false });
    enqueue(send([MORNING], { undeclared: true, externalId: "team/2026-03-01" }));
    await materializer.drain();
    const lastHeard = Date.parse(storedAt(writes));
    const head = store.head();

    const before = { ...INVOICE, id: "b-1", at: new Date(lastHeard - 1).toISOString() };
    const after = { ...THANKS, id: "a-1", at: new Date(lastHeard + 1).toISOString() };
    enqueue(send([before, after]));
    await materializer.drain();

    expect(liveSince()).toBe(lastHeard);
    expect(journal(head)).toEqual(["doc.event:created", "doc.item:added:a-1"]);
  });

  it("does not take a write the drain itself holds for the last time the source was heard from", async () => {
    // Two pages reach one drain. The first document read was written twice,
    // and a document of its first page still carries that page's stamp.
    const materializer = await settled({ unconnected: true, declaresItems: false });
    enqueue(send([MORNING], { undeclared: true, externalId: "team/2026-03-01" }));
    await materializer.drain();
    const lastHeard = Date.parse(storedAt(writes));
    const head = store.head();

    const sinceThen = { ...INVOICE, id: "a-1", at: new Date(lastHeard + 500).toISOString() };
    enqueue(send([sinceThen]));
    enqueue(send([THANKS], { externalId: "ops/2026-03-02" }));
    enqueue({ ...send([sinceThen, { ...LATER, id: "a-2" }]), created: false });
    await materializer.drain();

    expect(liveSince()).toBe(lastHeard);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:a-1",
      "doc.item:added:a-2",
    ]);
  });

  it("hears the message that arrives beside a declaration-only re-send of the days already held", async () => {
    // A collector that starts declaring items re-sends what the gateway holds:
    // yesterday unchanged, and today with the message written while it was
    // restarting. Yesterday is read first.
    const materializer = await settled({ unconnected: true, declaresItems: false });
    enqueue(send([MORNING], { undeclared: true, externalId: "team/2026-03-01" }));
    enqueue(send([INVOICE], { undeclared: true }));
    await materializer.drain();
    const lastHeard = storedAt(writes);
    const head = store.head();

    const missed = { ...THANKS, at: new Date(Date.parse(lastHeard) + 30_000).toISOString() };
    enqueueDeclaration(send([MORNING], { externalId: "team/2026-03-01", declarationOnly: true }));
    enqueue({ ...send([INVOICE, missed]), created: false }, lastHeard);
    await materializer.drain();

    expect(liveSince()).toBe(Date.parse(lastHeard));
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("keeps a new phone's first contact apart from what a sibling phone stored", async () => {
    const materializer = await settled({ unconnected: true });
    enqueue(send([MORNING], { stream: "phone-a" }));
    await materializer.drain();
    const firstPhone = liveSince("phone-a");
    expect(firstPhone).toBe(clock);

    // The second phone joins later with its own history, some of it written
    // after the first phone's documents were stored.
    clock += 60 * 60_000;
    const sinceFirstPhone = { ...LATER, id: "p-1" };
    enqueue(send([sinceFirstPhone], { stream: "phone-b" }));
    const joined = await materializer.drain();

    expect(joined.items, "a second phone's history was announced").toBe(0);
    expect(liveSince("phone-b")).toBe(clock);
    expect(liveSince("phone-a")).toBe(firstPhone);
  });

  it("finds a quiet stream's last store behind more sibling documents than the search walks", async () => {
    const materializer = await settled({
      unconnected: true,
      declaresItems: false,
      priorStoreScan: 2,
    });
    enqueue(send([MORNING], { undeclared: true, stream: "phone-a" }));
    const quietSince = Date.parse(storedAt(writes));
    for (const day of ["d1", "d2", "d3"]) {
      enqueue(send([INVOICE], { undeclared: true, stream: "phone-b", externalId: `ops/${day}` }));
    }
    await materializer.drain();
    const head = store.head();

    const before = { ...INVOICE, id: "b-1", at: new Date(quietSince - 1).toISOString() };
    const after = { ...THANKS, id: "a-1", at: new Date(quietSince + 1).toISOString() };
    enqueue(send([before, after], { stream: "phone-a", externalId: "team/next" }));
    await materializer.drain();

    expect(liveSince("phone-a")).toBe(quietSince);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:a-1",
    ]);
  });

  it("says a stream held nothing when the search runs out of documents before its bound", async () => {
    const materializer = await settled({ unconnected: true, priorStoreScan: 2 });
    for (const day of ["d1", "d2", "d3"]) {
      enqueue(send([INVOICE], { stream: "phone-b", externalId: `ops/${day}` }));
    }
    await materializer.drain();

    clock += 60_000;
    enqueue(send([MORNING], { stream: "phone-a" }));
    await materializer.drain();
    expect(liveSince("phone-a")).toBe(clock);
  });

  it("reads the last store of a source from the index that orders its documents by store time", () => {
    const plan = db
      .prepare<[string, string, number], { detail: string }>(
        `EXPLAIN QUERY PLAN ${PRIOR_STORES_SQL}`,
      )
      .all(SOURCE, storedAt(1), 10)
      .map((row) => row.detail)
      .join(" | ");
    expect(plan).toContain("idx_documents_source_id_updated_at");
    expect(plan).not.toContain("TEMP B-TREE");
  });
});

describe("the item budget of one drain", () => {
  it("holds a whole document back rather than journal part of its items", async () => {
    const materializer = await settled({ itemsPerDrain: 4 });
    enqueue(send([MORNING, INVOICE, THANKS]));
    enqueue(
      send(
        [
          message("n-1", "09:10", "Jamie Lopez", "Second room"),
          message("n-2", "09:11", "Maya Reeves", "Hello"),
          message("n-3", "09:12", "Jamie Lopez", "Hi"),
        ],
        { externalId: "ops/2026-03-02" },
      ),
    );

    const first = await materializer.drain();
    expect(first.items).toBe(3);
    expect(first.deferred, "the document over budget was dropped rather than held").toBe(1);
    expect(journal()).toEqual([
      "doc.event:created",
      "doc.item:added:m-1",
      "doc.item:added:m-2",
      "doc.item:added:m-3",
    ]);

    const head = store.head();
    const second = await materializer.drain();
    expect(second.items).toBe(3);
    expect(journal(head)).toEqual([
      "doc.event:created",
      "doc.item:added:n-1",
      "doc.item:added:n-2",
      "doc.item:added:n-3",
    ]);
    expect((await materializer.drain()).items).toBe(0);
  });

  it("still journals a single document larger than the whole budget", async () => {
    const materializer = await settled({ itemsPerDrain: 2 });
    enqueue(send([MORNING, INVOICE, THANKS]));

    expect((await materializer.drain()).items).toBe(3);
  });

  it("does not count an unchanged document against the budget", async () => {
    const materializer = await settled({ itemsPerDrain: 3 });
    const first = send([MORNING, INVOICE, THANKS]);
    enqueue(first);
    await materializer.drain();

    enqueue({ ...first, created: false });
    enqueue(
      send([message("n-1", "09:10", "Jamie Lopez", "Second room")], {
        externalId: "ops/2026-03-02",
      }),
    );
    const result = await materializer.drain();
    expect(result.deferred, "an unchanged day used up the drain's item budget").toBe(0);
    expect(result.items).toBe(1);
  });
});

describe("a document that declares items, deleted", () => {
  it("is journaled deleted, followed by a removal for each item it held", async () => {
    const materializer = await settled();
    const sent = send([MORNING, INVOICE]);
    enqueue(sent);
    await materializer.drain();
    const head = store.head();

    deleteDocumentsByIds(db, [sent.projection.id]);
    const result = await materializer.drain();

    expect(result.deleted).toBe(1);
    expect(result.items).toBe(2);
    expect(journal(head).sort()).toEqual([
      "doc.event:deleted",
      "doc.item:removed:m-1",
      "doc.item:removed:m-2",
    ]);
    expect(journal(head)[0]).toBe("doc.event:deleted");
    expect(store.ledgerItemsOfDocument(sent.projection.id)).toEqual([]);
  });

  it("removes nothing for items that had moved to another document first", async () => {
    const materializer = await settled();
    const first = send([MORNING, INVOICE]);
    enqueue(first);
    await materializer.drain();
    // The source re-cuts the day into a new document and deletes the old one.
    const second = send([MORNING, INVOICE], { externalId: `${DAY}/recut` });
    deleteDocumentsByIds(db, [first.projection.id]);
    enqueue(second);
    const head = store.head();

    await materializer.drain();
    expect(
      journal(head).filter((entry) => entry.startsWith("doc.item")),
      "a move was journaled as a removal or an arrival",
    ).toEqual([]);
    expect(store.ledgerItemsOfDocument(second.projection.id)).toHaveLength(2);
  });

  it("stops the deletion sweep at the item budget and resumes where it stopped", async () => {
    const materializer = await settled({ itemsPerDrain: 3 });
    const a = send([MORNING, INVOICE]);
    const b = send(
      [
        message("n-1", "09:10", "Jamie Lopez", "Second room"),
        message("n-2", "09:11", "Maya Reeves", "Hi"),
      ],
      { externalId: "ops/2026-03-02" },
    );
    enqueue(a);
    await materializer.drain();
    enqueue(b);
    await materializer.drain();
    const head = store.head();

    deleteDocumentsByIds(db, [a.projection.id]);
    deleteDocumentsByIds(db, [b.projection.id]);
    const first = await materializer.drain();
    expect(first.deleted).toBe(1);
    const second = await materializer.drain();
    expect(second.deleted, "the sweep stepped over the deletion it had stopped at").toBe(1);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item:removed"))).toHaveLength(4);
  });
});

describe("items across a gap the queue lost", () => {
  it("announces a message that arrived for a known day while nothing was listening", async () => {
    const before = await settled();
    enqueue(send([MORNING, INVOICE]));
    await before.drain();
    const head = store.head();

    // The gateway is down: the day gains a message and nothing queues it.
    send([MORNING, INVOICE, THANKS]);
    queue = new MaterializerQueue();
    const result = await build().drain();

    expect(result.recovered).toBe(1);
    expect(result.items).toBe(1);
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
  });

  it("announces the messages of a day that began while nothing was listening", async () => {
    const before = await settled();
    enqueue(send([MORNING], { externalId: "team/2026-03-01" }));
    await before.drain();
    const head = store.head();

    send([INVOICE, THANKS]);
    queue = new MaterializerQueue();
    await build().drain();

    // The sweep also re-reads the day journaled last before the gap, which has
    // nothing new to say about its items.
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:m-2",
      "doc.item:added:m-3",
    ]);
  });

  it("announces, for a day held before the gap and never read for items, only what was written after the gap began", async () => {
    // What an upgrade meets: a document stored by a build that kept no ledger,
    // whether or not the journal ever carried an event about it.
    const before = await settled({ declaresItems: false });
    enqueue(send([MORNING, INVOICE], { undeclared: true }));
    await before.drain();
    enqueue(send([MORNING], { undeclared: true, externalId: "team/2026-03-01" }));
    await before.drain();
    const gapBegan = Date.parse(storedAt(writes));
    const head = store.head();
    const held = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
      .get(DAY)!.id;
    expect(store.seenDocuments([held]).size).toBe(1);

    // During the gap the day is re-sent declaring items, with a message it
    // held all along and one written since.
    const during = { ...THANKS, id: "g-1", at: new Date(gapBegan + 60_000).toISOString() };
    send([MORNING, INVOICE, THANKS, during]);
    queue = new MaterializerQueue();
    const result = await build().drain();

    expect(result.items, "an upgrade announced a day's history").toBe(1);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:g-1",
    ]);
    expect(store.ledgerItemsOfDocument(held)).toHaveLength(4);
  });

  it("does not read a held document the journal never carried an event about as a new one", async () => {
    // A document stored before the journal first ran has no event in it. One
    // that changes during a gap is still a document the gateway held.
    const before = await settled();
    const old = send([MORNING, INVOICE], { undeclared: true });
    enqueue(send([MORNING], { externalId: "team/2026-03-01" }));
    await before.drain();
    const head = store.head();
    expect(store.seenDocuments([old.projection.id]).size).toBe(0);

    send([MORNING, INVOICE, THANKS]);
    queue = new MaterializerQueue();
    const result = await build().drain();

    expect(result.items, "messages from before the gap were announced as new").toBe(0);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([]);
    expect(store.ledgerItemsOfDocument(old.projection.id)).toHaveLength(3);
  });

  it("takes an account first heard from during the gap as connected at its first stored write", async () => {
    const before = await settled({ unconnected: true });
    await before.drain();

    // Two pages arrive while nothing is listening: history, then a message
    // written after the first page was stored.
    send([MORNING, INVOICE]);
    const firstStore = Date.parse(storedAt(writes));
    const since = { ...THANKS, id: "g-1", at: new Date(firstStore + 500).toISOString() };
    send([since], { externalId: "ops/2026-03-02" });
    queue = new MaterializerQueue();
    const result = await build({ unconnected: true }).drain();

    expect(result.recovered).toBe(2);
    expect(store.ledgerStream(SOURCE, "")).toBe(firstStore);
    expect(journal().filter((entry) => entry.startsWith("doc.item"))).toEqual([
      "doc.item:added:g-1",
    ]);
  });

  it("stops a recovery page at the item budget and finishes it on the next drain", async () => {
    const before = await settled({ itemsPerDrain: 2 });
    enqueue(send([MORNING], { externalId: "team/2026-03-01" }));
    await before.drain();
    const head = store.head();

    send([INVOICE, THANKS]);
    send(
      [
        message("n-1", "09:10", "Jamie Lopez", "Second room"),
        message("n-2", "09:11", "Maya Reeves", "Hi"),
      ],
      { externalId: "ops/2026-03-02" },
    );
    queue = new MaterializerQueue();
    const recovering = build({ itemsPerDrain: 2 });

    expect((await recovering.drain()).items).toBe(2);
    expect((await recovering.drain()).items, "recovery ended with a document unread").toBe(2);
    expect((await recovering.drain()).items).toBe(0);
    expect(journal(head).filter((entry) => entry.startsWith("doc.item:added"))).toHaveLength(4);
  });
});
