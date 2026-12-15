// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import {
  continuationNeighbours,
  documentPath,
  excerptOf,
  itemAnchorId,
  itemIdFromSearch,
  itemNounKey,
  itemParts,
  itemsShareOneDay,
  itemWords,
  resolveParent,
  segmentDocument,
  // @ts-expect-error — portal modules are plain JavaScript.
} from "./document-items.js";

interface Item {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  flags: string[];
  author?: { name?: string; isSelf?: true; kind?: "agent"; personId?: string };
  parent?: { id: string; documentId?: string; title?: string; at?: string; authorName?: string };
}

/**
 * Builds a body and its items the way a source does: `outside` text between
 * items, and for each item what precedes its words, the words, and what
 * follows them.
 */
function body() {
  let content = "";
  const items: Item[] = [];
  const api = {
    outside(text: string) {
      content += text;
      return api;
    },
    item(facts: Partial<Item> & { id: string }, before: string, words?: string, after = "") {
      const start = content.length;
      content += before;
      const item: Item = { at: "2026-03-02T08:16:00.000Z", flags: [], ...facts, start, end: 0 };
      if (words !== undefined) {
        item.textStart = content.length;
        content += words;
        item.textEnd = content.length;
      }
      content += after;
      item.end = content.length;
      items.push(item);
      return api;
    },
    done: () => ({ content, items }),
  };
  return api;
}

const texts = (content: string, items: Item[]) =>
  items.map((item) => content.slice(item.textStart, item.textEnd));

describe("segmentDocument", () => {
  test("cuts a body into the text outside its items and runs of items", () => {
    const { content, items } = body()
      .outside("# Choir — 2026-03-02\n\n")
      .item({ id: "a" }, "[08:16] Maya Reeves: ", "On my way")
      .outside("\n")
      .item({ id: "b" }, "[08:17] Jamie Lopez: ", "See you there")
      .outside("\n\n## Afternoon\n\n")
      .item({ id: "c" }, "[14:02] Maya Reeves: ", "Back home")
      .outside("\n\n**Total:** 3 messages\n")
      .done();
    const segments = segmentDocument(content, items);
    expect(segments.map((segment: { kind: string }) => segment.kind)).toEqual([
      "text",
      "items",
      "text",
      "items",
      "text",
    ]);
    expect(segments[0].text).toBe("# Choir — 2026-03-02\n\n");
    expect(segments[1].items.map((item: Item) => item.id)).toEqual(["a", "b"]);
    expect(segments[2].text).toBe("\n\n## Afternoon\n\n");
    expect(segments[3].items.map((item: Item) => item.id)).toEqual(["c"]);
    expect(segments[4].text).toBe("\n\n**Total:** 3 messages\n");
  });

  test("a body that is nothing but items is one run, and whitespace between items is dropped", () => {
    const { content, items } = body()
      .item({ id: "a" }, "", "one")
      .outside("\n\n  \n")
      .item({ id: "b" }, "", "two")
      .outside("\n")
      .done();
    expect(segmentDocument(content, items)).toEqual([{ kind: "items", items }]);
  });

  test("offsets are UTF-16 units: emoji, CJK, right-to-left and combining text keep their ranges", () => {
    const words = ["🎶✨ ready!! 👨‍👩‍👧‍👦", "明日は晴れるといいね", "שכחתי את המפה בבית", "مرحبا بالجميع", "été 🏳️‍🌈"];
    const builder = body().outside("# 合唱団 🎼 — 2026-03-02\n\n");
    words.forEach((text, index) => builder.item({ id: `m${index}` }, `[08:1${index}] 𝓜aya 🦊: `, text).outside("\n"));
    const { content, items } = builder.done();
    const segments = segmentDocument(content, items);
    expect(segments).toHaveLength(2);
    expect(texts(content, segments[1].items)).toEqual(words);
    // Every piece put back in order is the body, bar the whitespace between items.
    const rebuilt = segments
      .map((segment: { kind: string; text?: string; items?: Item[] }) =>
        segment.kind === "text"
          ? segment.text
          : segment.items!.map((item) => content.slice(item.start, item.end)).join("\n"),
      )
      .join("");
    expect(rebuilt + "\n").toBe(content);
  });

  test("an item may be empty and may touch its neighbour", () => {
    const content = "ab";
    const items = [
      { id: "a", at: "", start: 0, end: 1, flags: [] },
      { id: "b", at: "", start: 1, end: 1, flags: [] },
      { id: "c", at: "", start: 1, end: 2, flags: [] },
    ];
    expect(segmentDocument(content, items)).toEqual([{ kind: "items", items }]);
  });

  test.each([
    ["no items field", undefined],
    ["null", null],
    ["an empty list", []],
    ["not a list", { 0: { id: "a", start: 0, end: 1 } }],
  ])("a document with %s has no segments", (_label, items) => {
    expect(segmentDocument("Some text", items)).toBeNull();
  });

  test("content that is not text has no segments", () => {
    expect(segmentDocument(null, [{ id: "a", start: 0, end: 0 }])).toBeNull();
  });

  const good = { id: "a", at: "2026-03-02T08:16:00.000Z", start: 0, end: 4, flags: [] };
  test.each([
    ["an end past the body", [{ ...good, end: 99 }]],
    ["a negative start", [{ ...good, start: -1 }]],
    ["an end before its start", [{ ...good, start: 3, end: 2 }]],
    ["a fractional offset", [{ ...good, end: 2.5 }]],
    ["an offset that is not a number", [{ ...good, start: "0" }]],
    ["a missing offset", [{ id: "a", at: good.at, end: 4, flags: [] }]],
    ["NaN", [{ ...good, end: Number.NaN }]],
    ["overlapping items", [good, { ...good, id: "b", start: 2, end: 6 }]],
    ["items out of body order", [{ ...good, start: 5, end: 8 }, { ...good, id: "b" }]],
    ["a repeated id", [good, { ...good, start: 4, end: 6 }]],
    ["an empty id", [{ ...good, id: "" }]],
    ["an id that is not text", [{ ...good, id: 7 }]],
    ["a null item", [null]],
    ["words starting before the item", [{ ...good, start: 2, textStart: 1, textEnd: 3 }]],
    ["words ending after the item", [{ ...good, textStart: 1, textEnd: 5 }]],
    ["words ending before they start", [{ ...good, textStart: 3, textEnd: 2 }]],
    ["half a words range", [{ ...good, textStart: 1 }]],
    ["a words offset that is not a number", [{ ...good, textStart: "1", textEnd: 2 }]],
  ])("%s falls back to the plain body", (_label, items) => {
    expect(segmentDocument("0123456789", items)).toBeNull();
  });

  test("an offset inside a surrogate pair falls back to the plain body", () => {
    const content = "a🎶b";
    expect(segmentDocument(content, [{ ...good, start: 0, end: 2 }])).toBeNull();
    expect(segmentDocument(content, [{ ...good, start: 2, end: 4 }])).toBeNull();
    expect(segmentDocument(content, [{ ...good, start: 0, end: 4, textStart: 2, textEnd: 3 }])).toBeNull();
    expect(segmentDocument(content, [{ ...good, start: 0, end: 4, textStart: 1, textEnd: 2 }])).toBeNull();
    expect(segmentDocument(content, [{ ...good, start: 1, end: 3 }])).not.toBeNull();
  });

  test("a null words range is the same as none", () => {
    expect(
      segmentDocument("0123", [{ ...good, textStart: null, textEnd: null }]),
    ).not.toBeNull();
  });

  test("a day of thousands of items is cut whole", () => {
    const builder = body().outside("# Long day\n\n");
    for (let index = 0; index < 20_000; index += 1) {
      builder.item({ id: `m${index}` }, "[08:16] Maya Reeves: ", `Message ${index} 🎶`).outside("\n");
    }
    const { content, items } = builder.done();
    const segments = segmentDocument(content, items);
    expect(segments[1].items).toHaveLength(20_000);
  });
});

describe("itemParts", () => {
  const maya = { name: "Maya Reeves" };
  const one = (facts: Partial<Item>, before: string, words?: string, after = "") => {
    const { content, items } = body()
      .outside("# Choir\n\n")
      .item({ id: "m", ...facts }, before, words, after)
      .outside("\n")
      .done();
    return { content, item: items[0]!, parts: itemParts(content, items[0]) };
  };

  test.each([
    ["a bracketed time and name", "[08:16] Maya Reeves: "],
    ["a bold instant and name", "**2026-03-02T08:16:00.000Z** Maya Reeves: "],
    ["a handle and a time on a line of its own", "**@maya-reeves** (2026-03-02T08:16Z)\n"],
    ["a heading", "## 08:16 · Phone\n\n"],
    ["a quote line and a threaded heading", "> _Jamie Lopez: Who has the keys?_\n  ↳ **08:16** Maya Reeves: "],
    ["a media marker", "**08:16** Maya Reeves: [voice note 0:06] "],
    ["a label that names somebody else", "[23:59] David Lin: "],
    ["nothing", ""],
  ])("an authored item with words leaves the lead out whole: %s", (_label, lead) => {
    expect(one({ author: maya }, lead, "I do").parts).toEqual({
      kind: "authored",
      words: "I do",
      literal: false,
      trail: "",
    });
  });

  test("the owner's item counts as authored with no name at all", () => {
    expect(one({ author: { isSelf: true } }, "[08:16] You: ", "On my way").parts.kind).toBe("authored");
  });

  test("the trail is what follows the words, trimmed, or nothing", () => {
    expect(one({ author: maya }, "[08:16] Maya Reeves: ", "Hello", " _(edited)_").parts.trail).toBe("_(edited)_");
    expect(
      one({ author: maya }, "[08:16] Maya Reeves: ", "The map", " [image: map.png] _(reactions: 👍×2 ❤️)_\n").parts.trail,
    ).toBe("[image: map.png] _(reactions: 👍×2 ❤️)_");
    expect(one({ author: maya }, "[08:16] Maya Reeves: ", "Hello", " \n\t ").parts.trail).toBe("");
  });

  test.each([
    ["no author", {}, "## 13:22 — Unknown caller (12s)\n\n", "The library closes early today."],
    ["no words range", { author: maya }, "- 09:14 Incoming Phone ← Maya Reeves, missed", undefined],
    ["an empty words range", { author: maya }, "**08:16** Maya Reeves:  [File: chart.pdf]", ""],
    ["neither", { flags: ["system"] }, "**08:19** _David Lin joined_", undefined],
  ])("an item with %s is its whole block as the source wrote it", (_label, facts, before, words) => {
    const { content, item, parts } = one(facts, before, words, words === "" ? " tail" : "");
    expect(parts).toEqual({ kind: "whole", text: content.slice(item.start, item.end) });
    expect(parts.text.startsWith(before)).toBe(true);
  });

  test("words that start partway through a line stay a paragraph", () => {
    const inline = (words: string) => one({ author: maya }, "[08:16] Maya Reeves: ", words).parts.words;
    expect(inline("# not a heading")).toBe("\\# not a heading");
    expect(inline("> not a quote")).toBe("\\> not a quote");
    expect(inline("- not a list")).toBe("\\- not a list");
    expect(inline("1. not a list")).toBe("1\\. not a list");
    expect(inline("#hashtag stays")).toBe("#hashtag stays");
    expect(inline("plain *words*")).toBe("plain *words*");
  });

  test("words that start a line are markdown as written", () => {
    const block = (words: string) => one({ author: maya }, "**@maya-reeves** (2026-03-02T08:16Z)\n", words).parts.words;
    expect(block("# A heading")).toBe("# A heading");
    expect(block("- one\n- two")).toBe("- one\n- two");
    expect(one({ author: maya }, "", "> quoted", "").parts.words).toBe("> quoted");
  });

  test("words the source set inside a code fence are literal, and the fence is not the trail", () => {
    const turn = one({ author: { name: "Assistant", kind: "agent" } }, "**08:16 · Assistant**\n\n```text\n", "# Plan\n<b>1.</b> go", "\n```");
    expect(turn.parts).toEqual({ kind: "authored", words: "# Plan\n<b>1.</b> go", literal: true, trail: "" });
    const longer = one({ author: maya }, "**08:16 · Maya**\n\n`````text\n", "```js\ncode\n```", "\n`````\n_(edited)_");
    expect(longer.parts).toEqual({ kind: "authored", words: "```js\ncode\n```", literal: true, trail: "_(edited)_" });
    const tildes = one({ author: maya }, "~~~\n", "as typed", "\n~~~");
    expect(tildes.parts.literal).toBe(true);
  });

  test("a fence that is not closed after the words, or closed by a shorter one, is not a fence", () => {
    expect(one({ author: maya }, "```text\n", "words", "").parts.literal).toBe(false);
    expect(one({ author: maya }, "````text\n", "words", "\n```").parts.literal).toBe(false);
    expect(one({ author: maya }, "[08:16] Maya Reeves: ", "words", "\n```").parts.literal).toBe(false);
  });

  test("emoji, CJK, right-to-left and combining text come through whole", () => {
    for (const words of ["🎶✨ ready!! 👨‍👩‍👧‍👦", "明日は晴れるといいね", "שכחתי את המפה בבית", "مرحبا بالجميع", "été 🏳️‍🌈"]) {
      const { parts } = one({ author: { name: "田中 たくみ 🍵" } }, "**08:16** 田中 たくみ 🍵: ", words, " _(👍🏽)_");
      expect(parts).toEqual({ kind: "authored", words, literal: false, trail: "_(👍🏽)_" });
    }
  });
});

describe("itemWords and excerptOf", () => {
  test("an item's words are its words range, or nothing", () => {
    const { content, items } = body()
      .item({ id: "a" }, "[08:16] Maya: ", "Hello 👋", " _(edited)_")
      .item({ id: "b" }, "- 09:14 Incoming")
      .item({ id: "c" }, "x", "")
      .done();
    expect(items.map((item) => itemWords(content, item))).toEqual(["Hello 👋", "", ""]);
  });

  test("an excerpt is one line, cut on a character", () => {
    expect(excerptOf("  Two\n\nlines\tof   text ")).toBe("Two lines of text");
    expect(excerptOf("")).toBe("");
    expect(excerptOf("abcdef", 6)).toBe("abcdef");
    expect(excerptOf("abcdefg", 6)).toBe("abcdef…");
    expect(excerptOf("ab cdefg", 3)).toBe("ab…");
    expect(excerptOf("🎶🎶🎶🎶", 4)).toBe("🎶🎶🎶🎶");
    expect(excerptOf("🎶🎶🎶🎶🎶", 4)).toBe("🎶🎶🎶🎶…");
    expect(excerptOf("明日は晴れるといいね", 3)).toBe("明日は…");
    expect(excerptOf("שכחתי את המפה", 5)).toBe("שכחתי…");
  });

  test("a very long text is cut without a lone half of a pair", () => {
    for (const lead of ["", "a"]) {
      const cut = excerptOf(lead + "🎶".repeat(5000), 2000);
      expect(cut.endsWith("…")).toBe(true);
      expect(cut.isWellFormed()).toBe(true);
      expect(Array.from(cut).length).toBeLessThanOrEqual(2001);
    }
  });
});

describe("itemNounKey", () => {
  test("a noun the catalogs know is itself; none, or another, is the generic entry", () => {
    for (const noun of ["message", "call", "voicemail", "turn", "comment", "entry"]) {
      expect(itemNounKey(noun)).toBe(noun);
    }
    for (const noun of [undefined, null, "", "note", "Message", 7, "constructor"]) {
      expect(itemNounKey(noun)).toBe("entry");
    }
  });
});

describe("addresses", () => {
  const awkward = [
    "plain",
    "chat:17",
    "!room:beeper.example:!room:beeper.example:17",
    "a/b/c",
    "a#b",
    "user@example.com",
    "100%",
    "a b\tc",
    "?item=x&y=z",
    "a+b",
    "é🎶明",
    "../access",
  ];

  test.each(awkward)("an item id survives the address and back: %s", (itemId) => {
    const url = new URL(documentPath("doc-1", itemId), "https://gateway.example");
    expect(url.pathname).toBe("/portal/doc/doc-1");
    expect(url.hash).toBe("");
    expect(itemIdFromSearch(url.search)).toBe(itemId);
  });

  test.each(awkward)("a document id survives the path and back: %s", (documentId) => {
    const url = new URL(documentPath(documentId, "item:1"), "https://gateway.example");
    const match = /^\/portal\/doc\/(.+)$/.exec(url.pathname)!;
    expect(decodeURIComponent(match[1]!)).toBe(documentId);
    expect(itemIdFromSearch(url.search)).toBe("item:1");
  });

  test("a document address without an item has no query", () => {
    expect(documentPath("doc 1")).toBe("/portal/doc/doc%201");
    expect(documentPath("doc-1", null)).toBe("/portal/doc/doc-1");
    expect(documentPath("doc-1", "")).toBe("/portal/doc/doc-1");
  });

  test("an address names an item only with a non-empty ?item=", () => {
    expect(itemIdFromSearch("")).toBeNull();
    expect(itemIdFromSearch("?item=")).toBeNull();
    expect(itemIdFromSearch("?other=1")).toBeNull();
    expect(itemIdFromSearch("?item=a&item=b")).toBe("a");
    expect(itemIdFromSearch("?x=1&item=a%3Ab")).toBe("a:b");
  });

  test("an anchor holds no whitespace and differs per id", () => {
    const anchors = awkward.map(itemAnchorId);
    for (const anchor of anchors) expect(anchor).toMatch(/^doc-item-\S+$/);
    expect(new Set(anchors).size).toBe(awkward.length);
  });
});

describe("resolveParent", () => {
  const root = { id: "root", at: "2026-03-02T08:00:00.000Z" };
  const byId = new Map([[root.id, root]]);

  test("an item that answers nothing has no parent", () => {
    expect(resolveParent({ id: "a" }, byId, "doc-1")).toBeNull();
    expect(resolveParent({ id: "a", parent: null }, byId, "doc-1")).toBeNull();
    expect(resolveParent({ id: "a", parent: { id: 7 } }, byId, "doc-1")).toBeNull();
  });

  test("a parent in this document is that item", () => {
    expect(resolveParent({ id: "a", parent: { id: "root" } }, byId, "doc-1")).toEqual({ kind: "local", item: root });
  });

  test("a parent the gateway places in this same document is local", () => {
    expect(
      resolveParent({ id: "a", parent: { id: "root", documentId: "doc-1" } }, byId, "doc-1"),
    ).toEqual({ kind: "local", item: root });
  });

  test("a parent in another document carries that document", () => {
    expect(
      resolveParent(
        { id: "a", parent: { id: "root", documentId: "doc-0", title: "Choir — 2026-03-01", at: root.at } },
        byId,
        "doc-1",
      ),
    ).toEqual({ kind: "document", documentId: "doc-0", itemId: "root", title: "Choir — 2026-03-01", at: root.at, authorName: "" });
    expect(
      resolveParent({ id: "a", parent: { id: "root", documentId: "doc-0", authorName: "Maya Reeves" } }, byId, "doc-1"),
    ).toMatchObject({ kind: "document", authorName: "Maya Reeves" });
    expect(
      resolveParent({ id: "a", parent: { id: "x", documentId: "doc-0", title: 4, at: 5 } }, byId, "doc-1"),
    ).toEqual({ kind: "document", documentId: "doc-0", itemId: "x", title: "", at: null, authorName: "" });
  });

  test("a parent nobody can place is unknown", () => {
    expect(resolveParent({ id: "a", parent: { id: "gone" } }, byId, "doc-1")).toEqual({ kind: "unknown" });
    expect(resolveParent({ id: "a", parent: { id: "gone", documentId: "" } }, byId, "doc-1")).toEqual({ kind: "unknown" });
  });

  test("an item naming itself as parent is unknown, not a loop", () => {
    const self = { id: "loop", parent: { id: "loop" } };
    expect(resolveParent(self, new Map([["loop", self]]), "doc-1")).toEqual({ kind: "unknown" });
  });
});

describe("itemsShareOneDay", () => {
  test("is true for one day, false across days, and ignores unreadable times", () => {
    expect(itemsShareOneDay([])).toBe(true);
    expect(itemsShareOneDay([{ at: "2026-03-02T10:00:00.000Z" }, { at: "2026-03-02T10:05:00.000Z" }])).toBe(true);
    expect(itemsShareOneDay([{ at: "2026-03-02T10:00:00.000Z" }, { at: "2026-03-05T10:00:00.000Z" }])).toBe(false);
    expect(itemsShareOneDay([{ at: "2026-03-02T10:00:00.000Z" }, { at: "nonsense" }, {}])).toBe(true);
  });
});

describe("continuationNeighbours", () => {
  const documents = [
    { id: "p1", part: 1 },
    { id: "p2", part: 2 },
    { id: "p3", part: 3 },
  ];

  test("names the parts on either side", () => {
    expect(continuationNeighbours({ part: 2, parts: 3, documents })).toEqual({ part: 2, parts: 3, previousId: "p1", nextId: "p3" });
    expect(continuationNeighbours({ part: 1, parts: 3, documents })).toEqual({ part: 1, parts: 3, previousId: null, nextId: "p2" });
    expect(continuationNeighbours({ part: 3, parts: 3, documents })).toEqual({ part: 3, parts: 3, previousId: "p2", nextId: null });
  });

  test("a part the reader may not open has no link", () => {
    expect(continuationNeighbours({ part: 2, parts: 3, documents: [documents[1]] })).toEqual({
      part: 2,
      parts: 3,
      previousId: null,
      nextId: null,
    });
    expect(continuationNeighbours({ part: 2, parts: 3 })).toMatchObject({ previousId: null, nextId: null });
    expect(
      continuationNeighbours({ part: 2, parts: 3, documents: [null, { id: 4, part: 1 }, { id: "p3", part: "3" }] }),
    ).toMatchObject({ previousId: null, nextId: null });
  });

  test.each([
    ["nothing", undefined],
    ["null", null],
    ["a whole document", { part: 1, parts: 1, documents }],
    ["a part past the count", { part: 4, parts: 3, documents }],
    ["part zero", { part: 0, parts: 3, documents }],
    ["numbers as text", { part: "2", parts: "3", documents }],
  ])("%s is not a split document", (_label, continuation) => {
    expect(continuationNeighbours(continuation)).toBeNull();
  });
});
