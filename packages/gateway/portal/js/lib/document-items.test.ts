// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import {
  continuationNeighbours,
  documentPath,
  itemAnchorId,
  itemBody,
  itemIdFromSearch,
  itemsShareOneDay,
  resolveParent,
  segmentDocument,
  textAroundWords,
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
  parent?: { id: string; documentId?: string; title?: string; at?: string };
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

  test("a day of thousands of items is cut in one pass", () => {
    const builder = body().outside("# Long day\n\n");
    for (let index = 0; index < 20_000; index += 1) {
      builder.item({ id: `m${index}` }, "[08:16] Maya Reeves: ", `Message ${index} 🎶`).outside("\n");
    }
    const { content, items } = builder.done();
    const started = performance.now();
    const segments = segmentDocument(content, items);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(segments[1].items).toHaveLength(20_000);
  });
});

describe("itemBody", () => {
  const at = "2026-03-02T08:16:00.000Z";
  const one = (facts: Partial<Item>, before: string, words?: string, after = "") => {
    const { content, items } = body().outside("# Day\n\n").item({ id: "a", at, ...facts }, before, words, after).done();
    return itemBody(content, items[0]);
  };
  const maya = { name: "Maya Reeves" };

  test.each([
    ["bracketed clock", "[08:16] Maya Reeves: "],
    ["bold clock", "**08:16** Maya Reeves: "],
    ["bare clock", "08:16 Maya Reeves: "],
    ["clock in another zone", "[17:16] Maya Reeves: "],
    ["clock in a quarter-hour zone", "[14:01] Maya Reeves: "],
    ["clock with seconds", "[08:16:42] Maya Reeves: "],
    ["twelve-hour clock", "[8:16 AM] Maya Reeves: "],
    ["full timestamp", "**2026-03-02T08:16:00.000Z** Maya Reeves: "],
    ["timestamp with an offset", "**2026-03-02T10:16:30+02:00** Maya Reeves: "],
    ["timestamp without a zone", "**2026-03-02T09:16** Maya Reeves: "],
    ["indented", "  [08:16] Maya Reeves: "],
  ])("takes out a %s heading that restates author and time", (_label, before) => {
    expect(one({ author: maya }, before, "On my way")).toMatchObject({
      quote: "",
      body: "On my way",
      attributed: true,
    });
  });

  test("keeps what the source wrote around the words", () => {
    expect(one({ author: maya }, "**08:16** Maya Reeves: [voice note 0:06] ", "Running late", " _(edited)_ _(reactions: 👍×2)_")).toMatchObject({
      quote: "",
      body: "[voice note 0:06] Running late _(edited)_ _(reactions: 👍×2)_",
      attributed: true,
    });
    expect(one({ author: maya }, "[08:16] Maya Reeves: [Audio, 0:14]: ", "I will print it")).toMatchObject({
      body: "[Audio, 0:14]: I will print it",
      attributed: true,
    });
  });

  test("an item with no words keeps its placeholder, or nothing", () => {
    expect(one({ author: maya }, "[08:16] Maya Reeves: [Document: form.pdf]")).toMatchObject({
      quote: "",
      body: "[Document: form.pdf]",
      attributed: true,
    });
    expect(one({ author: maya }, "[08:16] Maya Reeves: ")).toMatchObject({ quote: "", body: "", attributed: true });
  });

  test("quote lines before the heading are split off", () => {
    expect(
      one({ author: maya }, "> _Jamie Lopez: Who has the keys?_\n> _second line_\n[08:16] Maya Reeves: ", "I do"),
    ).toMatchObject({
      quote: "> _Jamie Lopez: Who has the keys?_\n> _second line_\n",
      body: "I do",
      attributed: true,
    });
  });

  test("a quote the author typed is words, not the source's quote line", () => {
    expect(one({}, "", "> quoted by hand\nand my answer")).toMatchObject({
      quote: "",
      body: "> quoted by hand\nand my answer",
      attributed: false,
    });
  });

  test("the reply arrow goes only with an item that answers something", () => {
    const before = "  ↳ **2026-03-02T08:16:00.000Z** Maya Reeves: ";
    expect(one({ author: maya, parent: { id: "root" } }, before, "Agreed")).toMatchObject({
      body: "Agreed",
      attributed: true,
    });
    expect(one({ author: maya }, before, "Agreed")).toMatchObject({
      quote: "",
      body: `${before}Agreed`,
      attributed: false,
    });
  });

  test.each([
    ["another name", "[08:16] Maya R.: ", maya],
    ["a name that only starts the same", "[08:16] Maya Reeves-Lin: ", maya],
    ["a handle", "**@maya-reeves** (2026-03-02T08:16Z)\n", maya],
    ["a time that cannot be the item's", "[08:20] Maya Reeves: ", maya],
    ["a timestamp of another minute", "**2026-03-02T08:17:00.000Z** Maya Reeves: ", maya],
    ["a timestamp of another day", "**2026-03-03T08:16:00.000Z** Maya Reeves: ", maya],
    ["an impossible clock", "[08:76] Maya Reeves: ", maya],
    ["no time", "Maya Reeves: ", maya],
    ["no colon", "[08:16] Maya Reeves ", maya],
    ["a topic between time and name", "**08:16** [#plans] Maya Reeves: ", maya],
    ["a note heading", "## 08:16 · Phone · Riverside Estate\n\n", { name: "You" }],
    ["no author", "[08:16] Maya Reeves: ", undefined],
    ["an author without a name", "[08:16] Maya Reeves: ", {}],
    ["an empty name", "[08:16] : ", { name: "" }],
  ])("leaves the source's line whole when it has %s", (_label, before, author) => {
    expect(one({ author }, before, "On my way")).toMatchObject({
      quote: "",
      body: `${before}On my way`,
      attributed: false,
    });
  });

  test("an item with an unreadable time keeps its line", () => {
    expect(one({ author: maya, at: "not a time" }, "[08:16] Maya Reeves: ", "Hi")).toMatchObject({
      attributed: false,
    });
  });

  test("a heading the author typed inside the words is not taken out", () => {
    expect(one({ author: maya }, "", "[08:16] Maya Reeves: said this earlier")).toMatchObject({
      quote: "",
      body: "[08:16] Maya Reeves: said this earlier",
      attributed: false,
    });
  });

  test("a system line keeps its text whole", () => {
    expect(one({ author: maya, flags: ["system"] }, "[08:16] Maya Reeves: joined")).toMatchObject({
      body: "[08:16] Maya Reeves: joined",
      attributed: false,
    });
  });

  test("names are matched as text, whatever characters they hold", () => {
    for (const name of ["A.B (C) [D]* +1 555 010-0142", "山田 太郎", "נועה 🦊", "$&^|\\"]) {
      expect(one({ author: { name } }, `[08:16] ${name}: `, "Hi")).toMatchObject({
        quote: "",
        body: "Hi",
        attributed: true,
      });
    }
    // "." in a name is a dot, not any character.
    expect(one({ author: { name: "A.B" } }, "[08:16] AxB: ", "Hi")).toMatchObject({ attributed: false });
  });

  test.each([
    ["# not a heading", "\\# not a heading"],
    ["#standup at ten", "#standup at ten"],
    ["> not a quote", "\\> not a quote"],
    ["- not a list", "\\- not a list"],
    ["* not a list", "\\* not a list"],
    ["+ not a list", "\\+ not a list"],
    ["1. not a list", "1\\. not a list"],
    ["2) not a list", "2\\) not a list"],
    ["1.5 litres", "1.5 litres"],
    ["    not code", "not code"],
    ["*emphasis* stays", "*emphasis* stays"],
    ["-5 degrees", "-5 degrees"],
  ])("words that followed a name on its line stay inline: %s", (words, expected) => {
    expect(one({ author: maya }, "[08:16] Maya Reeves: ", words).body).toBe(expected);
  });

  test("says what a line kept whole already states, so the block does not repeat it", () => {
    // A call: the line holds its own time and the other party's name.
    expect(one({ author: maya, at: "2026-03-02T09:14:00.000Z" }, "- 09:14 Incoming Phone ← Maya Reeves (4m 02s)")).toMatchObject({
      attributed: false,
      namesAuthor: true,
      namesTime: true,
    });
    // A thread comment: a handle, not the name, and a timestamp.
    expect(one({ author: maya }, "**@maya-reeves** (2026-03-02T08:16Z)\n", "Agreed")).toMatchObject({
      namesAuthor: false,
      namesTime: true,
    });
    // A conversation turn: the name and no time.
    expect(one({ author: { name: "Assistant" } }, "**Assistant**:\n", "Here it is")).toMatchObject({
      namesAuthor: true,
      namesTime: false,
    });
    // A note: its time, and nobody's name.
    expect(one({ author: { name: "Maya Reeves" } }, "## 08:16 · Phone\n\n", "Buy stamps")).toMatchObject({
      namesAuthor: false,
      namesTime: true,
    });
  });

  test("a name or time inside the words, or a time that is another moment, states nothing", () => {
    expect(one({ author: maya }, "", "Maya Reeves said 08:16 works")).toMatchObject({
      namesAuthor: false,
      namesTime: false,
    });
    expect(one({ author: maya }, "- 11:40 Incoming Phone ← ", "x")).toMatchObject({ namesTime: false });
    // Only the first time in the line is read: a duration after it is not the item's time.
    expect(one({ author: maya, at: "2026-03-02T09:30:00.000Z" }, "- 09:14 call (0:30)")).toMatchObject({ namesTime: false });
    expect(one({}, "", "words")).toMatchObject({ namesAuthor: false, namesTime: false });
  });

  test("a heading taken out states nothing more", () => {
    expect(one({ author: maya }, "[08:16] Maya Reeves: ", "Hi")).toMatchObject({
      attributed: true,
      namesAuthor: false,
      namesTime: false,
    });
  });
});

describe("textAroundWords", () => {
  test("is what the source wrote before and after the words, or the whole item without words", () => {
    const { content, items } = body()
      .outside("# Day\n\n")
      .item({ id: "a" }, "[08:16] Maya 🦊: ", "שלום 🎶", " _(edited)_")
      .outside("\n")
      .item({ id: "b" }, "[08:17] _Maya left_")
      .done();
    expect(textAroundWords(content, items[0])).toBe("[08:16] Maya 🦊:  _(edited)_");
    expect(textAroundWords(content, items[1])).toBe("[08:17] _Maya left_");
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
    ).toEqual({ kind: "document", documentId: "doc-0", itemId: "root", title: "Choir — 2026-03-01", at: root.at });
    expect(
      resolveParent({ id: "a", parent: { id: "x", documentId: "doc-0", title: 4, at: 5 } }, byId, "doc-1"),
    ).toEqual({ kind: "document", documentId: "doc-0", itemId: "x", title: "", at: null });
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
