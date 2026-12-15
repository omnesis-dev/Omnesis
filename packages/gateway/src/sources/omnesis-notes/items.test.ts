// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
  type NoteCaptureContext,
} from "@omnesis/types";

import { readDocumentItems } from "../../data/document-items.js";
import { upsertDocuments } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { browserNoteContext } from "./browser-note.js";
import { NOTE_ITEM_FLAGS, renderNotesDay } from "./render.js";
import { buildNotesDayDocument } from "./upsert.js";
import type { NoteEntry } from "./storage.js";

/** A local instant on the fixture day, so `HH:MM` reads the same in any timezone. */
function iso(hour: number, minute: number): string {
  return new Date(2026, 5, 15, hour, minute).toISOString();
}

function captureContext(principalName: string): NoteCaptureContext {
  return {
    principalId: "prn_fictional",
    principalName,
    grantId: "grant_fictional",
    grantRevision: 1,
    credentialId: "cred_fictional",
    oauthClientId: "client_fictional",
    requestId: "req_fictional",
  };
}

function entry(overrides: Partial<NoteEntry>): NoteEntry {
  const capturedAt = overrides.capturedAt ?? iso(9, 30);
  return {
    id: "e-1",
    day: "2026-06-15",
    capturedAt,
    updatedAt: capturedAt,
    text: "x",
    surface: null,
    deviceId: null,
    latitude: null,
    longitude: null,
    placeName: null,
    capturedTimeZoneId: null,
    capturedUtcOffsetSeconds: null,
    receivedAt: null,
    ...overrides,
  };
}

/** A day with every kind of entry: plain, edited, agent-captured, transcribed, empty. */
const day: NoteEntry[] = [
  entry({ id: "n-1", capturedAt: iso(8, 5), text: "Renew the passport 🛂 before 𝒳 day" }),
  entry({
    id: "n-2",
    capturedAt: iso(9, 30),
    updatedAt: iso(9, 45),
    surface: "ios-app",
    placeName: "Lisbon",
    text: "## 09:31 · spoofed heading\n\n```js\nconst a = `b`;\n```",
  }),
  entry({
    id: "n-3",
    capturedAt: iso(10, 0),
    surface: "mcp",
    captureContext: captureContext("Field\n  Agent 🤖"),
    text: "日本語のメモ and مرحبا",
  }),
  entry({
    id: "n-4",
    capturedAt: iso(11, 0),
    updatedAt: iso(11, 2),
    transcribedAt: iso(11, 2),
    surface: "ios-app",
    text: "Transcribed voice note",
  }),
  entry({ id: "n-5", capturedAt: iso(12, 0), text: "" }),
];

const DAY_BODY =
  "## 08:05\n\nRenew the passport 🛂 before 𝒳 day\n\n" +
  "## 09:30 · ios-app · Lisbon\n\n## 09:31 · spoofed heading\n\n```js\nconst a = `b`;\n```\n\n" +
  "## 10:00 · mcp · Field Agent 🤖\n\n日本語のメモ and مرحبا\n\n" +
  "## 11:00 · ios-app\n\nTranscribed voice note\n\n" +
  "## 12:00\n\n";

function itemsOf(document: Pick<DocumentInput, "content" | "items">): DocumentItem[] {
  expect(documentItemsProblem(document.content, document.items)).toBeNull();
  return document.items!.items;
}

function rendered(entries: readonly NoteEntry[]): { content: string; items: DocumentItem[] } {
  const { body, items } = renderNotesDay("2026-06-15", entries);
  return { content: body, items: itemsOf({ content: body, items }) };
}

describe("items of a notes day", () => {
  test("the body, the chunk boundaries and the content hash are what they were without items", () => {
    const document = buildNotesDayDocument("2026-06-15", day);
    expect(document.content).toBe(DAY_BODY);
    expect(document.metadata.extra).toEqual({
      entryCount: 5,
      chunkBoundaries: [0, 47, 130, 181, 225],
    });
    expect(document.contentHash).toBe(
      "841dc8caf9a8ab9212a158cc2988b74ff898d315a71d9877b26c26211cbf65b6",
    );
  });

  test("each entry is an item under its ledger id, starting where its chunk does", () => {
    const { body, chunkBoundaries, items } = renderNotesDay("2026-06-15", day);
    const declared = itemsOf({ content: body, items });
    expect(declared.map((item) => item.id)).toEqual(["n-1", "n-2", "n-3", "n-4", "n-5"]);
    expect(declared.map((item) => item.start)).toEqual(chunkBoundaries);
    expect(declared.map((item) => item.at)).toEqual(day.map((note) => note.capturedAt));
    // Every item runs to the separator before the next heading, or to the end.
    expect(declared.map((item) => item.end)).toEqual([45, 128, 179, 223, body.length]);
  });

  test("the text range is the note's own text, never its heading", () => {
    const { content, items } = rendered(day);
    expect(
      items.map((item) =>
        item.textStart === undefined ? undefined : content.slice(item.textStart, item.textEnd),
      ),
    ).toEqual([day[0]!.text, day[1]!.text, day[2]!.text, day[3]!.text, undefined]);
    expect(items.map((item) => item.fingerprint)).toEqual(
      day.map((note) => itemFingerprint(note.text)),
    );
    // The spoofed heading inside a note stays inside that note's words.
    expect(content.slice(items[1]!.start, items[1]!.textStart)).toBe(
      "## 09:30 · ios-app · Lisbon\n\n",
    );
  });

  test.each([
    ["an emoji sequence", "👩‍👩‍👧‍👦 family 🇫🇷 flag"],
    ["text that starts and ends on a surrogate pair", "𝒳 middle 𝒴"],
    ["CJK", "予約は明日の午後三時です。"],
    ["right-to-left text with marks", "‮שלום עולם‬ و مرحبا"],
    ["fences and backticks", "````\n```ts\nconst x = `y`;\n```\n````"],
    ["leading and trailing whitespace", "  \n indented, with a blank line after\n\n"],
    ["a very long note", "milk, eggs, 🥖 and bread; ".repeat(20_000)],
  ])("keeps %s intact inside the text range", (_label, text) => {
    const { content, items } = rendered([
      entry({ id: "before", capturedAt: iso(8, 0), text: "🚀" }),
      entry({ id: "subject", capturedAt: iso(8, 1), surface: "portal", placeName: "東京", text }),
      entry({ id: "after", capturedAt: iso(8, 2), text: "ok" }),
    ]);
    expect(content.slice(items[1]!.textStart, items[1]!.textEnd)).toBe(text);
    expect(items[1]!.fingerprint).toBe(itemFingerprint(text));
    expect(content.slice(items[2]!.textStart, items[2]!.textEnd)).toBe("ok");
  });

  test("the operator's notes are theirs and a grant's notes are an agent's", () => {
    const { items } = rendered(day);
    expect(items.map((item) => [item.author, item.flags])).toEqual([
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ name: "You", isSelf: true }, ["fromSelf", "edited"]],
      // The principal's name as the heading shows it, and no identifier.
      [{ kind: "agent", name: "Field Agent 🤖" }, ["automated"]],
      [{ name: "You", isSelf: true }, ["fromSelf"]],
      [{ name: "You", isSelf: true }, ["fromSelf"]],
    ]);
    for (const item of items) expect(item.parent).toBeUndefined();
    const used = new Set(items.flatMap((item) => item.flags ?? []));
    expect([...used].sort()).toEqual([...NOTE_ITEM_FLAGS].sort());
  });

  test("an agent whose name cannot be declared is still an agent", () => {
    const { items } = rendered([
      entry({ id: "blank", captureContext: captureContext(" \n ") }),
      entry({
        id: "long",
        capturedAt: iso(9, 31),
        captureContext: captureContext("n".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 1)),
      }),
      entry({
        id: "edge",
        capturedAt: iso(9, 32),
        captureContext: captureContext("n".repeat(DOCUMENT_ITEM_LIMITS.nameChars)),
      }),
    ]);
    expect(items[0]!.author).toEqual({ kind: "agent" });
    expect(items[1]!.author).toEqual({ kind: "agent" });
    expect(items[2]!.author).toEqual({
      kind: "agent",
      name: "n".repeat(DOCUMENT_ITEM_LIMITS.nameChars),
    });
  });

  describe("edited", () => {
    const flagsOf = (overrides: Partial<NoteEntry>): unknown =>
      rendered([entry(overrides)]).items[0]!.flags;

    test("is set by an edit and not by the gateway's own transcript", () => {
      expect(flagsOf({})).toEqual(["fromSelf"]);
      expect(flagsOf({ updatedAt: iso(9, 40) })).toEqual(["fromSelf", "edited"]);
      expect(flagsOf({ updatedAt: iso(9, 40), transcribedAt: iso(9, 40) })).toEqual(["fromSelf"]);
    });

    test("is set by an edit made after the transcript arrived", () => {
      expect(flagsOf({ updatedAt: iso(9, 50), transcribedAt: iso(9, 40) })).toEqual([
        "fromSelf",
        "edited",
      ]);
    });

    test("is set on an agent's note that was edited", () => {
      expect(
        flagsOf({ updatedAt: iso(9, 40), captureContext: captureContext("Field Agent") }),
      ).toEqual(["automated", "edited"]);
    });
  });

  test("an edit changes one fingerprint and no id; a heading change changes neither", () => {
    const base = rendered(day).items;
    const edited = rendered(
      day.map((note) =>
        note.id === "n-3"
          ? { ...note, text: "日本語のメモ and شكرا", updatedAt: iso(10, 30) }
          : note,
      ),
    ).items;
    expect(edited.map((item) => item.id)).toEqual(base.map((item) => item.id));
    expect(edited.map((item, index) => item.fingerprint === base[index]!.fingerprint)).toEqual([
      true,
      true,
      false,
      true,
      true,
    ]);
    expect(edited[2]!.flags).toEqual(["automated", "edited"]);
    const relabelled = rendered(
      day.map((note) => ({ ...note, surface: "portal", placeName: "A much longer place name" })),
    ).items;
    expect(relabelled.map((item) => [item.id, item.fingerprint])).toEqual(
      base.map((item) => [item.id, item.fingerprint]),
    );
    expect(relabelled[1]!.start).toBeGreaterThan(base[1]!.start);
  });

  test("ids, instants and fingerprints hold when a note is added earlier or one is deleted", () => {
    const base = rendered(day);
    const earlier = rendered([
      entry({ id: "n-0", capturedAt: iso(7, 0), text: "Synced late from an offline phone" }),
      ...day,
    ]);
    const stable = (item: DocumentItem): unknown[] => [item.id, item.at, item.fingerprint];
    expect(earlier.items.slice(1).map(stable)).toEqual(base.items.map(stable));
    for (const [index, item] of earlier.items.slice(1).entries()) {
      expect(item.start).toBeGreaterThan(base.items[index]!.start);
    }
    expect(earlier.content.slice(earlier.items[1]!.textStart, earlier.items[1]!.textEnd)).toBe(
      day[0]!.text,
    );
    const without = rendered(day.filter((note) => note.id !== "n-2"));
    expect(without.items.map(stable)).toEqual(
      base.items.filter((item) => item.id !== "n-2").map(stable),
    );
  });

  test("an id too long to declare is replaced by one derived from it alone", () => {
    const long = "e".repeat(DOCUMENT_ITEM_LIMITS.idChars + 1);
    const first = rendered([entry({ id: long }), entry({ id: "n-2", capturedAt: iso(9, 31) })]);
    expect(first.items[0]!.id).toMatch(/^note:[0-9a-f]{32}$/);
    const alone = rendered([entry({ id: long })]);
    expect(alone.items[0]!.id).toBe(first.items[0]!.id);
    const edge = rendered([entry({ id: "e".repeat(DOCUMENT_ITEM_LIMITS.idChars) })]);
    expect(edge.items[0]!.id).toBe("e".repeat(DOCUMENT_ITEM_LIMITS.idChars));
  });

  test("a very long day stays valid", () => {
    const entries = Array.from({ length: 2_000 }, (_, index) =>
      entry({
        id: `n-${index}`,
        capturedAt: new Date(2026, 5, 15, 0, 0, index).toISOString(),
        text: `note ${index} 🚀 ${"𝒳".repeat(index % 5)}`,
      }),
    );
    const { content, items } = rendered(entries);
    expect(items).toHaveLength(2_000);
    expect(content.slice(items[1_999]!.textStart, items[1_999]!.textEnd)).toBe(
      entries[1_999]!.text,
    );
  });

  test("the day document carries the items and still lists every entry it addresses", () => {
    const document = buildNotesDayDocument("2026-06-15", day);
    expect(itemsOf(document).map((item) => item.id)).toEqual(
      document.metadata.addressedEntries!.map((addressed) => addressed.id),
    );
    expect(document.metadata.addressedEntries).toHaveLength(5);
    expect(document.metadata.addressedEntries![2]).toMatchObject({
      id: "n-3",
      surface: "mcp",
      captureContext: { principalId: "prn_fictional" },
    });
  });

  test("the items are stored with the day document, and follow it through an edit", () => {
    const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    const db = createFreshTestDatabase(path);
    try {
      const stored = (document: DocumentInput) => {
        upsertDocuments(db, [document]);
        const row = db
          .prepare<[string], { id: string; content: string; content_hash: string }>(
            "SELECT id, content, content_hash FROM documents WHERE source_id = 'omnesis-notes' AND external_id = ?",
          )
          .get(document.externalId)!;
        return { row, items: readDocumentItems(db, row.id, row.content_hash)! };
      };
      const first = stored(buildNotesDayDocument("2026-06-15", day));
      expect(first.items.map((item) => item.id)).toEqual(["n-1", "n-2", "n-3", "n-4", "n-5"]);
      expect(first.items.map((item) => item.flags)).toEqual([
        ["fromSelf"],
        ["fromSelf", "edited"],
        ["automated"],
        ["fromSelf"],
        ["fromSelf"],
      ]);
      expect(first.row.content.slice(first.items[2]!.textStart!, first.items[2]!.textEnd!)).toBe(
        day[2]!.text,
      );
      const second = stored(
        buildNotesDayDocument(
          "2026-06-15",
          day
            .filter((note) => note.id !== "n-5")
            .map((note) =>
              note.id === "n-1"
                ? { ...note, text: "Renew the passport today", updatedAt: iso(13, 0) }
                : note,
            ),
        ),
      );
      expect(second.items.map((item) => item.id)).toEqual(["n-1", "n-2", "n-3", "n-4"]);
      expect(second.items[0]!.flags).toEqual(["fromSelf", "edited"]);
      expect(second.items[0]!.fingerprint).not.toBe(first.items[0]!.fingerprint);
      expect(second.items[1]!.fingerprint).toBe(first.items[1]!.fingerprint);
    } finally {
      db.close();
      for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
    }
  });

  describe("a note taken on a web page", () => {
    const page = {
      url: "https://example.com/guides/sourdough",
      title: "Sourdough  starter\nguide",
      selection: "Feed it twice a day.\nKeep it warm 🌡",
    };
    const context = browserNoteContext(page);
    const note = (words: string, overrides: Partial<NoteEntry> = {}): NoteEntry =>
      entry({
        id: "web-1",
        surface: "chrome-extension",
        page,
        text: `${words}${context}`,
        ...overrides,
      });

    test("its words stop before the page and passage the gateway attached", () => {
      const { content, items } = rendered([
        entry({ id: "before", capturedAt: iso(9, 0), text: "🚀" }),
        note("Try this ratio 𝒳 at the weekend"),
        entry({ id: "after", capturedAt: iso(9, 40), text: "ok" }),
      ]);
      const [, item] = items;
      expect(content.slice(item!.textStart, item!.textEnd)).toBe("Try this ratio 𝒳 at the weekend");
      // The context is still part of what the body shows for the note.
      expect(content.slice(item!.textEnd, item!.end)).toBe(context);
      expect(context).toBe(
        "\n\nPage: Sourdough starter guide — https://example.com/guides/sourdough" +
          "\n\nSelected passage:\n> Feed it twice a day.\n> Keep it warm 🌡",
      );
      expect(item!.fingerprint).toBe(itemFingerprint("Try this ratio 𝒳 at the weekend"));
      expect(item!.flags).toEqual(["fromSelf"]);
      expect(content.slice(items[2]!.textStart, items[2]!.textEnd)).toBe("ok");
    });

    test("the body is the stored text, context included, byte for byte", () => {
      const stored = note("Try this ratio");
      expect(rendered([stored]).content).toBe(`## 09:30 · chrome-extension\n\n${stored.text}`);
    });

    test("only a change of the words changes the fingerprint", () => {
      const [first] = rendered([note("Try this ratio")]).items;
      const retitled = { ...page, title: "Another title" };
      const [moved] = rendered([
        note("", { page: retitled, text: `Try this ratio${browserNoteContext(retitled)}` }),
      ]).items;
      expect(moved!.fingerprint).toBe(first!.fingerprint);
      const [reworded] = rendered([note("Try that ratio", { updatedAt: iso(9, 50) })]).items;
      expect(reworded!.fingerprint).not.toBe(first!.fingerprint);
      expect(reworded!.flags).toEqual(["fromSelf", "edited"]);
    });

    test("a note that is only the page context has no words", () => {
      const [item] = rendered([note("")]).items;
      expect(item!.textStart).toBeUndefined();
      expect(item!.textEnd).toBeUndefined();
      expect(item!.end - item!.start).toBe(
        "## 09:30 · chrome-extension\n\n".length + context.length,
      );
    });

    test("text that does not end with the page's context is all words", () => {
      const text = "Rewritten elsewhere, context gone";
      const { content, items } = rendered([note("", { text })]);
      expect(content.slice(items[0]!.textStart, items[0]!.textEnd)).toBe(text);
    });
  });

  describe("generated days", () => {
    /** A small deterministic generator, so a failure names a seed that reproduces it. */
    function generator(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const texts = [
      "same words",
      "same words",
      "",
      "🚀 👩‍👩‍👧 𝒳𝒴",
      "予約は明日の午後三時です。",
      "שלום עולם و مرحبا",
      "line one\nline two\n\n## 10:00 · spoofed\n\nline five",
      "  padded  \n",
      "\n\n",
      "long 🥖 ".repeat(6_000),
    ];
    const surfaces = [null, "portal", "ios-app", "mcp", "chrome-extension"];
    const places = [null, "Lisbon", "東京", "تونس 🌴"];
    const principals = [undefined, "Field Agent 🤖", "Line\nBreak", " ", "n".repeat(300)];

    test.each(Array.from({ length: 40 }, (_, index) => index + 1))(
      "seed %i: every item is the entry it stands for, at the offsets the body has",
      (seed) => {
        const random = generator(seed);
        const pick = <T>(values: readonly T[]): T =>
          values[Math.floor(random() * values.length)] as T;
        const entries = Array.from({ length: 1 + Math.floor(random() * 30) }, (_, index) => {
          const capturedAt = new Date(2026, 5, 15, 0, index, 0).toISOString();
          const principal = pick(principals);
          const words = pick(texts);
          const onPage = random() < 0.2;
          const page = { url: `https://example.org/p/${index}`, selection: "quoted\npassage" };
          return {
            words,
            note: entry({
              id: `g-${seed}-${index}`,
              capturedAt,
              updatedAt:
                random() < 0.3 ? new Date(2026, 5, 15, 12, index).toISOString() : capturedAt,
              surface: pick(surfaces),
              placeName: pick(places),
              ...(principal === undefined ? {} : { captureContext: captureContext(principal) }),
              ...(onPage ? { page } : {}),
              text: onPage ? `${words}${browserNoteContext(page)}` : words,
            }),
          };
        });
        const { body, items, chunkBoundaries } = renderNotesDay(
          "2026-06-15",
          entries.map(({ note }) => note),
        );
        const declared = itemsOf({ content: body, items });
        expect(declared).toHaveLength(entries.length);
        expect(declared.map((item) => item.start)).toEqual(chunkBoundaries);
        let previousEnd = 0;
        declared.forEach((item, index) => {
          const { note, words } = entries[index]!;
          expect(item.id).toBe(note.id);
          expect(item.at).toBe(note.capturedAt);
          expect(item.start).toBe(index === 0 ? 0 : previousEnd + 2);
          previousEnd = item.end;
          const block = body.slice(item.start, item.end);
          expect(block.startsWith("## 00:")).toBe(true);
          expect(block.endsWith(note.text)).toBe(true);
          if (words.length === 0) {
            expect(item.textStart).toBeUndefined();
          } else {
            expect(body.slice(item.textStart, item.textEnd)).toBe(words);
            // The heading is a single line that ends before the words begin.
            expect(body.slice(item.start, item.textStart)).toMatch(/^## [^\n]*\n\n$/);
          }
          expect(item.fingerprint).toBe(itemFingerprint(words));
          const flags = item.flags ?? [];
          expect(flags.includes("fromSelf")).toBe(note.captureContext === undefined);
          expect(flags.includes("automated")).toBe(note.captureContext !== undefined);
          expect(flags.includes("edited")).toBe(note.updatedAt !== note.capturedAt);
          expect(item.author?.kind === "agent").toBe(note.captureContext !== undefined);
          expect(item.parent).toBeUndefined();
        });
        expect(previousEnd).toBe(body.length);
      },
    );
  });
});
