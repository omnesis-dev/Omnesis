// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ItemizedText, type DocumentInput, type DocumentItemFacts } from "@omnesis/types";

import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import {
  excerptOf,
  FIRING_ITEM_EXCERPT_CHARS,
  leadFiringItem,
  MAX_FIRING_ITEMS_READ,
  readFiringItemSummaries,
} from "./firing-items.js";
import type { Db } from "../data/types.js";

const SOURCE = "synth-chat:team";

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

interface Message {
  id: string;
  time: string;
  name: string | null;
  words: string | null;
  facts?: Partial<DocumentItemFacts>;
}

/** A day of a chat: a header no item owns, then one line per message. */
function day(externalId: string, messages: readonly Message[], sourceId = SOURCE): DocumentInput {
  const out = new ItemizedText();
  out.append("# Team chat\n\nThis header is nobody's message.\n\n");
  messages.forEach((entry, index) => {
    if (index > 0) out.append("\n");
    out.item(
      {
        id: entry.id,
        at: `2026-03-02T${entry.time}:00.000Z`,
        ...(entry.name === null ? {} : { author: { name: entry.name } }),
        ...entry.facts,
      },
      (w) => {
        w.append(`**${entry.time}** ${entry.name ?? "system"}: `);
        if (entry.words !== null) w.text(entry.words);
        else w.append("joined the chat");
      },
    );
  });
  const { content, items } = out.finish();
  return {
    providerId: "synth-chat" as DocumentInput["providerId"],
    sourceId: sourceId as DocumentInput["sourceId"],
    externalId,
    title: externalId,
    content,
    contentHash: `hash:${content}`,
    metadata: {},
    sourceCreatedAt: "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: "2026-03-02T08:00:00.000Z",
    items,
  };
}

function idOf(externalId: string): string {
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalId)!.id;
}

function streamOf(documentId: string): string {
  return db
    .prepare<[string], { stream_id: string }>("SELECT stream_id FROM documents WHERE id = ?")
    .get(documentId)!.stream_id;
}

const AT = "2026-03-02T08:16:00.000Z";

describe("a firing item's summary", () => {
  it("is the author and the opening of the item's own words, never the top of the document", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "The invoice is attached." },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    expect(readFiringItemSummaries(db, [{ id: "m-2", docId, at: AT }])).toEqual([
      {
        id: "m-2",
        docId,
        at: AT,
        author: "Maya Reeves",
        excerpt: "The invoice is attached.",
        title: "team/2026-03-02",
      },
    ]);
  });

  it("keeps a private answer on its own message even after another author adds a reply", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:16", name: "Maya Reeves", words: "Stage is ready." },
        { id: "m-2", time: "08:17", name: "Jamie Lopez", words: "Packing now." },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    const item = { id: "m-1", docId, at: AT };
    const options = { originalDocumentOnly: true };
    expect(readFiringItemSummaries(db, [item], options)).toMatchObject([
      { author: "Maya Reeves", excerpt: "Stage is ready." },
    ]);
    expect(
      readFiringItemSummaries(db, [{ ...item, at: "2026-03-02T08:17:00.000Z" }], options),
    ).toMatchObject([{ author: null, excerpt: "" }]);
  });

  it("answers several items in order, reading each author's own words", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    const summaries = readFiringItemSummaries(db, [
      { id: "m-2", docId, at: AT },
      { id: "m-1", docId, at: "2026-03-02T08:10:00.000Z" },
    ]);
    expect(summaries.map((s) => [s.id, s.author, s.excerpt])).toEqual([
      ["m-2", "Maya Reeves", "On my way"],
      ["m-1", "Jamie Lopez", "Morning all"],
    ]);
  });

  it("returns nothing for no items", () => {
    expect(readFiringItemSummaries(db, [])).toEqual([]);
  });

  it("reads ids that need escaping in a URL, and emoji, CJK and right-to-left text", () => {
    const words = "請款單 👩‍👩‍👧 𝒇 שלום עולם";
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "chat+g.us:3EB0/1?x=#y", time: "08:16", name: "真由 Reeves 🎧", words },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    expect(readFiringItemSummaries(db, [{ id: "chat+g.us:3EB0/1?x=#y", docId, at: AT }])).toEqual([
      {
        id: "chat+g.us:3EB0/1?x=#y",
        docId,
        at: AT,
        author: "真由 Reeves 🎧",
        excerpt: words,
        title: "team/2026-03-02",
      },
    ]);
  });

  it("clips long words to the excerpt length and honours a longer one when asked", () => {
    const words = `Pay ${"the invoice ".repeat(60)}now`;
    upsertDocuments(db, [
      day("team/2026-03-02", [{ id: "m-1", time: "08:16", name: "Maya Reeves", words }]),
    ]);
    const docId = idOf("team/2026-03-02");
    const [short] = readFiringItemSummaries(db, [{ id: "m-1", docId, at: AT }]);
    expect(short!.excerpt.length).toBeLessThanOrEqual(FIRING_ITEM_EXCERPT_CHARS);
    expect(short!.excerpt.endsWith("…")).toBe(true);
    expect(short!.excerpt.startsWith("Pay the invoice the invoice")).toBe(true);
    const [long] = readFiringItemSummaries(db, [{ id: "m-1", docId, at: AT }], {
      excerptChars: 5_000,
    });
    expect(long!.excerpt).toBe(words.trim());
  });

  it("gives an item with no words of its own an empty excerpt and no author", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "sys-1", time: "08:00", name: null, words: null, facts: { flags: ["system"] } },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    expect(readFiringItemSummaries(db, [{ id: "sys-1", docId, at: AT }])).toEqual([
      { id: "sys-1", docId, at: AT, author: null, excerpt: "", title: "team/2026-03-02" },
    ]);
  });

  it("reads the words as they stand now, and nothing once the item is gone", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "Running late" },
      ]),
    ]);
    expect(readFiringItemSummaries(db, [{ id: "m-2", docId, at: AT }])[0]!.excerpt).toBe(
      "Running late",
    );

    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
      ]),
    ]);
    expect(readFiringItemSummaries(db, [{ id: "m-2", docId, at: AT }])).toEqual([
      { id: "m-2", docId, at: AT, author: null, excerpt: "" },
    ]);
  });

  it("answers for a document that no longer exists", () => {
    expect(readFiringItemSummaries(db, [{ id: "m-1", docId: "no-such-document", at: AT }])).toEqual(
      [{ id: "m-1", docId: "no-such-document", at: AT, author: null, excerpt: "" }],
    );
  });

  it("keeps the author and drops the words when the layout no longer describes the body", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    db.prepare("UPDATE document_item_layouts SET content_hash = 'stale' WHERE document_id = ?").run(
      docId,
    );
    expect(readFiringItemSummaries(db, [{ id: "m-1", docId, at: AT }])).toEqual([
      { id: "m-1", docId, at: AT, author: "Maya Reeves", excerpt: "", title: "team/2026-03-02" },
    ]);
  });

  it("follows an item that moved to another document of the same source", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const first = idOf("team/2026-03-02");
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:10", name: "Jamie Lopez", words: "Morning all" },
      ]),
      day("team/2026-03-02#2", [
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    expect(
      readFiringItemSummaries(db, [{ id: "m-2", docId: first, at: AT }], {
        originalDocumentOnly: true,
      }),
    ).toMatchObject([{ docId: first, author: null, excerpt: "" }]);
    const second = idOf("team/2026-03-02#2");
    expect(readFiringItemSummaries(db, [{ id: "m-2", docId: first, at: AT }])).toEqual([
      {
        id: "m-2",
        docId: second,
        at: AT,
        author: "Maya Reeves",
        excerpt: "On my way",
        title: "team/2026-03-02#2",
      },
    ]);
  });

  it("follows an item whose recorded document was replaced, within its own source and stream", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const replaced = idOf("team/2026-03-02");
    const streamId = streamOf(replaced);
    db.prepare("DELETE FROM documents WHERE id = ?").run(replaced);
    upsertDocuments(db, [
      day("team/2026-03-02/v2", [
        { id: "m-2", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const current = idOf("team/2026-03-02/v2");
    const ref = { id: "m-2", docId: replaced, at: AT, sourceId: SOURCE, streamId };
    expect(readFiringItemSummaries(db, [ref])).toEqual([
      {
        id: "m-2",
        docId: current,
        at: AT,
        author: "Maya Reeves",
        excerpt: "On my way",
        title: "team/2026-03-02/v2",
      },
    ]);

    // A firing recorded without its source and stream is not followed.
    expect(readFiringItemSummaries(db, [{ id: "m-2", docId: replaced, at: AT }])).toEqual([
      { id: "m-2", docId: replaced, at: AT, author: null, excerpt: "" },
    ]);
  });

  it("never follows an item into another account once its document is gone", () => {
    const other = "synth-chat:other";
    upsertDocuments(db, [
      day("a/2026-03-02", [{ id: "42", time: "08:16", name: "Maya Reeves", words: "Only in a" }]),
      day(
        "b/2026-03-02",
        [{ id: "42", time: "08:16", name: "Jamie Lopez", words: "Only in b" }],
        other,
      ),
    ]);
    const a = idOf("a/2026-03-02");
    const ref = { id: "42", docId: a, at: AT, sourceId: SOURCE, streamId: streamOf(a) };
    expect(readFiringItemSummaries(db, [ref])[0]).toMatchObject({ docId: a, excerpt: "Only in a" });

    db.prepare("DELETE FROM documents WHERE id = ?").run(a);
    expect(readFiringItemSummaries(db, [ref])).toEqual([
      { id: "42", docId: a, at: AT, author: null, excerpt: "" },
    ]);
    expect(readFiringItemSummaries(db, [{ id: "42", docId: a, at: AT }])).toEqual([
      { id: "42", docId: a, at: AT, author: null, excerpt: "" },
    ]);
  });

  it("stops reading past its bound and still answers for every item", () => {
    upsertDocuments(db, [
      day("team/2026-03-02", [
        { id: "m-1", time: "08:16", name: "Maya Reeves", words: "On my way" },
      ]),
    ]);
    const docId = idOf("team/2026-03-02");
    const many = Array.from({ length: MAX_FIRING_ITEMS_READ + 2 }, () => ({
      id: "m-1",
      docId,
      at: AT,
    }));
    const summaries = readFiringItemSummaries(db, many);
    expect(summaries).toHaveLength(MAX_FIRING_ITEMS_READ + 2);
    expect(summaries[MAX_FIRING_ITEMS_READ - 1]!.excerpt).toBe("On my way");
    expect(summaries[MAX_FIRING_ITEMS_READ]).toEqual({
      id: "m-1",
      docId,
      at: AT,
      author: null,
      excerpt: "",
    });
  });
});

describe("an excerpt", () => {
  it("is one line", () => {
    expect(excerptOf("  On my way\n\nwith\tthe   invoice ", 200)).toBe(
      "On my way with the invoice",
    );
  });

  it("is empty for no words or no room", () => {
    expect(excerptOf("", 200)).toBe("");
    expect(excerptOf(" \n ", 200)).toBe("");
    expect(excerptOf("words", 0)).toBe("");
  });

  it("keeps words that fit exactly and marks a cut", () => {
    expect(excerptOf("abcde", 5)).toBe("abcde");
    expect(excerptOf("abcdef", 5)).toBe("abcd…");
    expect(excerptOf("ab cdef", 4)).toBe("ab…");
  });

  it("never cuts between the halves of a surrogate pair", () => {
    const clipped = excerptOf("ab🧾🧾🧾", 4);
    expect(clipped).toBe("ab…");
    expect(excerptOf("a🧾🧾🧾", 4)).toBe("a🧾…");
    expect(clipped.isWellFormed()).toBe(true);
  });
});

describe("the item a notification opens", () => {
  it("is the most recently written one, the later of two written together", () => {
    expect(leadFiringItem([])).toBeNull();
    const a = { id: "a", at: "2026-03-02T08:10:00.000Z" };
    const b = { id: "b", at: "2026-03-02T08:16:00.000Z" };
    const c = { id: "c", at: "2026-03-02T08:16:00.000Z" };
    expect(leadFiringItem([b, a])).toBe(b);
    expect(leadFiringItem([a, b, c])).toBe(c);
  });
});
