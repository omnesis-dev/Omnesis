// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The document page's body: item by item when the gateway serves items that
// describe it, one markdown body otherwise.

import { readFileSync } from "node:fs";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  getDocument: vi.fn(),
  getDocumentPeople: vi.fn(),
  getDocumentAttachments: vi.fn(),
  getDocumentDates: vi.fn(),
  getDocumentInboundRefs: vi.fn(),
  getDocumentOutboundRefs: vi.fn(),
  getDocumentNearDupes: vi.fn(),
  getDocumentAnnotations: vi.fn(),
  getDocumentFilterDetails: vi.fn(),
  deleteDocument: vi.fn(),
}));
const router = vi.hoisted(() => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));
const markdown = vi.hoisted(() => ({
  // Stands in for the sanitising renderer: escapes, and marks its output.
  renderMarkdown: vi.fn((text: string) =>
    text
      ? `<p class="md">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`
      : "",
  ),
}));
vi.mock("../api.js", () => api);
vi.mock("../lib/router.js", () => router);
vi.mock("../lib/markdown.js", () => markdown);
vi.mock("../components/metadata-panel.js", () => ({ MetadataPanel: () => null }));
vi.mock("../components/graph-card.js", () => ({ GraphTimelinePanel: () => null }));
vi.mock("../components/document-preview.js", () => ({ DocumentPreview: () => null }));
vi.mock("../components/attachment-strip.js", () => ({ AttachmentStrip: () => null }));
vi.mock("../lib/format.js", () => ({
  sourceIcon: () => null,
  sourceLabel: () => "Example chat",
  timeAgo: () => "Today",
  isOpenableExternalUrl: () => false,
}));
// @ts-expect-error — portal modules are plain JavaScript.
import { DocumentView } from "./document.js";

interface Item {
  id: string;
  at: string;
  start: number;
  end: number;
  textStart?: number;
  textEnd?: number;
  transcribed?: true;
  flags: string[];
  author?: Record<string, unknown>;
  parent?: Record<string, unknown>;
}

/** Builds a body and its items together, as a source does. */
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

const maya = { name: "Maya Reeves", personId: "person/maya#1", personName: "Maya Reeves" };
const self = { name: "Jamie Lopez", isSelf: true };

let host: HTMLElement;
let scrolled: string[];
let focused: string[];
let clipboard: string[];

beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  vi.stubGlobal("location", { origin: "https://gateway.example", pathname: "/portal/doc/doc-1", search: "" });
  clipboard = [];
  vi.stubGlobal("navigator", {
    clipboard: { writeText: async (text: string) => void clipboard.push(text) },
  });
  host = document.querySelector("main")!;
  scrolled = [];
  focused = [];
  const proto = parsed.window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.id);
  };
  proto.focus = function (this: HTMLElement) {
    focused.push(this.id);
  };
  vi.clearAllMocks();
  api.getDocumentPeople.mockResolvedValue({ people: [] });
  api.getDocumentAttachments.mockResolvedValue({ attachments: [] });
  api.getDocumentDates.mockResolvedValue({ dates: [] });
  api.getDocumentInboundRefs.mockResolvedValue({ items: [], nextCursor: null });
  api.getDocumentOutboundRefs.mockResolvedValue({ items: [], nextCursor: null });
  api.getDocumentNearDupes.mockResolvedValue({ edges: [], nextCursor: null });
  api.getDocumentAnnotations.mockResolvedValue({ annotations: [], nextCursor: null });
  api.getDocumentFilterDetails.mockRejectedValue(new Error("not served"));
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function show(doc: Record<string, unknown>, itemId: string | null = null) {
  api.getDocument.mockResolvedValue({ id: "doc-1", source_id: "example-chat", title: "Choir", metadata: {}, ...doc });
  await act(async () => {
    render(h(DocumentView, { id: "doc-1", itemId }), host);
  });
  await settle();
}
const blocks = () => [...host.querySelectorAll("li.doc-item")] as HTMLElement[];
const block = (id: string) => blocks().find((li) => li.id === `doc-item-${encodeURIComponent(id)}`)!;
const click = async (element: Element) => {
  const event = new window.Event("click", { bubbles: true, cancelable: true });
  await act(async () => {
    element.dispatchEvent(event);
  });
  return event;
};

describe("a document without items", () => {
  const content = "# Minutes\n\nA plain document.";
  const plain = `<div class="doc-content"><p class="md"># Minutes\n\nA plain document.</p></div>`;

  test("is one markdown body, as it is without the feature", async () => {
    await show({ content });
    expect(host.querySelector(".doc-main")!.innerHTML).toBe(plain);
    expect(markdown.renderMarkdown).toHaveBeenCalledWith(content);
  });

  test.each([
    ["an empty list", []],
    ["null", null],
    ["items that overlap", [
      { id: "a", at: "2026-03-02T08:16:00.000Z", start: 0, end: 12, flags: [] },
      { id: "b", at: "2026-03-02T08:17:00.000Z", start: 6, end: 20, flags: [] },
    ]],
    ["an item past the end of the body", [
      { id: "a", at: "2026-03-02T08:16:00.000Z", start: 0, end: 9999, flags: [] },
    ]],
    ["something that is not a list", "items"],
  ])("with %s from the gateway is the same plain body", async (_label, items) => {
    await show({ content, items });
    expect(host.querySelector(".doc-main")!.innerHTML).toBe(plain);
  });

  test("with no text at all still renders the page", async () => {
    await show({ content: null });
    expect(host.querySelector(".doc-main")!.innerHTML).toBe(`<div class="doc-content"></div>`);
    expect(host.querySelector("h1")!.textContent).toBe("Choir");
  });
});

describe("a document with items", () => {
  const chat = () =>
    body()
      .outside("# Choir — 2026-03-02\n\n")
      .item({ id: "chat:1", author: maya }, "[08:16] Maya Reeves: ", "Who has the keys?")
      .outside("\n")
      .item({ id: "chat:2", author: self, flags: ["fromSelf", "edited"], at: "2026-03-02T08:17:00.000Z", parent: { id: "chat:1", at: "2026-03-02T08:16:00.000Z" } }, "> _Maya Reeves: Who has the keys?_\n[08:17] Jamie Lopez: ", "I do")
      .outside("\n")
      .item({ id: "chat:3", author: { name: "Reminder Bot", kind: "agent" }, flags: ["automated", "mentionsSelf"], at: "2026-03-02T08:18:00.000Z" }, "[08:18] Reminder Bot: ", "Rehearsal at seven, @Jamie")
      .outside("\n")
      .item({ id: "chat:4", flags: ["system"], at: "2026-03-02T08:19:00.000Z" }, "**08:19** _David Lin joined_")
      .outside("\n")
      .item({ id: "chat:5", author: { name: "David Lin" }, flags: ["edited"], at: "2026-03-02T08:20:00.000Z" }, "[08:20] David Lin: ", "Hello all", " _(edited)_ ")
      .outside("\n\n**Total:** 5 messages\n")
      .done();

  test("renders text outside items as markdown and each item as a list entry", async () => {
    await show({ ...chat(), itemNoun: "message" });
    const main = host.querySelector(".doc-main")!;
    const outside = [...main.querySelectorAll(".doc-itemized > .doc-content")].map((el) => el.textContent);
    expect(outside).toEqual(["# Choir — 2026-03-02\n\n", "\n\n**Total:** 5 messages\n"]);
    const list = main.querySelector("ol.doc-items")!;
    expect(list.getAttribute("aria-label")).toBe("Messages in this document");
    expect([...list.children].map((li) => li.tagName)).toEqual(["LI", "LI", "LI", "LI", "LI"]);
    expect(blocks().map((li) => li.id)).toEqual([
      "doc-item-chat%3A1",
      "doc-item-chat%3A2",
      "doc-item-chat%3A3",
      "doc-item-chat%3A4",
      "doc-item-chat%3A5",
    ]);
  });

  test("marks an item whose words were spoken, for the eye and for a screen reader", async () => {
    await show(
      body()
        .item({ id: "chat:1", author: maya }, "[08:16] Maya Reeves: ", "Typed words")
        .outside("\n")
        .item({ id: "chat:2", author: maya, transcribed: true }, "[08:17] Maya Reeves: [Voice note, 0:09]: ", "Spoken words")
        .done(),
    );
    expect(host.querySelectorAll(".doc-item-voice")).toHaveLength(1);
    const mark = block("chat:2").querySelector(".doc-item-voice")!;
    expect(mark.getAttribute("role")).toBe("img");
    expect(mark.getAttribute("aria-label")).toBe("Voice note");
    expect(mark.getAttribute("title")).toBe("Voice note");
    expect(block("chat:2").getAttribute("aria-label")).toMatch(/, Voice note, Spoken words$/);
    expect(block("chat:1").getAttribute("aria-label")).not.toContain("Voice note");
  });

  test("names the author and the time itself, and leaves the source's label out", async () => {
    await show(chat());
    const first = block("chat:1");
    expect(first.querySelector(".doc-item-body")!.textContent).toBe("Who has the keys?");
    expect(first.textContent!.match(/Maya Reeves/g)).toHaveLength(1);
    expect(first.textContent).not.toContain("[08:16]");
    const time = first.querySelector("a.doc-item-time time")!;
    expect(time.getAttribute("datetime")).toBe("2026-03-02T08:16:00.000Z");
    expect(time.textContent).toMatch(/\d{1,2}:16/);
    expect(first.querySelector("a.doc-item-time")!.getAttribute("title")).toMatch(/2026/);
  });

  test.each([
    ["a handle and a time", "**@maya-reeves** (2026-03-02T11:00Z)\n"],
    ["a heading", "## 07:42 · Phone\n\n"],
    ["a label naming somebody else at another time", "[23:59] David Lin: "],
    ["a media marker", "**08:16** Maya Reeves: [voice note 0:06] "],
  ])("whatever the label says, it is left out whole: %s", async (_label, lead) => {
    await show(body().item({ id: "m", author: maya }, lead, "Agreed.").done());
    const item = block("m");
    expect(item.querySelector(".doc-item-author")!.textContent).toBe("Maya Reeves");
    expect(item.querySelector(".doc-item-time")).not.toBeNull();
    expect(item.querySelector(".doc-item-body")!.textContent).toBe("Agreed.");
    expect(item.textContent).not.toContain(lead.trim());
  });

  test("links an author to their person page and styles the owner as You", async () => {
    await show(chat());
    const author = block("chat:1").querySelector("a.doc-item-author")!;
    expect(author.textContent).toBe("Maya Reeves");
    expect(author.getAttribute("href")).toBe("/portal/people/person%2Fmaya%231");
    const event = await click(author);
    expect(event.defaultPrevented).toBe(true);
    expect(router.navigate).toHaveBeenCalledWith("/portal/people/person%2Fmaya%231");

    const mine = block("chat:2");
    expect(mine.classList.contains("doc-item-self")).toBe(true);
    const you = mine.querySelector(".doc-item-author")!;
    expect(you.tagName).toBe("SPAN");
    expect(you.textContent).toBe("You");
    expect(you.getAttribute("title")).toBe("Jamie Lopez");
  });

  test("the owner is You even when the source gave no name", async () => {
    await show(body().item({ id: "n", author: { isSelf: true }, flags: ["fromSelf"] }, "## 07:42 · Phone\n\n", "Buy stamps").done());
    expect(block("n").querySelector(".doc-item-author")!.textContent).toBe("You");
    expect(block("n").querySelector(".doc-item-body")!.textContent).toBe("Buy stamps");
  });

  test("marks automated authors, mentions and edits quietly", async () => {
    await show(chat());
    const bot = block("chat:3");
    expect(bot.querySelector(".doc-item-tag")!.textContent).toBe("bot");
    expect([...bot.querySelectorAll(".doc-item-marker")].map((el) => el.textContent)).toEqual(["mentions you"]);
    expect([...block("chat:2").querySelectorAll(".doc-item-marker")].map((el) => el.textContent)).toEqual(["edited"]);
  });

  test("an agent that is not flagged automated is tagged agent", async () => {
    await show(
      body().item({ id: "t1", author: { name: "Assistant", kind: "agent" } }, "**Assistant**:\n", "Here is a summary.").done(),
    );
    expect(block("t1").querySelector(".doc-item-tag")!.textContent).toBe("agent");
  });

  test("what the source wrote after the words follows them, muted and trimmed", async () => {
    await show(chat());
    const edited = block("chat:5");
    expect(edited.querySelector(".doc-item-body")!.textContent).toBe("Hello all");
    expect(edited.querySelector(".doc-item-trail")!.textContent).toBe("_(edited)_");
    // The source's own marker stands; the block does not add a second one.
    expect(edited.querySelector(".doc-item-marker")).toBeNull();
    expect(block("chat:1").querySelector(".doc-item-trail")).toBeNull();
  });

  test("a trail of nothing but whitespace renders nothing", async () => {
    await show(body().item({ id: "m", author: maya }, "[08:16] Maya Reeves: ", "Hello", " \n ").done());
    expect(block("m").querySelector(".doc-item-trail")).toBeNull();
  });

  test("an item with no author is its whole block, muted, with its time beside it", async () => {
    await show(chat());
    const system = block("chat:4");
    expect(system.classList.contains("doc-item-whole")).toBe(true);
    expect(system.querySelector(".doc-item-head")).toBeNull();
    expect(system.querySelector(".doc-item-author")).toBeNull();
    expect(system.querySelector(".doc-item-body")!.textContent).toBe("**08:19** _David Lin joined_");
    expect(system.querySelector("a.doc-item-time time")!.getAttribute("datetime")).toBe("2026-03-02T08:19:00.000Z");
    expect(system.querySelector("button.doc-item-copy")).not.toBeNull();
  });

  test("an item with an author but no words is its whole block too, with no byline", async () => {
    await show({
      ...body()
        .outside("# Calls — 2026-03-02\n\n**Total:** 2 calls\n\n")
        .item({ id: "call-1", at: "2026-03-02T09:14:00.000Z", author: maya }, "- 09:14 Incoming Phone ← Maya Reeves (4m 02s)")
        .outside("\n")
        .item({ id: "file-1", at: "2026-03-02T09:20:00.000Z", author: maya }, "**09:20** Maya Reeves:  [File: chart.pdf]", "")
        .outside("\n")
        .item({ id: "vm-1", at: "2026-03-02T09:30:00.000Z" }, "## 09:30 — Unknown caller (12s)\n\n", "The library closes early today.")
        .done(),
      itemNoun: "call",
    });
    const call = block("call-1");
    expect(call.classList.contains("doc-item-whole")).toBe(true);
    expect(call.querySelector(".doc-item-body")!.textContent).toBe("- 09:14 Incoming Phone ← Maya Reeves (4m 02s)");
    expect(call.querySelector(".doc-item-author")).toBeNull();
    expect(call.textContent!.match(/Maya Reeves/g)).toHaveLength(1);
    expect(call.querySelector("a.doc-item-time time")!.getAttribute("datetime")).toBe("2026-03-02T09:14:00.000Z");
    expect(block("file-1").querySelector(".doc-item-body")!.textContent).toBe("**09:20** Maya Reeves:  [File: chart.pdf]");
    expect(block("file-1").querySelector(".doc-item-author")).toBeNull();
    // Words with nobody to name: the source's heading stays with them.
    expect(block("vm-1").querySelector(".doc-item-body")!.textContent).toBe(
      "## 09:30 — Unknown caller (12s)\n\nThe library closes early today.",
    );
    expect(host.querySelector("ol.doc-items")!.getAttribute("aria-label")).toBe("Calls in this document");
  });

  test("an item with no text at all says so", async () => {
    await show(body().outside("# Day\n\n").item({ id: "e", author: maya }, "").outside("\nEnd").done());
    expect(block("e").querySelector(".doc-item-empty")!.textContent).toBe("No text");
  });

  test("an item with an unreadable time still shows its text", async () => {
    await show(body().item({ id: "n", at: "garbage", author: maya }, "", "A note").done());
    const note = block("n");
    expect(note.querySelector(".doc-item-time")).toBeNull();
    expect(note.querySelector(".doc-item-body")!.textContent).toBe("A note");
  });

  test("words inside the source's code fence are shown as typed, not as markdown or markup", async () => {
    const typed = '# Plan\n<img src=x onerror="alert(1)"> *go*';
    await show({
      ...body()
        .item({ id: "t1", author: { name: "Assistant", kind: "agent" } }, "**08:16 · Assistant**\n\n```text\n", typed, "\n```")
        .done(),
      itemNoun: "turn",
    });
    const turn = block("t1");
    const words = turn.querySelector(".doc-item-literal")!;
    expect(words.textContent).toBe(typed);
    expect(words.querySelector("p.md")).toBeNull();
    expect(host.querySelector("img")).toBeNull();
    expect(turn.querySelector(".doc-item-trail")).toBeNull();
    expect(turn.textContent).not.toContain("```");
    expect(turn.querySelector("button.doc-item-copy")!.getAttribute("aria-label")).toBe("Copy link to this turn");
  });

  test("shows the date with the time when items span several days", async () => {
    await show(
      body()
        .item({ id: "c1", at: "2026-03-02T08:16:00.000Z" }, "", "First")
        .outside("\n\n")
        .item({ id: "c2", at: "2026-03-09T08:16:00.000Z" }, "", "Second")
        .done(),
    );
    expect(block("c2").querySelector("time")!.textContent).toMatch(/Mar\s9/);
  });

  test("names and titles from the document are text, never markup", async () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    await show(
      body()
        .item({ id: "root", author: { name: hostile, personId: hostile } }, "", hostile)
        .outside("\n")
        .item({ id: "x", author: { name: "Maya Reeves" }, parent: { id: "root" } }, "", "Reply")
        .outside("\n")
        .item({ id: "y", author: maya, parent: { id: "p", documentId: "doc-0", title: hostile, authorName: hostile } }, "", "Other")
        .done(),
    );
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("script")).toBeNull();
    expect(block("root").querySelector(".doc-item-author")!.textContent).toBe(hostile);
    expect(block("root").getAttribute("aria-label")).toContain(hostile);
    expect(block("x").querySelector(".doc-item-reply a")!.textContent).toBe(`In reply to ${hostile}`);
    expect(block("x").querySelector(".doc-item-reply-excerpt")!.textContent).toBe(hostile);
    expect(block("y").querySelector(".doc-item-reply a")!.textContent).toBe(`In reply to ${hostile} in ${hostile}`);
    expect(block("root").querySelector("a.doc-item-author")!.getAttribute("href")).toBe(
      `/portal/people/${encodeURIComponent(hostile)}`,
    );
  });

  test.each([
    ["message", "Copy link to this message", "Messages in this document"],
    ["call", "Copy link to this call", "Calls in this document"],
    ["voicemail", "Copy link to this voicemail", "Voicemails in this document"],
    ["turn", "Copy link to this turn", "Turns in this document"],
    ["comment", "Copy link to this comment", "Comments in this document"],
    [undefined, "Copy link to this entry", "Entries in this document"],
    ["a word no catalog has", "Copy link to this entry", "Entries in this document"],
  ])("calls an item what its source does: %s", async (itemNoun, copyLabel, listLabel) => {
    await show({ ...chat(), itemNoun });
    expect(block("chat:1").querySelector("button.doc-item-copy")!.getAttribute("aria-label")).toBe(copyLabel);
    expect(host.querySelector("ol.doc-items")!.getAttribute("aria-label")).toBe(listLabel);
  });

  test("copies an absolute link to the item", async () => {
    await show(chat());
    const copy = block("chat:1").querySelector("button.doc-item-copy")!;
    await click(copy);
    await settle();
    expect(clipboard).toEqual(["https://gateway.example/portal/doc/doc-1?item=chat%3A1"]);
    expect(copy.getAttribute("aria-label")).toBe("Link copied");
  });

  test("an item's time is its own link", async () => {
    await show(chat());
    const time = block("chat:3").querySelector("a.doc-item-time")!;
    expect(time.getAttribute("href")).toBe("/portal/doc/doc-1?item=chat%3A3");
    await click(time);
    expect(router.navigate).toHaveBeenCalledWith("/portal/doc/doc-1?item=chat%3A3");
  });
});

describe("replies", () => {
  const thread = () =>
    body()
      .item({ id: "root", author: maya }, "", "Root   of the\nthread 🎶")
      .outside("\n")
      .item({ id: "local", author: self, parent: { id: "root", at: "2026-03-02T08:16:00.000Z", authorName: "Maya Reeves" } }, "> _Maya Reeves: Root of the thread_\n[08:16] Jamie Lopez: ", "Local reply")
      .outside("\n")
      .item({ id: "to-self", author: maya, flags: ["repliesToSelf"], parent: { id: "local" } }, "", "Back to you")
      .outside("\n")
      .item({ id: "cross", author: maya, parent: { id: "old/1#a", documentId: "doc 0/x", title: "Choir — 2026-03-01", at: "2026-03-01T19:00:00.000Z", authorName: "David Lin" } }, "> _David Lin: See you there_\n", "From yesterday")
      .outside("\n")
      .item({ id: "cross-anon", author: maya, parent: { id: "old:3", documentId: "doc-0", title: "Choir — 2026-03-01" } }, "", "To somebody yesterday")
      .outside("\n")
      .item({ id: "cross-self", author: maya, flags: ["repliesToSelf"], parent: { id: "old:2", documentId: "doc-0", authorName: "Jamie Lopez" } }, "", "Yours from yesterday")
      .outside("\n")
      .item({ id: "lost", author: maya, parent: { id: "gone" } }, "", "To something older")
      .outside("\n")
      .item({ id: "lost-self", author: maya, flags: ["repliesToSelf"], parent: { id: "gone-2" } }, "", "To something of yours")
      .outside("\n")
      .item({ id: "anon-root" }, "- 09:14 A line with nobody to name")
      .outside("\n")
      .item({ id: "to-anon", author: maya, parent: { id: "anon-root" } }, "", "Reply to nobody in particular")
      .done();
  const reply = (id: string) => block(id).querySelector(".doc-item-reply")!;

  test("a parent in this document is a link that opens it here, with how it starts", async () => {
    await show({ ...thread(), itemNoun: "message" });
    const link = reply("local").querySelector("a")!;
    expect(link.textContent).toBe("In reply to Maya Reeves");
    expect(link.getAttribute("href")).toBe("/portal/doc/doc-1?item=root");
    expect(reply("local").querySelector("time")!.getAttribute("datetime")).toBe("2026-03-02T08:16:00.000Z");
    expect(reply("local").querySelector(".doc-item-reply-excerpt")!.textContent).toBe("Root of the thread 🎶");
    const event = await click(link);
    expect(event.defaultPrevented).toBe(true);
    expect(router.navigate).toHaveBeenCalledWith("/portal/doc/doc-1?item=root");
    expect(reply("to-self").querySelector("a")!.textContent).toBe("In reply to you");
    expect(reply("to-self").querySelector(".doc-item-reply-excerpt")!.textContent).toBe("Local reply");
    expect(block("root").querySelector(".doc-item-reply")).toBeNull();
  });

  test("the source's quote line is not shown beside the reply link", async () => {
    await show(thread());
    for (const id of ["local", "cross"]) {
      expect(block(id).textContent).not.toContain("> _");
      expect(block(id).querySelector("blockquote")).toBeNull();
    }
    expect(block("local").querySelector(".doc-item-body")!.textContent).toBe("Local reply");
    expect(block("local").textContent!.match(/Root of the thread/g)).toHaveLength(1);
  });

  test.each([
    ["message", "In reply to an earlier message"],
    ["comment", "In reply to an earlier comment"],
    [undefined, "In reply to an earlier entry"],
  ])("a parent with nobody to name is an earlier %s, with no excerpt of a line that has no words", async (itemNoun, label) => {
    await show({ ...thread(), itemNoun });
    expect(reply("to-anon").querySelector("a")!.textContent).toBe(label);
    expect(reply("to-anon").querySelector(".doc-item-reply-excerpt")).toBeNull();
  });

  test("a parent in another document names its author and that document, and links to the item there", async () => {
    await show({ ...thread(), itemNoun: "message" });
    const link = reply("cross").querySelector("a")!;
    expect(link.textContent).toBe("In reply to David Lin in Choir — 2026-03-01");
    expect(link.getAttribute("href")).toBe("/portal/doc/doc%200%2Fx?item=old%2F1%23a");
    expect(reply("cross").querySelector("time")!.textContent).toMatch(/Mar\s1/);
    expect(reply("cross").querySelector(".doc-item-reply-excerpt")).toBeNull();
    await click(link);
    expect(router.navigate).toHaveBeenCalledWith("/portal/doc/doc%200%2Fx?item=old%2F1%23a");
    expect(reply("cross-anon").querySelector("a")!.textContent).toBe(
      "In reply to an earlier message in Choir — 2026-03-01",
    );
    const untitled = reply("cross-self");
    expect(untitled.querySelector("a")!.textContent).toBe("In reply to you in Untitled");
    expect(untitled.querySelector("time")).toBeNull();
  });

  test("a parent nobody can place is plain text that says it is not available here", async () => {
    await show({ ...thread(), itemNoun: "message" });
    expect(reply("lost").querySelector("a")).toBeNull();
    expect([...reply("lost").querySelectorAll("span")].map((el) => el.textContent)).toEqual([
      "In reply to an earlier message",
      "Not available here",
    ]);
    expect([...reply("lost-self").querySelectorAll("span")].map((el) => el.textContent)).toEqual([
      "In reply to you",
      "Not available here",
    ]);
  });

  test("a modified click is left to the browser", async () => {
    await show(thread());
    const event = new window.Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "metaKey", { value: true });
    await act(async () => {
      reply("local").querySelector("a")!.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(router.navigate).not.toHaveBeenCalled();
  });
});

describe("opening at an item", () => {
  const awkwardId = "!room:beeper.example/a#b@c d";
  const day = (count: number) => {
    const builder = body().outside("# Long day\n\n");
    for (let index = 0; index < count; index += 1) {
      builder
        .item({ id: index === 7 ? awkwardId : `m${index}`, author: maya }, "[08:16] Maya Reeves: ", `Message ${index}`)
        .outside("\n");
    }
    return builder.done();
  };

  test("marks the item, scrolls to it and moves keyboard focus there", async () => {
    await show(day(20), awkwardId);
    const target = block(awkwardId);
    expect(target.classList.contains("is-target")).toBe(true);
    expect(target.getAttribute("aria-current")).toBe("true");
    expect(target.getAttribute("tabindex")).toBe("-1");
    expect(scrolled).toEqual([target.id]);
    expect(focused).toEqual([target.id]);
    expect(host.querySelectorAll(".is-target")).toHaveLength(1);
    expect(target.id).not.toMatch(/\s/);
  });

  test("an item says who, when and what when focus lands on it", async () => {
    await show(
      body()
        .item({ id: "a", author: maya }, "[08:16] Maya Reeves: ", "Who has\nthe keys? 🎶", " _(edited)_")
        .outside("\n")
        .item({ id: "b", author: self, at: "2026-03-02T08:17:00.000Z" }, "[08:17] Jamie Lopez: ", "I do")
        .outside("\n")
        .item({ id: "c", at: "2026-03-02T08:19:00.000Z" }, "_David Lin joined_")
        .outside("\n")
        .item({ id: "d", at: "garbage", author: maya }, "", "x".repeat(400))
        .done(),
      "a",
    );
    expect(block("a").getAttribute("aria-label")).toMatch(/^Maya Reeves, \d{1,2}:16(\s?[AP]M)?, Who has the keys\? 🎶$/);
    expect(block("b").getAttribute("aria-label")).toMatch(/^You, \d{1,2}:17(\s?[AP]M)?, I do$/);
    expect(block("c").getAttribute("aria-label")).toMatch(/^\d{1,2}:19(\s?[AP]M)?, _David Lin joined_$/);
    expect(block("d").getAttribute("aria-label")).toBe(`Maya Reeves, ${"x".repeat(280)}…`);
  });

  test("an item already in view is marked and focused without moving the page", async () => {
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
    proto.getBoundingClientRect = () => ({ top: 200, bottom: 260, height: 60 });
    (window as unknown as { innerHeight: number }).innerHeight = 800;
    await show(day(20), "m3");
    expect(block("m3").classList.contains("is-target")).toBe(true);
    expect(scrolled).toEqual([]);
    expect(focused).toEqual(["doc-item-m3"]);
    // Under the page chrome, or past the fold, it is brought to the middle.
    proto.getBoundingClientRect = () => ({ top: 40, bottom: 100, height: 60 });
    await act(async () => {
      render(h(DocumentView, { id: "doc-1", itemId: "m4" }), host);
    });
    await settle();
    proto.getBoundingClientRect = () => ({ top: 780, bottom: 840, height: 60 });
    await act(async () => {
      render(h(DocumentView, { id: "doc-1", itemId: "m5" }), host);
    });
    await settle();
    expect(scrolled).toEqual(["doc-item-m4", "doc-item-m5"]);
  });

  test("the marked item is told apart by a bar on its edge, not by colour alone", () => {
    const css = readFileSync(new URL("../../css/document-items.css", import.meta.url), "utf8");
    expect(/\.doc-item \{[^}]*border-left: 3px solid transparent/.test(css)).toBe(true);
    expect(/\.doc-item\.is-target \{[^}]*border-left-color: var\(--accent\)/.test(css)).toBe(true);
    // Where the system paints every border, the bar is wider instead.
    expect(/forced-colors: active[^}]*\{\s*\.doc-item\.is-target \{[^}]*border-left-width/.test(css)).toBe(true);
  });

  test("moves the mark when the address names another item, and reveals once per address", async () => {
    await show(day(20), "m3");
    await act(async () => {
      render(h(DocumentView, { id: "doc-1", itemId: "m12" }), host);
    });
    await settle();
    expect(block("m3").classList.contains("is-target")).toBe(false);
    expect(block("m3").getAttribute("aria-current")).toBeNull();
    expect(block("m12").classList.contains("is-target")).toBe(true);
    expect(scrolled).toEqual(["doc-item-m3", "doc-item-m12"]);
  });

  test("clicking the link to the item already open reveals it again", async () => {
    await show(
      body()
        .item({ id: "root", author: maya }, "", "Root")
        .outside("\n")
        .item({ id: "child", author: maya, parent: { id: "root" } }, "", "Child")
        .done(),
      "root",
    );
    expect(scrolled).toEqual(["doc-item-root"]);
    await click(block("child").querySelector(".doc-item-reply a")!);
    await settle();
    expect(router.navigate).not.toHaveBeenCalled();
    expect(scrolled).toEqual(["doc-item-root", "doc-item-root"]);
  });

  test("an item the document does not hold marks nothing", async () => {
    await show(day(5), "not-here");
    expect(host.querySelector(".is-target")).toBeNull();
    expect(scrolled).toEqual([]);
    expect(blocks()).toHaveLength(5);
  });

  test("a document without items ignores the item in the address", async () => {
    await show({ content: "Plain" }, "m1");
    expect(host.querySelector(".doc-content")!.textContent).toBe("Plain");
    expect(scrolled).toEqual([]);
  });

  test("a long day paints its start first and the rest in passes", async () => {
    const long = day(2500);
    await show(long);
    const first = blocks().length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(400);
    expect(host.querySelector(".skeleton-detail")!.getAttribute("role")).toBe("status");
    for (let pass = 0; pass < 40 && blocks().length < 2500; pass += 1) {
      await act(async () => {
        // stability-ok: one step of a bounded poll that ends when every item is painted
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(blocks()).toHaveLength(2500);
    expect(host.querySelector(".skeleton-detail")).toBeNull();
    expect(blocks()[2499]!.querySelector(".doc-item-body")!.textContent).toBe("Message 2499");
    // One list for the run, however many passes filled it.
    expect(host.querySelectorAll("ol.doc-items")).toHaveLength(1);
    // Each item's text was rendered once: later passes cost earlier chunks nothing.
    const bodies = markdown.renderMarkdown.mock.calls.filter(([text]) => /^Message \d+$/.test(text));
    expect(bodies).toHaveLength(2500);
  });

  test("an item deep in a long day is revealed by the pass that brings it, once", async () => {
    await show(day(2500), "m2200");
    expect(blocks().length).toBeLessThanOrEqual(400);
    expect(scrolled).toEqual([]);
    for (let pass = 0; pass < 40 && blocks().length < 2500; pass += 1) {
      await act(async () => {
        // stability-ok: one step of a bounded poll that ends when every item is painted
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    expect(block("m2200").classList.contains("is-target")).toBe(true);
    expect(scrolled).toEqual(["doc-item-m2200"]);
    expect(focused).toEqual(["doc-item-m2200"]);
  });
});

describe("a document split into parts", () => {
  const documents = [
    { id: "day/1", part: 1 },
    { id: "day#2", part: 2 },
    { id: "day 3", part: 3 },
  ];
  const navs = () => [...host.querySelectorAll("nav.doc-parts")];

  test("says which part it is, with the parts on either side, above and below", async () => {
    await show({ content: "Middle", continuation: { part: 2, parts: 3, documents } });
    expect(navs()).toHaveLength(2);
    for (const nav of navs()) {
      expect(nav.getAttribute("aria-label")).toBe("Parts of this document");
      expect(nav.querySelector(".doc-parts-position")!.textContent).toBe("Part 2 of 3");
      const links = [...nav.querySelectorAll("a")];
      expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
        ["Previous part", "/portal/doc/day%2F1"],
        ["Next part", "/portal/doc/day%203"],
      ]);
    }
    await click(navs()[0]!.querySelectorAll("a")[1]!);
    expect(router.navigate).toHaveBeenCalledWith("/portal/doc/day%203");
  });

  test("the first part has no previous link, and a part the reader may not open has none", async () => {
    await show({ content: "First", continuation: { part: 1, parts: 3, documents: [documents[0]] } });
    const nav = navs()[0]!;
    expect(nav.querySelector(".doc-parts-position")!.textContent).toBe("Part 1 of 3");
    expect(nav.querySelectorAll("a")).toHaveLength(0);
  });

  test("a whole document has no parts bar", async () => {
    await show({ content: "Whole" });
    expect(navs()).toHaveLength(0);
    await show({ content: "Whole", continuation: { part: 1, parts: 1, documents: [] } });
    expect(navs()).toHaveLength(0);
  });

  test("an item another part holds opens that part at the item, in place of this address", async () => {
    const here = body().item({ id: "a", author: maya }, "[08:16] Maya Reeves: ", "Hi").done();
    api.getDocument.mockImplementation(async (id: string) =>
      id === "day 3"
        ? { id, ...body().item({ id: "z", author: maya }, "[23:50] Maya Reeves: ", "Night").done() }
        : id === "day/1"
          ? { id, content: "First" }
          : { id: "doc-1", source_id: "example-chat", title: "Choir", metadata: {}, ...here, continuation: { part: 2, parts: 3, documents } },
    );
    await act(async () => {
      render(h(DocumentView, { id: "doc-1", itemId: "z" }), host);
    });
    await settle();
    await settle();
    expect(router.replaceRoute).toHaveBeenCalledWith("/portal/doc/day%203?item=z");
    expect(host.querySelector(".doc-item-missing")).toBeNull();
  });

  test("an item no part holds says so, and one this part holds says nothing", async () => {
    await show(
      {
        ...body().item({ id: "a", author: maya }, "[08:16] Maya Reeves: ", "Hi").done(),
        itemNoun: "message",
        continuation: { part: 3, parts: 3, documents: [documents[2]] },
      },
      "gone",
    );
    expect(host.querySelector(".doc-item-missing")!.textContent).toBe("This message isn't in this document.");
    expect(host.querySelector(".doc-item-missing")!.getAttribute("role")).toBe("status");
    expect(router.replaceRoute).not.toHaveBeenCalled();

    await show({ ...body().item({ id: "a", author: maya }, "[08:16] Maya Reeves: ", "Hi").done() }, "a");
    expect(host.querySelector(".doc-item-missing")).toBeNull();
  });

  test("sits around an itemized body too", async () => {
    await show({
      ...body().item({ id: "a", author: maya }, "[08:16] Maya Reeves: ", "Hi").done(),
      continuation: { part: 3, parts: 3, documents },
    });
    expect(navs()).toHaveLength(2);
    expect(blocks()).toHaveLength(1);
  });
});
