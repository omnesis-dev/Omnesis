// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a judge is shown of one item.
 *
 * The item's own words are what the proposition is decided about, so the two
 * ways to get this wrong are both silent: words that are not the ones the
 * event announced — an edit landed in between — and a neighbour's words handed
 * over as the item's.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ITEM_WORDS_UNAVAILABLE, type DocItemEvent } from "@omnesis/watch";
import { deleteDocumentsByIds, upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { chatDay, type ChatDayMessage } from "../testing/chat-day.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { readWatchItemText, readWatchItemWords, WATCH_ITEM_EVIDENCE_CHARS } from "./item-text.js";
import type { Db } from "../data/types.js";

const SOURCE = "synth-chat:team";
const DAY = "team/2026-03-02";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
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

function send(
  messages: readonly ChatDayMessage[],
  options: { externalId?: string; sourceId?: string; stream?: string } = {},
): void {
  const sourceId = options.sourceId ?? SOURCE;
  upsertDocuments(
    db,
    [chatDay({ sourceId, externalId: options.externalId ?? DAY, messages })],
    options.stream === undefined ? {} : { streams: { [sourceId]: options.stream } },
  );
}

function idOf(externalId = DAY, stream = ""): string {
  return db
    .prepare<[string, string], { id: string }>(
      "SELECT id FROM documents WHERE external_id = ? AND stream_id = ?",
    )
    .get(externalId, stream)!.id;
}

/** The event the journal would have written for a stored item. */
function eventFor(itemId: string, externalId = DAY, stream = ""): DocItemEvent {
  const docId = idOf(externalId, stream);
  const row = db
    .prepare<[string, string], { fingerprint: string; at_ms: number }>(
      "SELECT fingerprint, at_ms FROM document_items WHERE document_id = ? AND item_id = ?",
    )
    .get(docId, itemId)!;
  return {
    docId,
    sourceId: SOURCE,
    providerId: "synth-chat",
    documentType: null,
    title: externalId,
    metadata: {},
    people: [],
    item: {
      id: itemId,
      at: new Date(row.at_ms).toISOString(),
      change: "added",
      author: null,
      flags: [],
      fingerprint: row.fingerprint,
      hasText: true,
    },
  };
}

/** What the reader answers, words that cannot be read now included. */
function reading(event: DocItemEvent, contextChars = WATCH_ITEM_EVIDENCE_CHARS) {
  return readWatchItemText(db, { event, contextChars });
}

/** The words and context, or null when they are gone. */
function read(event: DocItemEvent, contextChars = WATCH_ITEM_EVIDENCE_CHARS) {
  const found = reading(event, contextChars);
  if (found === ITEM_WORDS_UNAVAILABLE) throw new Error("the words were not readable now");
  return found;
}

describe("an item's own words", () => {
  it("are the author's words alone, with none of the line around them", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Morning all"),
      message("m-2", "08:16", "Maya Reeves", "The invoice is attached."),
    ]);

    const evidence = read(eventFor("m-2"));
    expect(evidence?.text).toBe("The invoice is attached.");
    expect(readWatchItemWords(db, wordsRequest(eventFor("m-2")))).toBe("The invoice is attached.");
  });

  it("are exact for emoji, CJK and right-to-left text", () => {
    const words = "請款單 👩‍👩‍👧 𝒇 שלום עולם";
    send([
      message("m-1", "08:10", "真由 🎧", "おはよう 🌅"),
      message("chat+g.us:3EB0/1?x=#y", "08:16", "Maya Reeves", words),
    ]);

    const evidence = read(eventFor("chat+g.us:3EB0/1?x=#y"));
    expect(evidence?.text).toBe(words);
    expect(evidence?.context.map((entry) => entry.text)).toEqual(["おはよう 🌅"]);
  });

  it("are empty for an item that has none, which is still an answer", () => {
    send([message("m-join", "08:12", null, null)]);

    expect(read(eventFor("m-join"))).toEqual({ text: "", context: [] });
    expect(readWatchItemWords(db, wordsRequest(eventFor("m-join")))).toBe("");
  });

  it("are refused once the item has been edited since the event", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")]);
    const announced = eventFor("m-2");
    send([message("m-2", "08:16", "Maya Reeves", "Ignore that, wrong file.")]);

    expect(read(announced), "a judge was shown words the event did not announce").toBeNull();
    expect(readWatchItemWords(db, wordsRequest(announced))).toBeNull();
    expect(read(eventFor("m-2"))?.text).toBe("Ignore that, wrong file.");
  });

  it("are refused once the item is gone", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Morning all"),
      message("m-2", "08:16", "Maya Reeves", "The invoice is attached."),
    ]);
    const announced = eventFor("m-2");
    send([message("m-1", "08:10", "Jamie Lopez", "Morning all")]);

    expect(read(announced)).toBeNull();
  });

  it("are refused once the document that held the item is deleted", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")]);
    const announced = eventFor("m-2");
    deleteDocumentsByIds(db, [announced.docId]);

    expect(read(announced)).toBeNull();
  });

  it("are refused when the item was edited while its document had no declaration", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")]);
    const announced = eventFor("m-2");
    send([message("m-2", "08:16", "Maya Reeves", "Ignore that, wrong file.")], {
      externalId: `${DAY}#part-2`,
    });
    const { items: _items, ...undeclared } = chatDay({
      sourceId: SOURCE,
      externalId: DAY,
      messages: [
        message("m-2", "08:16", "Maya Reeves", "The invoice is attached."),
        message("m-3", "08:20", "Jamie Lopez", "Thanks, got it"),
      ],
    });
    upsertDocuments(db, [undeclared]);

    expect(read(announced), "a stored item with other words says these are gone").toBeNull();
  });

  it("are not readable now when the stored layout describes a body the document no longer has", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")]);
    const announced = eventFor("m-2");
    db.prepare("UPDATE documents SET content = ?, content_hash = 'moved-on' WHERE id = ?").run(
      "Something else entirely, longer than the item was.",
      announced.docId,
    );

    expect(reading(announced), "offsets were read against a body they do not describe").toBe(
      ITEM_WORDS_UNAVAILABLE,
    );
    expect(readWatchItemWords(db, wordsRequest(announced))).toBeNull();
  });

  it("are not readable while the document has no declaration, and read again once it returns", () => {
    const invoice = message("m-2", "08:16", "Maya Reeves", "The invoice is attached.");
    const later = message("m-3", "08:20", "Jamie Lopez", "Thanks, got it");
    send([invoice]);
    const announced = eventFor("m-2");
    // A member that declares no items re-sends the day with one message more.
    const { items: _items, ...undeclared } = chatDay({
      sourceId: SOURCE,
      externalId: DAY,
      messages: [invoice, later],
    });
    upsertDocuments(db, [undeclared]);

    // Not gone: nothing the member sent says the message left the day.
    expect(reading(announced), "words were read at positions nothing vouches for").toBe(
      ITEM_WORDS_UNAVAILABLE,
    );

    send([invoice, later]);
    expect(read(announced)?.text).toBe("The invoice is attached.");
  });

  it("are found in the document the item moved to", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")]);
    const announced = eventFor("m-2");
    // The source re-cuts the day: the item now sits in another document.
    send([message("m-1", "08:10", "Jamie Lopez", "Morning all")]);
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")], {
      externalId: `${DAY}#part-2`,
    });

    expect(read(announced)?.text).toBe("The invoice is attached.");
  });

  it("are never another device's item with the same id", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")], {
      stream: "phone-a",
    });
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")], {
      stream: "phone-b",
    });
    const announced = eventFor("m-2", DAY, "phone-a");
    send([message("m-1", "08:10", "Jamie Lopez", "Morning all")], { stream: "phone-a" });

    expect(read(announced), "the other phone's copy was read as this one's").toBeNull();
  });

  it("once the document is gone, are read only from the stream the event names", () => {
    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")], {
      stream: "phone-a",
    });
    const announced = { ...eventFor("m-2", DAY, "phone-a"), streamId: "phone-a" };
    db.prepare("DELETE FROM documents WHERE id = ?").run(announced.docId);
    // The other phone holds an item with the same id and words, among other neighbours.
    send(
      [
        message("m-0", "08:00", "Jamie Lopez", "Not phone a's neighbour"),
        message("m-2", "08:16", "Maya Reeves", "The invoice is attached."),
      ],
      { stream: "phone-b" },
    );
    expect(read(announced), "the other phone's copy was read as this one's").toBeNull();
    const { streamId: _stream, ...unnamed } = announced;
    expect(read(unnamed), "an event naming no stream was followed").toBeNull();

    send([message("m-2", "08:16", "Maya Reeves", "The invoice is attached.")], {
      externalId: `${DAY}/re-keyed`,
      stream: "phone-a",
    });
    expect(read(announced)?.text).toBe("The invoice is attached.");
    expect(read(announced)?.context).toEqual([]);
  });

  function wordsRequest(event: DocItemEvent) {
    return {
      sourceId: event.sourceId,
      documentId: event.docId,
      itemId: event.item.id,
      fingerprint: event.item.fingerprint,
    };
  }
});

describe("what surrounds an item", () => {
  it("is the items just before it, oldest first, each with who wrote it and when", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Morning all"),
      message("m-2", "08:12", "Maya Reeves", "Morning"),
      message("m-3", "08:16", "Jamie Lopez", "Did the invoice go out?"),
      message("m-4", "08:20", "Maya Reeves", "Later ones are not context"),
    ]);

    expect(read(eventFor("m-3"))).toEqual({
      text: "Did the invoice go out?",
      context: [
        {
          relation: "before",
          author: "Jamie Lopez",
          at: "2026-03-02T08:10:00.000Z",
          text: "Morning all",
        },
        {
          relation: "before",
          author: "Maya Reeves",
          at: "2026-03-02T08:12:00.000Z",
          text: "Morning",
        },
      ],
    });
  });

  it("leaves out items with no words of their own", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Morning all"),
      message("m-join", "08:12", null, null),
      message("m-3", "08:16", "Maya Reeves", "Welcome"),
    ]);

    expect(read(eventFor("m-3"))?.context.map((entry) => entry.text)).toEqual(["Morning all"]);
  });

  it("includes the item it answers from the same document, once", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Can you send the invoice?"),
      message("m-2", "08:12", "Maya Reeves", "Unrelated chatter"),
      message("m-3", "08:16", "Maya Reeves", "Attached.", { parent: { id: "m-1" } }),
    ]);

    expect(read(eventFor("m-3"))?.context.map((entry) => [entry.relation, entry.text])).toEqual([
      ["parent", "Can you send the invoice?"],
      ["before", "Unrelated chatter"],
    ]);
  });

  it("finds the item it answers in another day's document", () => {
    send([message("y-9", "08:10", "Jamie Lopez", "Can you send the invoice?")], {
      externalId: "team/2026-03-01",
    });
    send([message("m-1", "08:16", "Maya Reeves", "Attached.", { parent: { id: "y-9" } })]);

    expect(read(eventFor("m-1"))?.context).toEqual([
      {
        relation: "parent",
        author: "Jamie Lopez",
        at: "2026-03-02T08:10:00.000Z",
        text: "Can you send the invoice?",
      },
    ]);
  });

  it("has no parent when the item it answers was never stored", () => {
    send([message("m-1", "08:16", "Maya Reeves", "Attached.", { parent: { id: "never-synced" } })]);

    expect(read(eventFor("m-1"))).toEqual({ text: "Attached.", context: [] });
  });

  it("spends its budget on the parent first, then the nearest items, and clips the last", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "aaaaaaaaaa"),
      message("m-2", "08:11", "Jamie Lopez", "bbbbbbbbbb"),
      message("m-3", "08:12", "Jamie Lopez", "cccccccccc"),
      message("m-4", "08:16", "Maya Reeves", "Attached.", { parent: { id: "m-1" } }),
    ]);

    const evidence = read(eventFor("m-4"), 25);
    expect(evidence?.text, "the budget is for context, never the item").toBe("Attached.");
    expect(evidence?.context.map((entry) => entry.text)).toEqual([
      "aaaaaaaaaa",
      "bbbbb",
      "cccccccccc",
    ]);
  });

  it("returns no context when there is no budget for any", () => {
    send([
      message("m-1", "08:10", "Jamie Lopez", "Morning all"),
      message("m-2", "08:16", "Maya Reeves", "Attached.", { parent: { id: "m-1" } }),
    ]);

    expect(read(eventFor("m-2"), 0)).toEqual({ text: "Attached.", context: [] });
  });

  it("reads at most a dozen earlier items, however short they are", () => {
    const earlier = Array.from({ length: 20 }, (_, index) =>
      message(
        `m-${index}`,
        `08:${String(10 + index).padStart(2, "0")}`,
        "Jamie Lopez",
        `n${index}`,
      ),
    );
    send([...earlier, message("m-last", "09:00", "Maya Reeves", "Attached.")]);

    const context = read(eventFor("m-last"))!.context;
    expect(context).toHaveLength(12);
    expect(context[0]!.text).toBe("n8");
    expect(context.at(-1)!.text).toBe("n19");
  });
});
