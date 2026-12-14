// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items in the drain: where a document's `doc.item` events sit in the journal
 * beside its own event, and what the drain's bounds and its recovery paths do
 * to them.
 *
 * The ledger's own rules are `item-journal.test.ts`; here it is the plumbing
 * that can lose or repeat a message — a held-back document, a crash between
 * capture and commit, a deletion, a replay captured as one.
 */

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDocItemEvent, type JournalEvent } from "@omnesis/watch";

import { deleteDocumentsByIds, upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { chatDay, type ChatDayMessage } from "../testing/chat-day.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { Materializer } from "./materializer.js";
import { capture, captureDeclaration, MaterializerQueue } from "./queue.js";
import { WatchJournalStore } from "./store.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";
import type { Db } from "../data/types.js";
import type { DocumentProjection, DocumentUpsertedEvent } from "../events.js";

const SOURCE = "synth-chat:team";
const DAY = "team/2026-03-02";

/** A chat source's declaration: day documents that declare their messages. */
const CHAT_PROFILE = {
  documentTypes: ["chat-day"],
  personRoles: [],
  metadataFields: [],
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
  } = {},
): Sent {
  const externalId = options.externalId ?? DAY;
  const existed =
    db.prepare("SELECT 1 FROM documents WHERE external_id = ?").get(externalId) !== undefined;
  const declared = chatDay({
    sourceId: SOURCE,
    externalId,
    messages,
    metadata: { documentType: "chat-day" },
  });
  const { items: _items, ...body } = declared;
  const input = options.undeclared ? body : declared;
  upsertDocuments(db, [input]);
  writes += 1;
  const updatedAt = new Date(Date.parse("2026-03-02T09:00:00.000Z") + writes * 1_000).toISOString();
  db.prepare(
    "UPDATE documents SET updated_at = ?, people_resolved_at = ? WHERE external_id = ?",
  ).run(updatedAt, options.settled === false ? null : updatedAt, externalId);
  const row = db
    .prepare<[string], { id: string; content_hash: string }>(
      "SELECT id, content_hash FROM documents WHERE external_id = ?",
    )
    .get(externalId)!;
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
      metadata: { documentType: "chat-day" },
      sourceCreatedAt: input.sourceCreatedAt,
      sourceUpdatedAt: input.sourceUpdatedAt,
      people: [],
    } as DocumentProjection,
  };
}

/**
 * Put a stored change on the queue as the bus handler would. `heldAt` is when
 * the gateway had last stored the document before this change.
 */
function enqueue(sent: Sent, replaying = false, heldAt?: string): void {
  const event: DocumentUpsertedEvent = {
    before: sent.created
      ? null
      : { ...sent.projection, ...(heldAt === undefined ? {} : { storedAt: heldAt }) },
    after: sent.projection,
    afterContent: "",
    changedFields: sent.created ? [] : ["content"],
    contentChanged: true,
  };
  queue.pushDocument(capture(event, clock, replaying));
}

/** Put a change to a document's item declaration alone on the queue. */
function enqueueDeclaration(sent: Sent, replaying = false): void {
  queue.pushDocument(captureDeclaration({ document: sent.projection }, clock, replaying));
}

function build(overrides: { itemsPerDrain?: number; declaresItems?: boolean } = {}): Materializer {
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
  });
}

/** A materializer past its first-boot bookkeeping, with nothing to recover. */
async function settled(overrides: Parameters<typeof build>[0] = {}): Promise<Materializer> {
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

  it("journals the document and none of its items when it arrived during a replay", async () => {
    const materializer = await settled();
    enqueue(send([MORNING, INVOICE]), true);

    const result = await materializer.drain();
    expect(result.documents).toBe(1);
    expect(result.items).toBe(0);
    expect(journal()).toEqual(["doc.event:created"]);

    // The bootstrap is over; the next message is live.
    const head = store.head();
    enqueue(send([MORNING, INVOICE, THANKS]));
    await materializer.drain();
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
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
    enqueue(sent, false, HELD_BEFORE_THANKS);
    const result = await materializer.drain();

    expect(result.items).toBe(1);
    expect(journal(head)).toEqual(["doc.event:updated", "doc.item:added:m-3"]);
    expect(store.ledgerItemsOfDocument(sent.projection.id)).toHaveLength(3);

    // Sent again, the day has nothing more to say.
    enqueue(send([MORNING, INVOICE, THANKS]), false, HELD_BEFORE_THANKS);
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

  it("announces nothing when the first declaration arrives during a replay", async () => {
    const materializer = await heldDay([MORNING, INVOICE]);
    const head = store.head();

    enqueue(send([MORNING, INVOICE, THANKS]), true, HELD_BEFORE_THANKS);
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.event:updated"]);
  });

  it("measures from before the oldest queued write when a drain reads several at once", async () => {
    const materializer = await heldDay([MORNING]);
    const head = store.head();

    // Two writes before one drain: the invoice, then the thanks. The read
    // happens on the first entry and sees both messages.
    enqueue(send([MORNING, INVOICE]), false, "2026-03-02T08:12:00.000Z");
    enqueue(send([MORNING, INVOICE, THANKS]), false, HELD_BEFORE_THANKS);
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
    enqueue(send([MORNING, INVOICE, THANKS]), false, HELD_BEFORE_THANKS);
    await materializer.drain();

    expect(journal(head)).toEqual(["doc.item:added:m-3", "doc.event:updated"]);
  });

  it("announces nothing when a replayed write is queued beside a live one", async () => {
    const materializer = await heldDay([MORNING]);
    const head = store.head();

    enqueue(send([MORNING, INVOICE]), false, "2026-03-02T08:12:00.000Z");
    enqueue(send([MORNING, INVOICE, THANKS]), true, HELD_BEFORE_THANKS);
    await materializer.drain();

    expect(journal(head).filter((entry) => entry.startsWith("doc.item"))).toEqual([]);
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

  it("records in silence a day the journal already knew but had never read for items", async () => {
    // What an upgrade meets: the journal has carried this document's events,
    // and no build before this one kept a ledger of what is in it.
    const before = await settled();
    const sent = send([MORNING, INVOICE]);
    store.commit({
      events: [],
      seenDocuments: [{ docId: sent.projection.id, eventHash: "earlier" }],
    });
    await before.drain();
    const head = store.head();

    send([MORNING, INVOICE, THANKS]);
    queue = new MaterializerQueue();
    const result = await build().drain();

    expect(result.recovered).toBe(1);
    expect(result.items, "an upgrade announced a day's whole history").toBe(0);
    expect(journal(head)).toEqual(["doc.event:updated"]);
    expect(store.ledgerItemsOfDocument(sent.projection.id)).toHaveLength(3);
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
