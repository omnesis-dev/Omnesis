// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it } from "vitest";
// @ts-expect-error — portal is plain JavaScript.
import { readWatchFiringItems } from "../../lib/watch-items.js";
// @ts-expect-error — portal is plain JavaScript.
import { WatchFiringEstimateBody } from "./firing-estimate.js";
// @ts-expect-error — portal is plain JavaScript.
import { WatchFiringItems, WatchItemLink } from "./firing-items.js";

let host: HTMLElement;
let originalDocument: typeof globalThis.document | undefined;
beforeEach(() => {
  originalDocument = globalThis.document;
  const { document } = parseHTML("<html><body><main></main></body></html>");
  globalThis.document = document as unknown as Document;
  host = globalThis.document.querySelector("main")!;
});
afterEach(async () => {
  await act(() => render(null, host));
  if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
  else globalThis.document = originalDocument;
});

const DOCUMENTS = [{ id: "doc-chat", title: "Maya Reeves", sourceId: "whatsapp-messages:example" }];

it("links each item to its document at the item, with its time, author and words", () => {
  const items = readWatchFiringItems([
    {
      id: "chat+g.us:3EB0/1",
      docId: "doc-chat",
      at: "2026-05-04T08:16:00.000Z",
      author: "Maya Reeves",
      excerpt: "The invoice is attached.",
    },
    { id: "chat+g.us:3EB0/2", docId: "doc-chat", at: "2026-05-04T08:19:00.000Z" },
  ]);
  render(h(WatchFiringItems, { items, documents: DOCUMENTS }), host);
  const rows = Array.from(host.querySelectorAll(".watch-firing-item"));
  expect(rows).toHaveLength(2);
  const links = rows.map((row) => row.querySelector("a")!);
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F1",
    "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F2",
  ]);
  expect(links[0].getAttribute("title")).toBe("Open this item in “Maya Reeves”");
  expect(links[0].getAttribute("data-source")).toBe("whatsapp-messages");
  expect(links[0].querySelector(".doc-chip-title")?.textContent).toBe("Maya Reeves");
  expect(rows[0].querySelector("time")?.getAttribute("datetime")).toBe("2026-05-04T08:16:00.000Z");
  expect(rows[0].querySelector(".watch-item-author")?.textContent).toBe("From Maya Reeves");
  expect(rows[0].querySelector("q")?.textContent).toBe("The invoice is attached.");
  // The second item says only what the gateway said about it: when.
  expect(rows[1].querySelector("time")?.getAttribute("datetime")).toBe("2026-05-04T08:19:00.000Z");
  expect(rows[1].querySelector(".watch-item-author")).toBeNull();
  expect(rows[1].querySelector("q")).toBeNull();
});

it("renders nothing for a firing that names no item", () => {
  for (const items of [[], undefined, null, "m-1"]) {
    render(h(WatchFiringItems, { items, documents: DOCUMENTS }), host);
    expect(host.innerHTML).toBe("");
  }
});

it("still links an item whose document nothing describes, and prints no empty line", () => {
  const items = readWatchFiringItems([{ id: "m-1", docId: "doc-unknown" }]);
  for (const documents of [undefined, [], [null, { title: "No id" }], DOCUMENTS]) {
    render(h(WatchFiringItems, { items, documents }), host);
    const link = host.querySelector("a")!;
    expect(link.getAttribute("href")).toBe("/portal/doc/doc-unknown?item=m-1");
    expect(link.getAttribute("title")).toBe("Open this item in its document");
    expect(link.querySelector(".doc-chip-title")?.textContent).toBe("Untitled");
    expect(link.querySelector(".doc-chip-icon")).toBeNull();
    expect(link.hasAttribute("data-source")).toBe(false);
    expect(host.querySelector(".watch-match-reason")).toBeNull();
  }
});

it("names the document the gateway found the item in now, over the one recorded at firing time", () => {
  const items = readWatchFiringItems([
    { id: "m-1", docId: "doc-now", at: "2026-05-04T08:16:00.000Z", title: "Choir (part 2)" },
  ]);
  render(h(WatchFiringItems, { items, documents: [{ id: "doc-now", title: "Old title", sourceId: "whatsapp-messages:example" }] }), host);
  let link = host.querySelector("a")!;
  expect(link.querySelector(".doc-chip-title")?.textContent).toBe("Choir (part 2)");
  expect(link.getAttribute("data-source")).toBe("whatsapp-messages");
  render(h(WatchFiringItems, { items, documents: DOCUMENTS }), host);
  link = host.querySelector("a")!;
  expect(link.querySelector(".doc-chip-title")?.textContent).toBe("Choir (part 2)");
  expect(link.getAttribute("href")).toBe("/portal/doc/doc-now?item=m-1");
});

it("drops a time it cannot read and keeps the rest of the line", () => {
  const items = readWatchFiringItems([
    { id: "m-1", docId: "doc-chat", at: "yesterday-ish", excerpt: "See you at 6" },
  ]);
  render(h(WatchFiringItems, { items, documents: DOCUMENTS }), host);
  expect(host.querySelector("time")).toBeNull();
  expect(host.querySelector("q")?.textContent).toBe("See you at 6");
});

it("prints names and words in any script as text, never as markup", () => {
  const items = readWatchFiringItems([
    { id: "1", docId: "doc-chat", author: "Maya 🧑🏽‍🚀 Reeves", excerpt: "<img src=x onerror=1> 🚲💨" },
    { id: "2", docId: "doc-chat", author: "李小龍", excerpt: "請款單已寄出" },
    { id: "3", docId: "doc-chat", author: "مايا ريفز", excerpt: "الفاتورة مرفقة" },
  ]);
  render(
    h(WatchFiringItems, {
      items,
      documents: [{ id: "doc-chat", title: "家族 👨‍👩‍👧 <b>chat</b>", sourceId: "whatsapp-messages:example" }],
    }),
    host,
  );
  expect(Array.from(host.querySelectorAll(".watch-item-author")).map((node) => node.textContent)).toEqual([
    "From Maya 🧑🏽‍🚀 Reeves",
    "From 李小龍",
    "From مايا ريفز",
  ]);
  expect(Array.from(host.querySelectorAll("q")).map((node) => node.textContent)).toEqual([
    "<img src=x onerror=1> 🚲💨",
    "請款單已寄出",
    "الفاتورة مرفقة",
  ]);
  expect(host.querySelector(".doc-chip-title")?.textContent).toBe("家族 👨‍👩‍👧 <b>chat</b>");
  expect(host.querySelector("img")).toBeNull();
  expect(host.querySelector("b")).toBeNull();
});

it("a modified click on an item link is left to the browser", () => {
  render(h(WatchItemLink, { item: { id: "m-1", docId: "doc-chat" }, document: DOCUMENTS[0] }), host);
  const link = host.querySelector("a")!;
  const modified = globalThis.document.createEvent("Event");
  modified.initEvent("click", true, true);
  Object.assign(modified, { metaKey: true, button: 0 });
  link.dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
});

it("an estimate sample that names an item links to the item, and one that does not to the document", () => {
  const estimate = {
    perDay: 3,
    basis: "firings",
    samples: [
      { seq: 1, docId: "doc-chat", itemId: "chat+g.us:3EB0/1", title: "Maya Reeves", sourceId: "whatsapp-messages:example" },
      { seq: 2, docId: "doc-plan", title: "Q4 budget review", sourceId: "files:example" },
      { seq: 3, docId: "doc-plan", itemId: "", title: "Q4 budget review", sourceId: "files:example" },
      { seq: 4 },
    ],
  };
  render(h(WatchFiringEstimateBody, { estimate, watchId: "watch-example" }), host);
  const rows = Array.from(host.querySelectorAll("li"));
  expect(rows.map((row) => row.querySelector("a")?.getAttribute("href") ?? null)).toEqual([
    "/portal/doc/doc-chat?item=chat%2Bg.us%3A3EB0%2F1",
    "/portal/doc/doc-plan",
    "/portal/doc/doc-plan",
    null,
  ]);
  expect(rows[0].querySelector(".doc-chip-title")?.textContent).toBe("Maya Reeves");
});
