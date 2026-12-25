// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the item ledger has to get right.
 *
 * Every failure here is silent on the shipped path. An item announced twice is
 * a watch that fires twice on one message; one announced never is a watch that
 * sleeps through it; a history announced as news is a phone buzzing two
 * hundred times the day a chat is connected. Nothing errors in any of them.
 *
 * Each pass below is one drain: a batch reads documents, its writes are
 * committed with its events, and the events are read back out of the journal —
 * so every one asserted on has been through the journal's own strict parse.
 */

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDocItemEvent, type DocItemEvent } from "@omnesis/watch";

import { deleteDocumentsByIds, upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { chatDay, type ChatDayMessage } from "../testing/chat-day.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import {
  ITEM_NEWS_HORIZON_MS,
  ItemJournalBatch,
  type ItemJournalDocument,
  type ItemJournalMode,
  type ItemJournalOutcome,
} from "./item-journal.js";
import { WatchJournalStore } from "./store.js";
import type { Db } from "../data/types.js";

const SOURCE = "synth-chat:team";
const DAY = "team/2026-03-02";
const NOW = Date.parse("2026-03-02T12:00:00.000Z");

const SELF = "0a1b2c3d-0000-4000-8000-000000000001";
const MAYA = "b3f2a9d4-0000-4000-8000-000000000002";

let db: Db;
let dbPath: string;
let dir: string;
let store: WatchJournalStore;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  dir = mkdtempSync(join(tmpdir(), "omnesis-watch-items-"));
  store = WatchJournalStore.open(join(dir, "watch.db"), null);
});

afterEach(() => {
  store.close();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  rmSync(dir, { recursive: true, force: true });
});

function message(
  id: string,
  time: string,
  name: string | null,
  words: string | null,
  facts?: ChatDayMessage["facts"],
): ChatDayMessage {
  return { id, at: `2026-03-02T${time}:00.000Z`, name, words, ...(facts ? { facts } : {}) };
}

const MORNING = message("m-1", "08:10", "Jamie Lopez", "Morning all");
const INVOICE = message("m-2", "08:16", "Maya Reeves", "The invoice is attached.");
const THANKS = message("m-3", "08:20", "Jamie Lopez", "Thanks, got it");

/** Store a day as the source would send it. */
function send(
  messages: readonly ChatDayMessage[],
  options: {
    externalId?: string;
    sourceId?: string;
    stream?: string;
    part?: { part: number; parts: number };
    /** Send the body with no item declaration at all. */
    undeclared?: boolean;
  } = {},
): void {
  const sourceId = options.sourceId ?? SOURCE;
  const base = options.externalId ?? DAY;
  const externalId =
    options.part && options.part.part > 1 ? `${base}#part-${options.part.part}` : base;
  const { items, ...body } = chatDay({
    sourceId,
    externalId,
    messages,
    ...(options.part ? { continuation: { of: base, ...options.part } } : {}),
  });
  upsertDocuments(
    db,
    [options.undeclared ? body : { ...body, items }],
    options.stream === undefined ? {} : { streams: { [sourceId]: options.stream } },
  );
}

/** The document facts the materializer would hand the batch. */
function facts(externalId = DAY, stream = ""): ItemJournalDocument {
  const row = db
    .prepare<
      [string, string],
      {
        id: string;
        source_id: string;
        stream_id: string;
        provider_id: string;
        title: string;
        content_hash: string;
      }
    >(
      `SELECT id, source_id, stream_id, provider_id, title, content_hash
         FROM documents WHERE external_id = ? AND stream_id = ?`,
    )
    .get(externalId, stream);
  if (!row) throw new Error(`no stored document ${externalId}`);
  return {
    docId: row.id,
    sourceId: row.source_id,
    streamId: row.stream_id,
    providerId: row.provider_id,
    documentType: "chat-day",
    title: row.title,
    contentHash: row.content_hash,
    metadata: { documentType: "chat-day" },
    people: [],
  };
}

/** When the account these tests read was connected, unless one says otherwise. */
const CONNECTED = Date.parse("2026-02-20T09:00:00.000Z");

const LIVE: ItemJournalMode = {
  created: false,
  replaying: false,
  capturedAtMs: NOW,
  declaresItems: true,
  bodyHeldAtMs: null,
  liveSince: () => CONNECTED,
};
const CREATED: ItemJournalMode = { ...LIVE, created: true };
/** A reading that must find the stream's live-since instant already recorded. */
const KNOWN_STREAM: Pick<ItemJournalMode, "liveSince"> = {
  liveSince: () => {
    throw new Error("the ledger asked again when a stream it knows went live");
  },
};

interface Pass {
  readonly events: DocItemEvent[];
  readonly silent: number;
  /** `change:id` per event, in journal order. */
  readonly changes: string[];
}

/** One drain: read, commit, and read the events back out of the journal. */
function pass(run: (batch: ItemJournalBatch) => ItemJournalOutcome[]): Pass {
  const batch = new ItemJournalBatch(db, store, () => NOW);
  const outcomes = run(batch);
  const written = outcomes.flatMap((outcome) => outcome.events);
  const head = store.head();
  store.commit({ events: written, ...batch.writes() });
  const journaled = store.read(head, 10_000);
  expect(journaled.length, "the journal refused an event the ledger wrote").toBe(written.length);
  const events = journaled.map((event) => {
    if (event.kind !== "doc.item") throw new Error(`unexpected ${event.kind}`);
    const parsed = parseDocItemEvent(event.payload);
    if (!parsed) throw new Error("a journaled doc.item payload did not parse");
    expect(event.occurredAt, "an item event did not happen when its item did").toBe(parsed.item.at);
    return parsed;
  });
  return {
    events,
    silent: outcomes.reduce((sum, outcome) => sum + outcome.silent, 0),
    changes: events.map((event) => `${event.item.change}:${event.item.id}`),
  };
}

/** Read one stored day in a drain of its own. */
function read(mode: ItemJournalMode = LIVE, externalId = DAY, stream = ""): Pass {
  return pass((batch) => [batch.readDocument(facts(externalId, stream), mode)]);
}

function ledgerDocOf(itemId: string, stream = "", sourceId = SOURCE): string | undefined {
  return [...store.ledgerItems(sourceId, stream, [itemId]).values()][0]?.docId;
}

describe("a day of a chat, read as it grows", () => {
  it("announces each message of a new day once, with what the journal promises of it", () => {
    send([MORNING, INVOICE]);
    const first = read(CREATED);

    expect(first.changes).toEqual(["added:m-1", "added:m-2"]);
    const [, invoice] = first.events;
    expect(invoice).toMatchObject({
      docId: facts().docId,
      sourceId: SOURCE,
      providerId: "synth-chat",
      documentType: "chat-day",
      title: DAY,
      people: [],
      item: {
        id: "m-2",
        at: "2026-03-02T08:16:00.000Z",
        change: "added",
        author: { personId: null, isSelf: false, name: "Maya Reeves", kind: "person" },
        flags: [],
        hasText: true,
      },
    });
    expect(invoice!.item.fingerprint).toMatch(/\S/);
    expect(invoice!.item.parent).toBeUndefined();
    expect(invoice!.degraded).toBeUndefined();
  });

  it("says nothing when the day is read again unchanged, and examines nothing to learn that", () => {
    send([MORNING, INVOICE]);
    read(CREATED);

    const batch = new ItemJournalBatch(db, store, () => NOW);
    expect(batch.cost(facts().docId), "an unchanged day was priced as work").toBe(0);
    const again = batch.readDocument(facts(), LIVE);
    expect(again.events).toEqual([]);
    expect(batch.spent).toBe(0);
    expect(batch.dirty, "an unchanged day left something to commit").toBe(false);
  });

  it("announces only the message that arrived, however many the day re-sends", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE, THANKS]);

    expect(read().changes).toEqual(["added:m-3"]);
    expect(read().changes, "the same arrival was announced twice").toEqual([]);
  });

  it("announces two messages of one day as two events", () => {
    send([MORNING]);
    read(CREATED);
    send([MORNING, INVOICE]);
    const second = read();
    send([MORNING, INVOICE, THANKS]);
    const third = read();

    expect([...second.changes, ...third.changes]).toEqual(["added:m-2", "added:m-3"]);
  });

  it("announces an edit when the words change, carrying the new fingerprint", () => {
    send([MORNING, INVOICE]);
    const before = read(CREATED).events[1]!.item.fingerprint;
    send([MORNING, { ...INVOICE, words: "The corrected invoice is attached." }]);

    const edited = read();
    expect(edited.changes).toEqual(["edited:m-2"]);
    expect(edited.events[0]!.item.fingerprint).not.toBe(before);
    expect(read().changes).toEqual([]);
  });

  it("records a change that is not to anyone's words without announcing it", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    // A reaction lands on the message: its flags move, its words do not.
    send([MORNING, { ...INVOICE, facts: { flags: ["edited"] } }]);

    const reread = read();
    expect(reread.changes).toEqual([]);
    expect(store.ledgerDocument(facts().docId), "the new declaration was not recorded").toBe(
      db
        .prepare<[string], { items_hash: string }>(
          "SELECT items_hash FROM document_item_layouts WHERE document_id = ?",
        )
        .get(facts().docId)!.items_hash,
    );
  });

  it("announces a removal, naming the item and nothing else about it", () => {
    send([MORNING, INVOICE]);
    const fingerprint = read(CREATED).events[1]!.item.fingerprint;
    send([MORNING]);

    const removed = read();
    expect(removed.changes).toEqual(["removed:m-2"]);
    expect(removed.events[0]!.item).toEqual({
      id: "m-2",
      at: "2026-03-02T08:16:00.000Z",
      change: "removed",
      author: null,
      flags: [],
      fingerprint,
      hasText: false,
    });
    expect(store.ledgerItems(SOURCE, "", ["m-2"]).size, "a removed item stayed in the ledger").toBe(
      0,
    );
    expect(read().changes).toEqual([]);
  });

  it("announces a message written again after it was removed", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING]);
    read();
    send([MORNING, INVOICE]);

    expect(read().changes).toEqual(["added:m-2"]);
  });

  it("carries ids, names and words that need care in any encoding", () => {
    const odd = message("chat+g.us:3EB0/1?x=#y", "08:30", "真由 Reeves 🎧", "請款單 👩‍👩‍👧 שלום");
    send([MORNING, odd]);

    const first = read(CREATED);
    expect(first.events[1]!.item).toMatchObject({
      id: "chat+g.us:3EB0/1?x=#y",
      author: { name: "真由 Reeves 🎧" },
      hasText: true,
    });
  });

  it("says an item without words of its own has none", () => {
    send([MORNING, message("m-join", "08:12", null, null)]);

    const joined = read(CREATED).events[1]!;
    expect(joined.item).toMatchObject({ id: "m-join", author: null, hasText: false });
  });

  it("finds nothing new in a second reading of one document within a drain", () => {
    send([MORNING, INVOICE]);
    const once = pass((batch) => [
      batch.readDocument(facts(), CREATED),
      batch.readDocument(facts(), LIVE),
    ]);

    expect(once.changes).toEqual(["added:m-1", "added:m-2"]);
  });
});

describe("an item that moves between the parts of a split day", () => {
  function split(first: readonly ChatDayMessage[], second: readonly ChatDayMessage[]): void {
    send(first, { part: { part: 1, parts: 2 } });
    send(second, { part: { part: 2, parts: 2 } });
  }
  const PART_2 = `${DAY}#part-2`;

  it("is neither removed nor added, whichever part is read first", () => {
    for (const order of [
      [DAY, PART_2],
      [PART_2, DAY],
    ]) {
      split([MORNING, INVOICE], [THANKS]);
      pass((batch) => [
        batch.readDocument(facts(DAY), CREATED),
        batch.readDocument(facts(PART_2), CREATED),
      ]);
      // The day grows and the source re-cuts it: the invoice moves to part 2.
      split([MORNING], [INVOICE, THANKS]);

      const recut = pass((batch) => order.map((id) => batch.readDocument(facts(id), LIVE)));
      expect(recut.changes, `read ${order.join(" then ")}`).toEqual([]);
      expect(ledgerDocOf("m-2"), "the ledger lost track of where the item sits").toBe(
        facts(PART_2).docId,
      );
      expect(read(LIVE, DAY).changes).toEqual([]);
      expect(read(LIVE, PART_2).changes).toEqual([]);

      const parts = [ghost(DAY), ghost(PART_2)];
      deleteDocumentsByIds(
        db,
        parts.map((part) => part.docId),
      );
      const cleared = pass((batch) => parts.map((part) => batch.removeDocument(part)));
      expect(cleared.changes.sort()).toEqual(["removed:m-1", "removed:m-2", "removed:m-3"]);
    }
  });

  it("is silent when the two parts are read in different drains", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    split([MORNING], [INVOICE, THANKS]);

    expect(read(LIVE, DAY).changes, "the part it left reported it removed").toEqual([]);
    expect(read(LIVE, PART_2).changes, "the part it joined reported it added").toEqual([]);
  });

  it("is announced edited once when its words changed on the way", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    split([MORNING], [{ ...INVOICE, words: "The corrected invoice is attached." }, THANKS]);

    const changes = [...read(LIVE, DAY).changes, ...read(LIVE, PART_2).changes];
    expect(changes).toEqual(["edited:m-2"]);
  });

  it("stays put when the part that held it is deleted after it moved", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    // The day shrinks back to one part holding everything; part 2 is deleted.
    const second = ghost(PART_2);
    send([MORNING, INVOICE, THANKS], { part: { part: 1, parts: 1 } });
    deleteDocumentsByIds(db, [second.docId]);

    const gone = pass((batch) => [batch.removeDocument(second)]);
    expect(gone.changes, "an item the day still holds was reported removed").toEqual([]);
    expect(ledgerDocOf("m-3")).toBe(facts(DAY).docId);
    expect(read(LIVE, DAY).changes).toEqual([]);
  });

  it("stays in its part when a member that neither splits nor declares re-sends the whole", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    // The whole arrives as one document with no continuation and no item
    // declaration: it cannot say the day shrank, so part 2 stays stored.
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    expect(
      db.prepare("SELECT 1 FROM documents WHERE id = ?").get(facts(PART_2).docId),
    ).toBeDefined();

    const quiet = pass((batch) => [
      batch.readDocument(facts(DAY), LIVE),
      batch.readDocument(facts(PART_2), LIVE),
    ]);
    expect(quiet.changes).toEqual([]);
    expect(ledgerDocOf("m-3")).toBe(facts(PART_2).docId);
  });

  it("is kept by the first part when a member that does not declare items re-sends the whole", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    // The whole arrives declared part 1 of 1 with no item declaration, which
    // deletes part 2.
    const second = ghost(PART_2);
    send([MORNING, INVOICE, THANKS], WHOLE_UNDECLARED);
    expect(
      db.prepare("SELECT 1 FROM documents WHERE id = ?").get(second.docId),
      "the write left the later part stored",
    ).toBeUndefined();

    const merged = pass((batch) => [
      batch.readDocument(facts(DAY), LIVE),
      batch.removeDocument(second),
    ]);
    expect(merged.changes, "an item the whole still holds was reported removed").toEqual([]);
    expect(ledgerDocOf("m-3")).toBe(facts(DAY).docId);

    // The splitting member declares again, with one message more.
    const LATER = message("m-4", "08:40", "Maya Reeves", "Second copy sent.");
    split([MORNING, INVOICE], [THANKS, LATER]);
    const declared = pass((batch) => [
      batch.readDocument(facts(DAY), LIVE),
      batch.readDocument(facts(PART_2), CREATED),
    ]);
    expect(declared.changes).toEqual(["added:m-4"]);
    expect(ledgerDocOf("m-3")).toBe(facts(PART_2).docId);
  });

  it("is removed with the first part when the undeclared whole is deleted", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    const second = ghost(PART_2);
    send([MORNING, INVOICE, THANKS], WHOLE_UNDECLARED);
    pass((batch) => [batch.removeDocument(second)]);

    const first = ghost(DAY);
    deleteDocumentsByIds(db, [first.docId]);
    const gone = pass((batch) => [batch.removeDocument(first)]);
    expect(gone.changes.sort()).toEqual(["removed:m-1", "removed:m-2", "removed:m-3"]);
  });

  it("is removed when the declaration that returns to the whole leaves it out", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    const second = ghost(PART_2);
    send([MORNING, INVOICE, THANKS], WHOLE_UNDECLARED);
    pass((batch) => [batch.removeDocument(second)]);

    send([MORNING, INVOICE]);
    expect(read(LIVE, DAY).changes).toEqual(["removed:m-3"]);
  });

  it("goes with a later part deleted while the first part still declares its own items", () => {
    split([MORNING, INVOICE], [THANKS]);
    read(CREATED, DAY);
    read(CREATED, PART_2);
    const second = ghost(PART_2);
    send([MORNING, INVOICE], { part: { part: 1, parts: 1 } });

    const gone = pass((batch) => [batch.removeDocument(second)]);
    expect(gone.changes).toEqual(["removed:m-3"]);
  });

  /** The whole sent as one document declared part 1 of 1, with no item declaration. */
  const WHOLE_UNDECLARED = { undeclared: true, part: { part: 1, parts: 1 } } as const;

  /** A document's facts captured before it is deleted, as a deletion record keeps them. */
  function ghost(externalId: string): ItemJournalDocument {
    return { ...facts(externalId), streamId: "" };
  }
});

describe("a document that is deleted", () => {
  it("takes its items with it, one removal each", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    const document = facts();
    deleteDocumentsByIds(db, [document.docId]);

    const gone = pass((batch) => [batch.removeDocument(document)]);
    expect(gone.changes.sort()).toEqual(["removed:m-1", "removed:m-2"]);
    expect(store.ledgerDocument(document.docId)).toBeUndefined();
    expect(store.ledgerItemsOfDocument(document.docId)).toEqual([]);
    expect(pass((batch) => [batch.removeDocument(document)]).changes).toEqual([]);
  });

  it("re-points the items another document holds and removes the rest, in ledger order, however many it held", () => {
    // A source re-cuts a long day into a conversation that holds every other
    // message, and the day's deletion is swept before the conversation is
    // read: more items than one read of where items sit asks for.
    const ids = Array.from({ length: 5_004 }, (_, n) => `m-${String(n).padStart(5, "0")}`);
    const all = ids.map((id, n) => ({
      ...message(id, "08:00", "Maya Reeves", `Invented message ${n}`),
      // History from before the account was connected, so the first reading
      // records it in silence and only the removals are journaled.
      at: new Date(Date.parse("2026-02-10T08:00:00.000Z") + n * 1_000).toISOString(),
    }));
    send(all);
    expect(read(CREATED).changes).toEqual([]);
    const day = facts();
    const kept = all.filter((_, n) => n % 2 === 1);
    send(kept, { externalId: "team/conversation" });
    const conversation = facts("team/conversation").docId;
    deleteDocumentsByIds(db, [day.docId]);

    const gone = pass((batch) => [batch.removeDocument(day)]);
    expect(gone.changes).toEqual(ids.filter((_, n) => n % 2 === 0).map((id) => `removed:${id}`));
    expect(store.ledgerItemsOfDocument(day.docId)).toEqual([]);
    expect(store.ledgerItemsOfDocument(conversation).map((row) => row.itemId)).toEqual(
      kept.map((item) => item.id),
    );
    expect(read(LIVE, "team/conversation").changes, "a moved item was announced").toEqual([]);
  });

  it("says nothing for a document the ledger never read", () => {
    send([MORNING]);
    const document = facts();
    deleteDocumentsByIds(db, [document.docId]);

    const batch = new ItemJournalBatch(db, store, () => NOW);
    expect(batch.removeDocument(document).events).toEqual([]);
    expect(batch.dirty).toBe(false);
  });
});

describe("a body that arrives with no item declaration", () => {
  const LATER = message("m-4", "08:40", "Maya Reeves", "Second copy sent.");

  function layoutOf(docId: string): unknown {
    return db.prepare("SELECT 1 FROM document_item_layouts WHERE document_id = ?").get(docId);
  }

  it("is no statement: the ledger keeps its items and journals nothing", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    expect(layoutOf(facts().docId), "storage kept positions for a body it no longer has").toBe(
      undefined,
    );

    const batch = new ItemJournalBatch(db, store, () => NOW);
    expect(batch.cost(facts().docId), "an undeclared body was priced as work").toBe(0);
    expect(batch.readDocument(facts(), LIVE)).toEqual({ events: [], silent: 0 });
    const writes = batch.writes();
    expect(writes.ledgerItems, "the ledger was written for a body that said nothing").toEqual([]);
    expect(writes.forgottenLedgerItems).toEqual([]);
    expect(writes.ledgerDocuments.size).toBe(0);
    expect(store.ledgerItemsOfDocument(facts().docId).map((row) => row.itemId)).toEqual([
      "m-1",
      "m-2",
    ]);
  });

  it("is a statement about its producer: the plain write is recorded for its stream", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    expect(store.itemProducers(facts().sourceId)).toEqual({
      declared: true,
      streams: [
        {
          sourceId: facts().sourceId,
          streamId: facts().streamId,
          lastDeclaredMs: NOW,
          lastPlainMs: null,
        },
      ],
    });
    send([MORNING, INVOICE, THANKS], { undeclared: true });

    const batch = new ItemJournalBatch(db, store, () => NOW);
    batch.readDocument(facts(), { ...LIVE, capturedAtMs: NOW + 60_000 });
    expect(batch.writes().streamWrites).toEqual([
      {
        sourceId: facts().sourceId,
        streamId: facts().streamId,
        lastDeclaredMs: null,
        lastPlainMs: NOW + 60_000,
      },
    ]);
    store.commit({ events: [], ...batch.writes() });
    expect(store.itemProducers(facts().sourceId).streams).toEqual([
      {
        sourceId: facts().sourceId,
        streamId: facts().streamId,
        lastDeclaredMs: NOW,
        lastPlainMs: NOW + 60_000,
      },
    ]);

    // An earlier plain write recorded later never moves the instant back.
    const late = new ItemJournalBatch(db, store, () => NOW);
    late.readDocument(facts(), { ...LIVE, capturedAtMs: NOW - 60_000 });
    store.commit({ events: [], ...late.writes() });
    expect(store.itemProducers(facts().sourceId).streams[0]?.lastPlainMs).toBe(NOW + 60_000);
  });

  it("says nothing about the producer of a source whose profile declares no items", () => {
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    const batch = new ItemJournalBatch(db, store, () => NOW);
    batch.readDocument(facts(), { ...CREATED, declaresItems: false });
    expect(batch.writes().streamWrites).toEqual([]);
  });

  it("announces each message once when the declaration returns", () => {
    send([MORNING, INVOICE]);
    expect(read(CREATED).changes).toEqual(["added:m-1", "added:m-2"]);
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    expect(read().changes).toEqual([]);

    send([MORNING, INVOICE, THANKS]);
    expect(read().changes, "only the message the gap hid is news").toEqual(["added:m-3"]);

    send([MORNING, INVOICE, THANKS, LATER], { undeclared: true });
    expect(read().changes).toEqual([]);
    send([MORNING, INVOICE, THANKS, LATER]);
    expect(read().changes).toEqual(["added:m-4"]);
  });

  it("says nothing when the declaration returns unchanged", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    read();
    send([MORNING, INVOICE]);

    expect(read()).toEqual({ events: [], silent: 0, changes: [] });
  });

  it("announces an edit made while there was no declaration, once it returns", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    const corrected = { ...INVOICE, words: "The corrected invoice is attached." };
    send([MORNING, corrected], { undeclared: true });
    expect(read().changes).toEqual([]);

    send([MORNING, corrected]);
    expect(read().changes).toEqual(["edited:m-2"]);
  });

  it("removes an item only when the declaration that returns leaves it out", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING], { undeclared: true });
    expect(read().changes, "a body with no declaration was read as a removal").toEqual([]);

    send([MORNING]);
    expect(read().changes).toEqual(["removed:m-2"]);
  });

  it("removes every item when an empty declaration arrives", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([]);

    expect(read().changes.sort()).toEqual(["removed:m-1", "removed:m-2"]);
  });

  it("removes the items of an undeclared document when it is deleted", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    read();
    const document = facts();
    deleteDocumentsByIds(db, [document.docId]);

    const gone = pass((batch) => [batch.removeDocument(document)]);
    expect(gone.changes.sort()).toEqual(["removed:m-1", "removed:m-2"]);
  });

  it("keeps the news horizon when the declaration returns", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE, THANKS], { undeclared: true });
    read();
    send([MORNING, INVOICE, THANKS]);

    expect(
      read({ ...LIVE, capturedAtMs: Date.parse(THANKS.at) + ITEM_NEWS_HORIZON_MS + 1 }),
    ).toMatchObject({ changes: [], silent: 1 });
  });
});

describe("two phones holding an item with the same id", () => {
  it("keeps each stream's item its own", () => {
    send([MORNING], { stream: "phone-a" });
    send([MORNING, INVOICE], { stream: "phone-b" });

    const first = read(CREATED, DAY, "phone-a");
    expect(first.changes).toEqual(["added:m-1"]);
    const second = read(CREATED, DAY, "phone-b");
    expect(second.changes, "the second phone's copy was taken for the first's").toEqual([
      "added:m-1",
      "added:m-2",
    ]);
    // Each event names its stream, which is what tells a watch the two apart.
    expect(first.events.map((event) => event.streamId)).toEqual(["phone-a"]);
    expect(second.events.map((event) => event.streamId)).toEqual(["phone-b", "phone-b"]);
    expect(ledgerDocOf("m-1", "phone-a")).toBe(facts(DAY, "phone-a").docId);
    expect(ledgerDocOf("m-1", "phone-b")).toBe(facts(DAY, "phone-b").docId);
  });

  it("names no stream on an item of a source that has one", () => {
    send([MORNING]);
    expect(read(CREATED).events[0]).not.toHaveProperty("streamId");
  });

  it("removes from one stream without touching the other", () => {
    send([MORNING], { stream: "phone-a" });
    send([MORNING], { stream: "phone-b" });
    read(CREATED, DAY, "phone-a");
    read(CREATED, DAY, "phone-b");
    send([INVOICE], { stream: "phone-a" });

    expect(
      read(LIVE, DAY, "phone-a").changes.sort(),
      "the other phone's copy was taken for a move",
    ).toEqual(["added:m-2", "removed:m-1"]);
    expect(ledgerDocOf("m-1", "phone-b")).toBe(facts(DAY, "phone-b").docId);
    expect(read(LIVE, DAY, "phone-b").changes).toEqual([]);
  });

  it("keeps two sources apart the same way", () => {
    send([MORNING]);
    send([MORNING], { sourceId: "synth-chat:family" });
    read(CREATED);

    const family = pass((batch) => [
      batch.readDocument(
        {
          ...facts(),
          ...sourceFacts("synth-chat:family"),
        },
        CREATED,
      ),
    ]);
    expect(family.changes).toEqual(["added:m-1"]);
  });

  function sourceFacts(sourceId: string): Pick<ItemJournalDocument, "docId" | "sourceId"> {
    const row = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE source_id = ?")
      .get(sourceId)!;
    return { docId: row.id, sourceId };
  }
});

describe("history that is not news", () => {
  it("records what an account held when it was connected in silence, then announces what is written after", () => {
    // The first page of a new account, whatever phase its source reports:
    // every message in it was written before the gateway first heard from it.
    const connected = Date.parse("2026-03-02T08:18:00.000Z");
    send([MORNING, INVOICE]);
    const first = read({ ...CREATED, liveSince: () => connected });
    expect(first.changes, "a first sync announced its history").toEqual([]);
    expect(first.silent).toBe(2);
    expect(ledgerDocOf("m-2")).toBe(facts().docId);
    expect(store.ledgerStream(SOURCE, "")).toBe(connected);

    send([MORNING, INVOICE, THANKS]);
    expect(read({ ...LIVE, ...KNOWN_STREAM }).changes).toEqual(["added:m-3"]);
  });

  it("announces a message written after the account was connected that arrives among its history", () => {
    // A long history import is still running when someone writes: the page
    // that carries the message carries older ones the ledger never held too.
    const connected = Date.parse("2026-03-02T08:18:00.000Z");
    send([MORNING]);
    read({ ...CREATED, liveSince: () => connected });

    send([MORNING, INVOICE, THANKS]);
    const page = read({ ...LIVE, ...KNOWN_STREAM });
    expect(page.changes).toEqual(["added:m-3"]);
    expect(page.silent, "the older message was not recorded").toBe(1);

    // A day the import reaches later, new to the gateway and older than the
    // connection, is history whole.
    send([message("m-0", "07:00", "Maya Reeves", "Early start")], { externalId: "team/earlier" });
    const earlier = read({ ...CREATED, ...KNOWN_STREAM }, "team/earlier");
    expect(earlier.changes).toEqual([]);
    expect(earlier.silent).toBe(1);
  });

  it("takes a message written at the very instant the stream went live as history, and one a millisecond later as news", () => {
    send([MORNING, INVOICE]);
    const first = read({ ...CREATED, liveSince: () => Date.parse(MORNING.at) });
    expect(first.changes).toEqual(["added:m-2"]);
    expect(first.silent).toBe(1);
  });

  it("records when a stream went live once, and never moves it", () => {
    const connected = Date.parse("2026-03-02T08:12:00.000Z");
    send([MORNING]);
    read({ ...CREATED, liveSince: () => connected });

    // A later reading that would answer differently is not asked.
    send([MORNING, INVOICE]);
    expect(read({ ...LIVE, liveSince: () => NOW }).changes).toEqual(["added:m-2"]);
    expect(store.ledgerStream(SOURCE, "")).toBe(connected);
  });

  it("does not ask when a stream went live for a document that declares nothing or has not changed", () => {
    send([MORNING], { undeclared: true });
    expect(read({ ...CREATED, ...KNOWN_STREAM }).changes).toEqual([]);
    expect(store.ledgerStream(SOURCE, "")).toBeUndefined();

    send([MORNING]);
    read(LIVE);
    send([MORNING]);
    expect(read({ ...LIVE, ...KNOWN_STREAM }).changes).toEqual([]);
  });

  it("keeps one live-since instant per device stream", () => {
    const early = Date.parse("2026-03-02T08:00:00.000Z");
    const late = Date.parse("2026-03-02T08:18:00.000Z");
    send([MORNING, INVOICE], { stream: "phone-a" });
    send([MORNING, INVOICE], { stream: "phone-b" });

    const both = pass((batch) => [
      batch.readDocument(facts(DAY, "phone-a"), { ...CREATED, liveSince: () => early }),
      batch.readDocument(facts(DAY, "phone-b"), { ...CREATED, liveSince: () => late }),
    ]);
    expect(both.changes).toEqual(["added:m-1", "added:m-2"]);
    expect(both.silent).toBe(2);
    expect(store.ledgerStream(SOURCE, "phone-a")).toBe(early);
    expect(store.ledgerStream(SOURCE, "phone-b")).toBe(late);
  });

  it("asks once for a stream read twice in one drain", () => {
    let asked = 0;
    const mode: ItemJournalMode = {
      ...CREATED,
      liveSince: () => {
        asked += 1;
        return Date.parse(MORNING.at);
      },
    };
    send([MORNING]);
    send([INVOICE], { externalId: "team/other" });
    const drain = pass((batch) => [
      batch.readDocument(facts(), mode),
      batch.readDocument(facts("team/other"), mode),
    ]);
    expect(asked).toBe(1);
    expect(drain.changes).toEqual(["added:m-2"]);
  });

  it("announces nothing when an account is removed and added back, or resynced from scratch", () => {
    // Removing a source deletes its documents and records no deletion, so the
    // ledger keeps its items and the instant the stream went live.
    const connected = Date.parse("2026-03-02T08:12:00.000Z");
    send([MORNING, INVOICE]);
    read({ ...CREATED, liveSince: () => connected });
    const before = facts().docId;
    db.prepare("DELETE FROM documents WHERE source_id = ?").run(SOURCE);

    // The account returns with everything it had, a message from before it
    // was first connected that the gateway never held, and one written since.
    const unseen = message("m-0", "08:05", "Maya Reeves", "Is anyone in yet?");
    send([unseen, MORNING, INVOICE, THANKS]);
    expect(facts().docId).not.toBe(before);
    const returned = read({ ...CREATED, ...KNOWN_STREAM });
    expect(returned.changes).toEqual(["added:m-3"]);
    expect(returned.silent).toBe(1);
    expect(ledgerDocOf("m-2")).toBe(facts().docId);
  });

  it("announces an edit to a message from before the stream went live", () => {
    send([MORNING, INVOICE]);
    read({ ...CREATED, liveSince: () => NOW });
    send([MORNING, { ...INVOICE, words: "The corrected invoice is attached." }]);

    const edited = read({ ...LIVE, ...KNOWN_STREAM });
    expect(edited.changes).toEqual(["edited:m-2"]);
  });

  it("records an edit found during a replay in silence", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, { ...INVOICE, words: "The corrected invoice is attached." }]);

    const replayed = read({ ...LIVE, replaying: true });
    expect(replayed.changes).toEqual([]);
    expect(replayed.silent).toBe(1);
    expect(read().changes, "the silent edit was announced by the next reading").toEqual([]);
  });

  it("announces a message written since the stream went live that a replay delivers", () => {
    // A live message is never history, whatever the source says it is doing.
    send([MORNING]);
    read(CREATED);
    send([MORNING, INVOICE]);

    expect(read({ ...LIVE, replaying: true }).changes).toEqual(["added:m-2"]);
  });

  it("says nothing when a resync re-sends a day unchanged", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    send([MORNING, INVOICE]);

    const resynced = read({ ...LIVE, replaying: true });
    expect(resynced.changes).toEqual([]);
    expect(resynced.silent).toBe(0);
  });

  it("announces the removal of a message from before the stream went live, so state kept about it can go", () => {
    send([MORNING, INVOICE]);
    read({ ...CREATED, liveSince: () => NOW });
    send([MORNING]);

    expect(read().changes).toEqual(["removed:m-2"]);
  });

  it("records a document the gateway already held, read for items for the first time, in silence", () => {
    // The gateway upgrades, or the source starts declaring items over a body
    // it had already sent: the document is not new, and nor is anything in it.
    send([MORNING, INVOICE]);
    const first = read(LIVE);
    expect(first.changes, "an upgrade announced what was already there").toEqual([]);
    expect(first.silent).toBe(2);

    send([MORNING, INVOICE, THANKS]);
    expect(read().changes).toEqual(["added:m-3"]);
  });

  it("announces, on the first reading of a held document, only what was written after the body it held", () => {
    // Upgrade day: the gateway held the day up to the invoice, stored between
    // the invoice and the thanks, and the write that first declares its items
    // is the one that adds the thanks.
    send([MORNING, INVOICE, THANKS]);
    const heldAt = Date.parse("2026-03-02T08:18:00.000Z");

    const first = read({ ...LIVE, bodyHeldAtMs: heldAt });
    expect(first.changes).toEqual(["added:m-3"]);
    expect(first.silent, "the messages already held were not recorded").toBe(2);
    expect(ledgerDocOf("m-1")).toBe(facts().docId);

    send([MORNING, INVOICE, THANKS]);
    expect(read().changes, "a message was announced a second time").toEqual([]);
  });

  it("takes an item written at the very instant the body was stored as held", () => {
    send([MORNING, INVOICE]);
    const first = read({ ...LIVE, bodyHeldAtMs: Date.parse(INVOICE.at) });
    expect(first.changes).toEqual([]);
    expect(first.silent).toBe(2);
  });

  it("announces an item one millisecond after the body was stored", () => {
    send([MORNING, INVOICE]);
    const first = read({ ...LIVE, bodyHeldAtMs: Date.parse(INVOICE.at) - 1 });
    expect(first.changes).toEqual(["added:m-2"]);
    expect(first.silent).toBe(1);
  });

  it("announces, on the first reading of a held document, only what is later than both the held body and the stream going live", () => {
    send([MORNING, INVOICE, THANKS]);
    const afterMorning = Date.parse("2026-03-02T08:12:00.000Z");
    const afterInvoice = Date.parse("2026-03-02T08:18:00.000Z");

    const first = read({ ...LIVE, bodyHeldAtMs: afterMorning, liveSince: () => afterInvoice });
    expect(first.changes).toEqual(["added:m-3"]);
    expect(first.silent).toBe(2);
  });

  it("applies the held body's instant when the stream went live before it", () => {
    send([MORNING, INVOICE, THANKS]);
    const afterMorning = Date.parse("2026-03-02T08:12:00.000Z");
    const afterInvoice = Date.parse("2026-03-02T08:18:00.000Z");

    const first = read({ ...LIVE, bodyHeldAtMs: afterInvoice, liveSince: () => afterMorning });
    expect(first.changes).toEqual(["added:m-3"]);
    expect(first.silent).toBe(2);
  });

  it("keeps the news horizon on a first reading", () => {
    const old = {
      ...MORNING,
      id: "m-old",
      at: new Date(NOW - ITEM_NEWS_HORIZON_MS - 60_000).toISOString(),
    };
    send([old, INVOICE]);
    const first = read({ ...LIVE, bodyHeldAtMs: 0 });
    expect(first.changes).toEqual(["added:m-2"]);
    expect(first.silent).toBe(1);
  });

  it("reads when the body was held only on a first reading", () => {
    // A document the ledger has read is compared item by item: a message older
    // than the previous store that the ledger never held is still new.
    send([MORNING]);
    read(CREATED);
    send([MORNING, INVOICE]);
    expect(read({ ...LIVE, bodyHeldAtMs: NOW }).changes).toEqual(["added:m-2"]);

    // And a new document is news whole.
    send([THANKS], { externalId: "team/next" });
    expect(read({ ...CREATED, bodyHeldAtMs: NOW }, "team/next").changes).toEqual(["added:m-3"]);
  });

  it("does not announce an item older than the news horizon, however it arrived", () => {
    const old = {
      ...MORNING,
      id: "m-old",
      at: new Date(NOW - ITEM_NEWS_HORIZON_MS - 60_000).toISOString(),
    };
    const recent = {
      ...INVOICE,
      id: "m-recent",
      at: new Date(NOW - ITEM_NEWS_HORIZON_MS + 60_000).toISOString(),
    };
    send([old, recent]);

    const first = read(CREATED);
    expect(first.changes).toEqual(["added:m-recent"]);
    expect(first.silent).toBe(1);
    expect(ledgerDocOf("m-old"), "an item too old to announce was not recorded").toBe(
      facts().docId,
    );
  });

  it("measures the horizon from when the change was captured, not from when it was drained", () => {
    send([MORNING]);
    const capturedLongAfter = NOW + ITEM_NEWS_HORIZON_MS + 60_000;

    expect(read({ ...CREATED, capturedAtMs: capturedLongAfter }).changes).toEqual([]);
  });

  it("replays a source re-added after a wipe in silence, under new document ids", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    const before = facts().docId;
    // The source is removed and added again. A wipe is recorded per source,
    // not per document, so nothing told the ledger its documents went.
    db.prepare("DELETE FROM documents WHERE id = ?").run(before);
    send([MORNING, INVOICE]);
    expect(facts().docId).not.toBe(before);

    const back = read(CREATED);
    expect(back.changes, "a re-added source announced items the ledger already knew").toEqual([]);
    expect(ledgerDocOf("m-1")).toBe(facts().docId);

    send([MORNING, INVOICE, THANKS]);
    expect(read().changes).toEqual(["added:m-3"]);
  });

  it("announces the first message of a day that was created declaring none", () => {
    send([]);
    expect(read(CREATED).changes).toEqual([]);

    send([MORNING]);
    expect(read().changes).toEqual(["added:m-1"]);
  });

  it("treats a new document without a declaration, from a source that declares items, as read", () => {
    send([], { undeclared: true });
    expect(read(CREATED).changes).toEqual([]);
    expect(store.ledgerDocument(facts().docId), "the new document was not remembered").toBe("");

    send([MORNING]);
    expect(read().changes, "its first item was taken for history").toEqual(["added:m-1"]);
  });

  it("does not remember an undeclared document of a source that declares no items", () => {
    send([], { undeclared: true });
    const batch = new ItemJournalBatch(db, store, () => NOW);
    batch.readDocument(facts(), { ...CREATED, declaresItems: false });
    expect(batch.dirty).toBe(false);
  });
});

describe("who wrote an item, and what it answers", () => {
  function insertPerson(id: string, name: string, isSelf: boolean): void {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen,
                           created_at, updated_at)
       VALUES (?, ?, 'test', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(id, name, isSelf ? 1 : 0);
  }
  function alias(personId: string, email: string): void {
    db.prepare(
      `INSERT INTO person_aliases (id, person_id, alias, alias_type, created_at)
       VALUES (?, ?, ?, 'email', '2026-01-01')`,
    ).run(randomUUID(), personId, email);
  }
  const fromMaya = {
    author: {
      name: "Maya R.",
      identifiers: [{ kind: "email" as const, value: "maya.reeves@example.com" }],
    },
  };

  it("names the person an author's handle resolves to, and the owner as themselves", () => {
    insertPerson(SELF, "Self", true);
    insertPerson(MAYA, "Maya Reeves", false);
    alias(MAYA, "maya.reeves@example.com");
    send([
      message("m-1", "08:10", null, "Sending it now", { author: { isSelf: true } }),
      message("m-2", "08:16", null, "Received, thank you", fromMaya),
    ]);

    const [mine, hers] = read(CREATED).events;
    expect(mine!.item.author).toEqual({ personId: SELF, isSelf: true, kind: "person" });
    expect(hers!.item.author).toEqual({
      personId: MAYA,
      isSelf: false,
      name: "Maya R.",
      kind: "person",
    });
  });

  it("names nobody when the document's people never settled", () => {
    insertPerson(MAYA, "Maya Reeves", false);
    alias(MAYA, "maya.reeves@example.com");
    send([message("m-2", "08:16", null, "Received, thank you", fromMaya)]);

    const degraded = pass((batch) => [batch.readDocument({ ...facts(), degraded: true }, CREATED)]);
    expect(degraded.events[0]!.degraded).toBe(true);
    expect(degraded.events[0]!.item.author).toMatchObject({ personId: null, name: "Maya R." });
  });

  it("captures the individual author's handle without a person id or document identities", () => {
    send([
      message("m-1", "08:10", null, "Hello.", fromMaya),
      message("m-2", "08:11", null, "Hello.", { author: { name: "Maya R." } }),
    ]);
    const [direct, namesake] = read(CREATED).events;
    expect(direct!.item.author?.personId).toBeNull();
    expect(direct!.bindings).toEqual([
      { role: "item_author", kind: "email", token: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ]);
    expect(namesake!.bindings).toBeUndefined();
    expect(JSON.stringify(direct)).not.toContain(fromMaya.author.identifiers[0]!.value);
  });

  it("marks an agent's item as an agent's", () => {
    send([
      message("m-1", "08:10", null, "Here is the summary.", {
        author: { name: "Assistant", kind: "agent" },
      }),
    ]);

    expect(read(CREATED).events[0]!.item.author).toEqual({
      personId: null,
      isSelf: false,
      name: "Assistant",
      kind: "agent",
    });
  });

  it("carries an item's flags", () => {
    send([message("m-1", "08:10", "Jamie Lopez", "Fixed the typo", { flags: ["edited"] })]);

    expect(read(CREATED).events[0]!.item.flags).toEqual(["edited"]);
  });

  it("says whose item a reply answers when it sits in the same document", () => {
    send([
      message("m-1", "08:10", null, "Can you send the invoice?", { author: { isSelf: true } }),
      message("m-2", "08:16", "Maya Reeves", "Attached.", { parent: { id: "m-1" } }),
      message("m-3", "08:20", "Jamie Lopez", "Thanks Maya", { parent: { id: "m-2" } }),
    ]);

    const [, toMe, toHer] = read(CREATED).events;
    expect(toMe!.item.parent).toEqual({ itemId: "m-1", authorIsSelf: true });
    expect(toHer!.item.parent).toEqual({ itemId: "m-2", authorIsSelf: false });
  });

  it("finds the item a reply answers in another day's document", () => {
    send(
      [message("y-9", "08:10", null, "Can you send the invoice?", { author: { isSelf: true } })],
      { externalId: "team/2026-03-01" },
    );
    read(CREATED, "team/2026-03-01");
    send([message("m-1", "08:16", "Maya Reeves", "Attached.", { parent: { id: "y-9" } })]);

    expect(read(CREATED).events[0]!.item.parent).toEqual({
      itemId: "y-9",
      docId: facts("team/2026-03-01").docId,
      authorIsSelf: true,
    });
  });

  it("names the parent and claims nothing about it when it is not stored", () => {
    send([message("m-1", "08:16", "Maya Reeves", "Attached.", { parent: { id: "never-synced" } })]);

    expect(read(CREATED).events[0]!.item.parent).toEqual({ itemId: "never-synced" });
  });
});

describe("how much a drain examines", () => {
  it("prices a day recorded in silence at its size alone", () => {
    send([MORNING, INVOICE, THANKS]);
    const batch = new ItemJournalBatch(db, store, () => NOW);

    batch.readDocument(facts(), { ...CREATED, liveSince: () => NOW });
    expect(batch.spent).toBe(3);
  });

  it("prices a changed day at its size and counts what it read", () => {
    send([MORNING, INVOICE, THANKS]);
    const batch = new ItemJournalBatch(db, store, () => NOW);

    expect(batch.cost(facts().docId)).toBe(3);
    batch.readDocument(facts(), CREATED);
    expect(batch.spent, "announcing an item was priced like comparing one").toBeGreaterThan(3);
    expect(batch.cost(facts().docId), "a document already read was priced again").toBe(0);
    expect(batch.placedCount(facts().docId)).toBe(3);
  });

  it("prices the deletion of a day at what the ledger must forget", () => {
    send([MORNING, INVOICE]);
    read(CREATED);
    const document = facts();
    deleteDocumentsByIds(db, [document.docId]);

    const batch = new ItemJournalBatch(db, store, () => NOW);
    expect(batch.placedCount(document.docId)).toBe(2);
    batch.removeDocument(document);
    expect(batch.spent).toBe(2);
  });
});
