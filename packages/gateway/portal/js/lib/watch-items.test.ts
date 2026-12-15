// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// Reading the items a firing names, and building the link to each. The ids
// are the kinds sources really issue: chat-scoped, with characters a URL
// gives meaning to.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
const watchItems = await import("./watch-items.js");
const { documentsWithoutItems, readWatchFiringItems, watchFiringItemHref } = watchItems;
// @ts-expect-error — portal is plain JS, no .d.ts ships alongside.
const { itemIdFromSearch } = await import("./document-items.js");

describe("readWatchFiringItems", () => {
  test("keeps the ids and time, and the author and excerpt when the gateway says them", () => {
    expect(
      readWatchFiringItems([
        { id: "m-1", docId: "doc-a", at: "2026-05-04T08:16:00.000Z" },
        {
          id: "m-2",
          docId: "doc-a",
          at: "2026-05-04T08:17:30.000Z",
          author: "  Maya Reeves ",
          excerpt: " The invoice is attached.\n",
          title: "  Choir ",
        },
      ]),
    ).toEqual([
      { id: "m-1", docId: "doc-a", at: "2026-05-04T08:16:00.000Z", author: null, excerpt: null, title: null },
      {
        id: "m-2",
        docId: "doc-a",
        at: "2026-05-04T08:17:30.000Z",
        author: "Maya Reeves",
        excerpt: "The invoice is attached.",
        title: "Choir",
      },
    ]);
  });

  test("a firing with no items, or a field that is not a list, reads as none", () => {
    for (const value of [undefined, null, "m-1", 3, {}, { 0: { id: "m", docId: "d" } }]) {
      expect(readWatchFiringItems(value)).toEqual([]);
    }
    expect(readWatchFiringItems([])).toEqual([]);
  });

  test("an entry that cannot be linked to is dropped, and the rest are kept", () => {
    expect(
      readWatchFiringItems([
        null,
        "m-1",
        ["m-1", "doc-a"],
        { id: "m-1" },
        { docId: "doc-a" },
        { id: "", docId: "doc-a" },
        { id: "m-1", docId: "" },
        { id: 7, docId: "doc-a" },
        { id: "m-9", docId: "doc-a", at: 1777882560000, author: null, excerpt: 4 },
      ]),
    ).toEqual([{ id: "m-9", docId: "doc-a", at: null, author: null, excerpt: null, title: null }]);
  });

  test("blank author and excerpt read as absent", () => {
    const [item] = readWatchFiringItems([
      { id: "m-1", docId: "doc-a", at: "", author: "   ", excerpt: "", title: " " },
    ]);
    expect(item).toEqual({ id: "m-1", docId: "doc-a", at: null, author: null, excerpt: null, title: null });
  });

  test("an item named twice is one row; the same id in another document is another", () => {
    const items = readWatchFiringItems([
      { id: "m-1", docId: "doc-a", at: "2026-05-04T08:16:00.000Z", author: "Maya Reeves" },
      { id: "m-1", docId: "doc-a", at: "2026-05-04T09:00:00.000Z", author: "Jamie Lopez" },
      { id: "m-1", docId: "doc-b", at: "2026-05-05T08:16:00.000Z" },
    ]);
    expect(items.map((item: { docId: string; author: string | null }) => [item.docId, item.author]))
      .toEqual([
        ["doc-a", "Maya Reeves"],
        ["doc-b", null],
      ]);
  });

  test("ids that only differ by where a separator falls stay distinct", () => {
    const items = readWatchFiringItems([
      { id: "b:c", docId: "a" },
      { id: "c", docId: "a:b" },
    ]);
    expect(items).toHaveLength(2);
  });

  test("names and words in other scripts and with emoji are kept whole", () => {
    const [emoji, cjk, rtl] = readWatchFiringItems([
      { id: "1", docId: "d", author: "Maya 🧑🏽‍🚀 Reeves", excerpt: "On my way 🚲💨" },
      { id: "2", docId: "d", author: "李小龍", excerpt: "請款單已寄出" },
      { id: "3", docId: "d", author: "مايا ريفز", excerpt: "الفاتورة مرفقة" },
    ]);
    expect(emoji).toMatchObject({ author: "Maya 🧑🏽‍🚀 Reeves", excerpt: "On my way 🚲💨" });
    expect(cjk).toMatchObject({ author: "李小龍", excerpt: "請款單已寄出" });
    expect(rtl).toMatchObject({ author: "مايا ريفز", excerpt: "الفاتورة مرفقة" });
  });
});

describe("watchFiringItemHref", () => {
  test("opens the document at the item", () => {
    expect(watchFiringItemHref({ id: "m-1", docId: "doc-a" })).toBe("/portal/doc/doc-a?item=m-1");
  });

  test.each([
    ["chat+g.us:3EB0/1", "chat%2Bg.us%3A3EB0%2F1"],
    ["a b&c=d#e?f", "a%20b%26c%3Dd%23e%3Ff"],
    ["100%", "100%25"],
    ["p:+15550100123;guid=7", "p%3A%2B15550100123%3Bguid%3D7"],
    ["訊息/一", "%E8%A8%8A%E6%81%AF%2F%E4%B8%80"],
    ["🧵-1", "%F0%9F%A7%B5-1"],
  ])("encodes the item id %s", (id, encoded) => {
    const href = watchFiringItemHref({ id, docId: "doc-a" });
    expect(href).toBe(`/portal/doc/doc-a?item=${encoded}`);
    // What the document page reads back out of the address is the id itself.
    expect(itemIdFromSearch(new URL(href, "https://gateway.example.com").search)).toBe(id);
  });

  test("encodes the document id as a path segment", () => {
    const href = watchFiringItemHref({ id: "m-1", docId: "whatsapp:chat+g.us/2026-05-04" });
    expect(href).toBe("/portal/doc/whatsapp%3Achat%2Bg.us%2F2026-05-04?item=m-1");
    expect(new URL(href, "https://gateway.example.com").pathname.split("/")).toHaveLength(4);
  });
});

describe("documentsWithoutItems", () => {
  const documents = [
    { id: "doc-a", title: "Maya Reeves", sourceId: "whatsapp-messages" },
    { id: "doc-b", title: "Q4 budget review", sourceId: "gmail" },
  ];

  test("drops the documents an item already links to", () => {
    const items = readWatchFiringItems([{ id: "m-1", docId: "doc-a" }]);
    expect(documentsWithoutItems(documents, items)).toEqual([documents[1]]);
  });

  test("keeps every document of a firing with no items", () => {
    expect(documentsWithoutItems(documents, [])).toEqual(documents);
  });

  test("a missing or malformed document list reads as none", () => {
    expect(documentsWithoutItems(undefined, [])).toEqual([]);
    expect(documentsWithoutItems([null, "doc-a", documents[1]], [])).toEqual([documents[1]]);
  });
});
