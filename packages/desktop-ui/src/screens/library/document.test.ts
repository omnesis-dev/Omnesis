// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestApp } from "../../testing/harness.js";
import { StubLibrary, readyState, refusal } from "../../testing/library-stub.js";
import { openDocument } from "../links.js";
import type { App } from "../../app/app.js";

const SOURCE = "chat:maya@example.com";
const HEAD = "# Weekend plans\n\n";
const LINES = [
  "[09:00] Maya Reeves: Shall we walk?",
  "[09:05] You: Yes, at ten.",
  "[09:07] Maya Reeves: Great",
];
const content = HEAD + LINES.join("\n");
const at = (index: number): { start: number; end: number; textStart: number; textEnd: number } => {
  const start = HEAD.length + LINES.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0);
  const end = start + LINES[index]!.length;
  return { start, end, textStart: start + LINES[index]!.indexOf(": ") + 2, textEnd: end };
};
const maya = { name: "Maya Reeves", personId: "p-maya", personName: "Maya Reeves" };
const items = [
  { id: "m1", at: "2026-03-01T09:00:00Z", ...at(0), flags: [], author: maya },
  {
    id: "m2",
    at: "2026-03-01T09:05:00Z",
    ...at(1),
    flags: ["fromSelf", "edited"],
    author: { name: "You", isSelf: true },
    parent: { id: "m1" },
  },
  {
    id: "m3",
    at: "2026-03-01T09:07:00Z",
    ...at(2),
    flags: ["mentionsSelf"],
    author: maya,
    parent: { id: "old", documentId: "doc-old", title: "Last week", authorName: "David Lin" },
  },
];
const metadata = (value: object): string =>
  JSON.stringify({ documentType: "conversation", ...value });
const chat = {
  id: "doc-1",
  source_id: SOURCE,
  external_id: "chat-1",
  title: "Weekend plans",
  content,
  metadata: metadata({ sourceUrl: "https://chat.example.com/1" }),
  source_created_at: "2026-03-01T09:00:00Z",
  items,
  itemNoun: "message",
};
const plain = (extra: object = {}) => ({
  id: "doc-1",
  source_id: SOURCE,
  title: "A note",
  content: "See [the plan](https://example.org/plan).",
  metadata: metadata({}),
  ...extra,
});

/** Six coloured dots, which fill the room of a picture. */
const PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAHUlEQVR42mPo33Fv37XX366tYojpyqtYULViVwsAf80L59puvBsAAAAASUVORK5CYII=",
  "base64",
);

let library: StubLibrary;
let opened: App | undefined;

async function open(id = "doc-1", item?: string) {
  const harness = await openTestApp(readyState);
  opened = harness.app;
  harness.app.show("search");
  openDocument(harness.app, id, { item });
  await harness.ui.settle();
  return harness;
}

beforeEach(() => {
  library = new StubLibrary();
  library.on("GET", "/documents/doc-1", chat);
});
afterEach(async () => {
  await opened?.close();
  opened = undefined;
  library.restore();
});

describe("a document", () => {
  it("shows its text by author and time, without repeating the title", async () => {
    const { ui } = await open();
    expect(ui.page.props).toMatchObject({
      title: "Weekend plans",
      subtitle: "Chat · Conversation · 1 Mar 2026, 09:00",
    });
    expect(ui.get("document-item-author-0").props.spans).toMatchObject([
      { text: "Maya Reeves", link: "p-maya" },
      {},
      { text: "09:00" },
    ]);
    expect(ui.get("document-item-author-1").props.spans).toMatchObject([
      { text: "You" },
      {},
      { text: "09:05 · Edited" },
    ]);
    expect(ui.text()).toContain("Mentions you");
    const headings = ui
      .all()
      .filter((node) => JSON.stringify(node.props.blocks ?? "").includes("heading"));
    expect(headings).toEqual([]);
  });

  it("marks an item whose words were spoken", async () => {
    library.on("GET", "/documents/doc-1", {
      ...chat,
      items: items.map((item, index) => (index === 1 ? { ...item, transcribed: true } : item)),
    });
    const { ui } = await open();
    expect(ui.get("document-item-voice-note-1").props).toMatchObject({
      icon: { symbol: "microphone" },
      description: "Voice note",
    });
    expect(ui.get("document-item-author-1").props.spans).toMatchObject([{ text: "You" }, {}, {}]);
    expect(ui.find("document-item-voice-note-0")).toBeUndefined();
  });

  it("opens the author of an item", async () => {
    const { ui } = await open();
    await ui.act("document-item-author-0", "link", "p-maya");
    expect(library.to("GET", "/people/p-maya")).toHaveLength(1);
  });

  it("follows a reply inside the document and into another one", async () => {
    library.on("GET", "/documents/doc-old", { ...chat, id: "doc-old", title: "Last week" });
    const { ui } = await open();
    expect(ui.get("document-item-reply-1").props.spans).toMatchObject([
      { text: "In reply to Maya Reeves" },
      { text: " · Shall we walk?" },
    ]);
    await ui.act("document-item-reply-1", "link", "reply");
    expect(ui.find("document-linked-item")).toBeDefined();
    expect(ui.get("document-item-other-reply-2").props.spans).toMatchObject([
      { text: "In reply to David Lin in Last week" },
    ]);
    await ui.act("document-item-other-reply-2", "link", "reply");
    expect(ui.page.props.title).toBe("Last week");
    expect(ui.text()).toContain("The original message isn’t available here.");
  });

  it("starts at the item a link names and offers what came before", async () => {
    const { ui } = await open("doc-1", "m3");
    expect(ui.find("document-linked-item")).toBeDefined();
    expect(ui.find("document-item-author-0")).toBeUndefined();
    await ui.act("document-earlier");
    expect(ui.find("document-item-author-0")).toBeDefined();
    expect(ui.find("document-earlier")).toBeUndefined();
  });

  it("finds an item that moved to another part of the document", async () => {
    const continuation = {
      part: 1,
      parts: 2,
      documents: [
        { id: "doc-1", part: 1 },
        { id: "doc-2", part: 2 },
      ],
    };
    library.on("GET", "/documents/doc-1", plain({ continuation }));
    library.on("GET", "/documents/doc-2", {
      ...chat,
      id: "doc-2",
      continuation: { ...continuation, part: 2 },
    });
    const { ui } = await open("doc-1", "m1");
    expect(ui.page.props.title).toBe("Weekend plans");
    await ui.act("document-previous-part-end");
    expect(ui.page.props.title).toBe("A note");
    expect(ui.text()).toContain("Part 1 of 2");
  });

  it("shows the body whole when its items don’t describe it", async () => {
    library.on("GET", "/documents/doc-1", {
      ...chat,
      items: [{ ...items[0], end: content.length + 10 }],
    });
    const { ui } = await open();
    expect(ui.get("chat-document-content").kind).toBe("richText");
  });

  it("opens a link in the library when the document is there, and outside otherwise", async () => {
    library.on("GET", "/documents/doc-1", plain());
    library.on("GET", "/documents/doc-1/refs/outbound", {
      items: [
        {
          linkType: "url",
          rawTarget: "https://example.org/plan",
          normalizedTarget: "example.org/plan",
          targetDocId: "doc-plan",
          targetTitle: "The plan",
          targetSourceId: "web:example",
        },
        {
          linkType: "url",
          rawTarget: "https://example.org/other",
          normalizedTarget: "example.org/other",
        },
      ],
      pageInfo: { hasMore: false },
    });
    library.on("GET", "/documents/doc-plan", plain({ id: "doc-plan", title: "The plan" }));
    const { app, ui } = await open();
    await ui.act("document-outside-url:example.org/other");
    expect(ui.calls.at(-1)).toMatchObject({
      method: "openUrl",
      params: { url: "https://example.org/other" },
    });
    await ui.act("chat-document-content", "link", "https://example.org/plan");
    expect(ui.page.props.title).toBe("The plan");
    app.nav.back();
    await ui.settle();
    await ui.act("chat-document-content", "link", "javascript:alert(1)");
    expect(ui.calls.filter((call) => call.method === "openUrl")).toHaveLength(1);
  });

  it("opens attachments in the application and lists every file with its state", async () => {
    library.on(
      "GET",
      "/documents/doc-1",
      plain({
        metadata: metadata({
          extra: {
            attachments: [
              { filename: "b.pdf", mimeType: "application/pdf", size: 1200, attachmentId: "b" },
              { filename: "a.jpg", mimeType: "image/jpeg", extracted: true, attachmentId: "a" },
              { filename: "deck", reason: "reference-only", url: "https://example.com/deck" },
              { filename: "c.txt", extracted: true },
            ],
          },
        }),
      }),
    );
    library.on("GET", "/documents/doc-1/attachments", {
      attachments: [
        {
          id: "file-a",
          title: "a.jpg",
          attachmentId: "a",
          mimeType: "image/jpeg",
          sizeBytes: 2000,
          preview: { url: "/documents/file-a/preview" },
        },
      ],
    });
    library.on("GET", "/documents/file-a/preview", () => ({
      mime: "image/png",
      data: PICTURE,
      name: undefined,
    }));
    library.on("GET", "/documents/file-a", plain({ id: "file-a", title: "a.jpg" }));
    // The parent also hears of the file as a link to itself.
    library.on("GET", "/documents/doc-1/refs/inbound", {
      items: [
        {
          sourceDocId: "file-a",
          sourceTitle: "a.jpg",
          sourceSourceId: SOURCE,
          linkType: "contains",
        },
      ],
      pageInfo: { hasMore: false },
    });
    const { ui } = await open();
    expect(ui.get("document-file-0").props.subtitle).toBe("1 kB · Skipped");
    expect(ui.get("document-file-1").props.subtitle).toContain("Indexed");
    expect(ui.get("document-file-2").props).toMatchObject({ external: true });
    expect(ui.get("document-file-3").props.subtitle).toBe("Extracted");
    expect(ui.find("document-connection-linked-from-file-a")).toBeUndefined();
    const tile = ui.get("document-attachment-file-a");
    expect(tile.props.detail).toBe("JPG · 2 kB");
    expect(tile.slots.get("children")![0]!.props.asset).toBeDefined();
    expect(ui.find("document-preview")).toBeUndefined();
    await ui.act("document-attachment-file-a");
    expect(ui.page.props.title).toBe("a.jpg");
  });

  it("shows who is on it, what Omnesis found and how it connects", async () => {
    library.on("GET", "/documents/doc-1/people", {
      people: [
        { personId: "p1", canonicalName: "David Lin", role: "recipient", isSelf: false },
        { personId: "p1", canonicalName: "David Lin", role: "sender", isSelf: false },
      ],
    });
    library.on("GET", "/documents/doc-1/dates", {
      dates: [
        { kind: "range", resolvedStart: "2026-03", resolvedEnd: "2026-04", text: "until April" },
      ],
    });
    library.on("GET", "/documents/doc-1/annotations", {
      annotations: [
        {
          id: "n1",
          claimText: "The walk is on Sunday.",
          evidenceQuote: "Shall we walk?",
          confidence: 0.9,
          createdAt: "2024-03-02T00:00:00Z",
          claimBasis: "stated",
          verificationState: "verified",
        },
      ],
      pageInfo: { hasMore: true, nextCursor: "next" },
    });
    library.on("GET", "/documents/doc-1/near-dupes", {
      edges: [{ otherDocId: "s1", otherTitle: "Copy", otherSourceId: SOURCE, jaccard: 0.914 }],
      nextCursor: null,
    });
    library.on("GET", "/documents/doc-1/graph", {
      vertices: [
        { id: "doc:doc-1", kind: "document" },
        { id: "r1", kind: "analytics-row", tableName: "chat_days", row: { id: 1, messages: 3 } },
      ],
    });
    const { ui } = await open();
    expect(ui.get("document-person-p1").props.subtitle).toBe("Sender · Recipient");
    expect(ui.text()).toContain("Mar 2026 – Apr 2026");
    expect(ui.text()).toContain("90% confident · Stated · Checked against the source · 2 Mar 2024");
    expect(ui.get("document-connection-similar-s1").props.subtitle).toBe("Chat · 91% similar");
    expect(ui.text()).toContain("messages: 3");
    library.on("GET", "/documents/doc-1/annotations", () => {
      throw refusal(500);
    });
    await ui.act("document-more-annotations");
    expect(ui.text()).toContain("The rest could not be loaded");
    expect(ui.text()).toContain("The walk is on Sunday.");
    library.on("GET", "/documents/doc-1/annotations", {
      annotations: [{ id: "n2", claimText: "More.", confidence: 1, createdAt: "2024-03-02" }],
      pageInfo: { hasMore: false },
    });
    await ui.act("document-more-annotations");
    expect(ui.text()).toContain("More.");
    expect(ui.find("document-more-annotations")).toBeUndefined();
  });

  it("shows the pictures of the documents around it, and what a model wrote about its own", async () => {
    library.imageUnderstanding = true;
    const preview = (id: string) => ({ url: `/documents/${id}/preview`, width: 300, height: 200 });
    const caption = { text: "Two people on a ridge.", model: "example-1", createdAt: "2026-03-01" };
    library.pictures({ s1: {}, l1: {} });
    library.on("GET", "/documents/doc-1", { ...chat, caption });
    library.on("GET", "/documents/doc-1/refs/inbound", {
      items: [
        {
          sourceDocId: "l1",
          sourceSourceId: SOURCE,
          linkType: "attachment",
          preview: preview("l1"),
        },
        { sourceDocId: "l2", sourceSourceId: SOURCE, linkType: "attachment" },
      ],
    });
    library.on("GET", "/documents/doc-1/near-dupes", {
      edges: [{ otherDocId: "s1", otherSourceId: SOURCE, jaccard: 1, preview: preview("s1") }],
    });
    library.on("GET", "/documents/doc-1/trail", {
      events: ["s1", "l2"].map((id) => ({
        eventId: id,
        kind: "document",
        doc: { documentId: id, title: `Photo ${id}`, sourceId: SOURCE },
      })),
    });
    const { ui } = await open();
    expect(ui.get("document-image-description").props.title).toBe("Image description");
    expect(ui.text()).toContain("Written by AI (example-1). It can be wrong.");
    const rows = ui.all().filter(({ name }) => name?.startsWith("document-connection-"));
    const icons = rows.map(({ props }) => (props.icon as { asset?: string }).asset ?? "");
    expect(icons.filter((asset) => asset.includes("/preview"))).toHaveLength(2);
    // The rows bring their pictures' addresses themselves.
    expect(library.to("POST", "/documents/bulk")).toEqual([]);
    await ui.act("document-connections-view", "select", "timeline");
    expect(
      ui
        .all()
        .filter(({ kind }) => kind === "image")
        .map(({ props }) => props),
    ).toMatchObject([{ description: "Preview of Photo s1", maxHeight: 72 }]);
    expect(library.to("POST", "/documents/bulk")).toHaveLength(1);
  });

  it.each([false, undefined])(
    "shows the documents around it without pictures, without Image Understanding (%s)",
    async (on) => {
      library.imageUnderstanding = on;
      const preview = { url: "/documents/s1/preview", width: 300, height: 200 };
      library.on("GET", "/documents/doc-1/near-dupes", {
        edges: [{ otherDocId: "s1", otherSourceId: SOURCE, jaccard: 1, preview }],
      });
      library.on("GET", "/documents/doc-1/trail", {
        events: ["s1", "l2"].map((id) => ({
          eventId: id,
          kind: "document",
          doc: { documentId: id, title: `Photo ${id}`, sourceId: SOURCE },
        })),
      });
      library.pictures({ s1: {} });
      const { ui } = await open();
      const rows = ui.all().filter(({ name }) => name?.startsWith("document-connection-"));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.props.icon).not.toHaveProperty("asset", expect.stringContaining("/preview"));
      await ui.act("document-connections-view", "select", "timeline");
      expect(ui.text()).toContain("Photo s1");
      expect(ui.all().filter(({ kind }) => kind === "image")).toEqual([]);
      expect(library.to("POST", "/documents/bulk")).toEqual([]);
      expect(library.to("GET", "/documents/s1/preview")).toEqual([]);
    },
  );

  it("builds the timeline when it is asked for, and again after a failure", async () => {
    library.on("GET", "/documents/doc-1/near-dupes", {
      edges: [{ otherDocId: "s1", otherTitle: "Copy", otherSourceId: SOURCE, jaccard: 1 }],
    });
    const { ui } = await open();
    expect(library.to("GET", "/documents/doc-1/trail")).toEqual([]);
    await ui.act("document-connections-view", "select", "timeline");
    expect(ui.get("document-timeline-failed").props.title).toContain("could not be built");
    library.on("GET", "/documents/doc-1/trail", {
      events: [
        {
          eventId: "e1",
          at: "2024-03-01T09:00:00Z",
          kind: "seed",
          doc: { documentId: "doc-1", title: "Weekend plans", sourceId: SOURCE },
        },
        {
          eventId: "e2",
          at: "2024-03-02T09:00:00Z",
          kind: "document",
          doc: { documentId: "s1", title: "Copy", sourceId: SOURCE },
        },
      ],
    });
    await ui.act("document-timeline-retry");
    expect(ui.get("document-timeline-e1").events).not.toContain("activate");
    expect(ui.get("document-timeline-e2").props.group).toBe("2 March 2024");
    await ui.act("document-timeline-e2");
    expect(library.to("GET", "/documents/s1")).toHaveLength(1);
  });

  it("opens the original, and says when nothing here can", async () => {
    const { ui } = await open();
    await ui.act("chat-document-original");
    expect(ui.calls.at(-1)).toMatchObject({ params: { url: "https://chat.example.com/1" } });
    await ui.act("document-address", "link", "https://chat.example.com/1");
    expect(ui.calls.filter(({ method }) => method === "openUrl")).toHaveLength(2);
  });

  it("copies the document’s ID", async () => {
    const { ui } = await open();
    await ui.act("document-more", "choose", "copy");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: "doc-1" } });
  });

  it.each([
    ["good", null],
    ["copy", "0"],
  ])("deletes it (%s) and leaves the page", async (choice, tombstone) => {
    library.on("DELETE", "/documents/doc-1", {});
    const { ui } = await open();
    await ui.act("document-more", "choose", "delete");
    await ui.act("document-delete-question", "choose", "cancel");
    expect(library.to("DELETE", "/documents/doc-1")).toEqual([]);
    await ui.act("document-more", "choose", "delete");
    await ui.act("document-delete-question", "choose", choice);
    expect(library.to("DELETE", "/documents/doc-1")[0]!.query.get("tombstone")).toBe(tombstone);
    expect(ui.page.props.title).toBe("Search");
  });

  it("stays open when it can’t be deleted", async () => {
    library.on("DELETE", "/documents/doc-1", () => {
      throw refusal(500);
    });
    const { ui } = await open();
    await ui.act("document-more", "choose", "delete");
    await ui.act("document-delete-question", "choose", "good");
    expect(ui.get("document-delete-failed").props.title).toContain("could not be deleted");
    expect(ui.page.props.title).toBe("Weekend plans");
  });

  it("sends the owner to their notes instead of deleting a page made from them", async () => {
    library.on("GET", "/documents/doc-1", plain({ source_id: "omnesis-notes", internal: true }));
    const { app, ui } = await open();
    const menu = ui.get("document-more").props.items as { id: string }[];
    expect(menu.map((item) => item.id)).toEqual(["copy", "notes"]);
    await ui.act("document-more", "choose", "notes");
    expect(app.nav.place).toBe("notes");
  });

  it("offers the developer’s note only when the library takes them", async () => {
    library.on("GET", "/status", { developer: true });
    library.on("POST", "/dev/annotations", {});
    const { ui } = await open();
    await ui.act("document-more", "choose", "flag");
    await ui.act("developer-note-text", "change", "Wrong author");
    await ui.act("developer-note-save");
    expect(library.to("POST", "/dev/annotations")[0]!.body).toMatchObject({
      targetType: "document",
      targetId: "doc-1",
      note: "Wrong author",
      context: { platform: "linux", label: "Weekend plans" },
    });
    expect(ui.find("developer-note")).toBeUndefined();
  });

  it("keeps the name it was opened by until it has been read", async () => {
    let answer = (_: object): void => {};
    library.on("GET", "/documents/doc-2", () => new Promise((resolve) => void (answer = resolve)));
    const { app, ui } = await open();
    openDocument(app, "doc-2", { title: "Weekend plans", sourceId: SOURCE });
    await ui.settle();
    expect(ui.page.props.title).toBe("Weekend plans");
    expect(ui.page.props.icon).toBeDefined();
    expect(ui.get("chat-document-loading").kind).toBe("skeleton");
    answer(plain({ id: "doc-2", title: "Weekend plans, again" }));
    await ui.settle();
    expect(ui.page.props.title).toBe("Weekend plans, again");
  });

  it("shows its facts, its tags and what identifies it", async () => {
    library.on(
      "GET",
      "/documents/doc-1",
      plain({
        ingested_at: "2026-03-02T09:00:00Z",
        metadata: metadata({ tags: ["travel", "spring", "travel"] }),
      }),
    );
    const { ui } = await open();
    expect(ui.text()).toContain("Added to library");
    expect(ui.get("document-tags").props.items).toMatchObject([
      { title: "travel" },
      { title: "spring" },
    ]);
    expect(ui.find("document-address")).toBeUndefined();
    expect(JSON.stringify(ui.all().flatMap(({ props }) => props.items ?? []))).toContain(
      '{"label":"Document","value":"doc-1"}',
    );
    await ui.act("document-copy-id");
    expect(ui.calls).toContainEqual({ method: "copyText", params: { text: "doc-1" } });
  });

  it("takes no room for a picture that is not there yet, unless its size is known", async () => {
    const preview = { url: "/documents/doc-1/preview" };
    library.on("GET", "/documents/doc-1", plain({ preview }));
    let send = (_: unknown): void => undefined;
    library.on(
      "GET",
      "/documents/doc-1/preview",
      () => new Promise((resolve) => void (send = resolve)),
    );
    const { app, ui } = await open();
    expect(ui.find("document-preview")).toBeUndefined();
    send({ mime: "image/png", data: PICTURE, name: undefined });
    await ui.settle();
    expect(ui.get("document-preview").props.asset).toBeDefined();
    library.on("GET", "/documents/doc-2", {
      ...plain({ preview: { url: "/documents/doc-2/preview", width: 300, height: 200 } }),
      id: "doc-2",
    });
    library.on("GET", "/documents/doc-2/preview", () => new Promise(() => {}));
    app.nav.back();
    openDocument(app, "doc-2");
    await ui.settle();
    expect(ui.get("document-preview").props.aspectRatio).toBe(1.5);
  });

  it("says when a document is gone and tries again", async () => {
    library.on("GET", "/documents/doc-1", () => {
      throw refusal(404);
    });
    const { ui } = await open();
    expect(ui.get("chat-document-error").props.title).toContain("may have been removed");
    library.on("GET", "/documents/doc-1", plain({ content: "" }));
    await ui.act("document-retry");
    expect(ui.text()).toContain("This document has no text.");
  });
});

describe("who can read a document", () => {
  const level = {
    id: "work",
    name: "Work",
    agents: [{ id: "a1", name: "Example Assistant", kind: "principal" }],
    answer: { readable: true, text: "Included by the source." },
    direct: { readable: false, text: "Originals are off." },
  };
  const access = (levels: object[]) => ({
    title: "Weekend plans",
    sourceId: SOURCE,
    accountLabel: "maya@example.com",
    notes: { answer: "Answers are reviewed.", owner: "You can always read it yourself." },
    levels,
  });

  it("shows each access level with its connections and why", async () => {
    library.on("GET", "/admin/documents/doc-1/access", access([level]));
    const { ui } = await open();
    await ui.act("document-access");
    expect(ui.page.props.title).toBe("Who can read this?");
    expect(ui.text()).toContain("Answers are reviewed.");
    expect(ui.text()).toContain("You can always read it yourself.");
    expect(ui.text()).toContain("Example Assistant");
    const verdict = (name: string) => ui.get(`document-access-work-${name}`).props.spans;
    expect(verdict("answer")).toMatchObject([{ text: "Use for answers · " }, { text: "Allowed" }]);
    expect(verdict("direct")).toMatchObject([
      { text: "Read the original · " },
      { text: "Blocked" },
    ]);
    await ui.act("document-filter-details", "toggle", true);
    library.on("GET", "/admin/documents/doc-1/filter-details", {
      fields: [
        {
          field: "people",
          noun: { many: "people" },
          state: "present",
          items: [
            { label: "Maya Reeves", listed: true },
            { label: "x", listed: false },
          ],
        },
      ],
    });
    await ui.act("document-filter-details-retry");
    expect(ui.text()).toContain("Maya Reeves, No longer listed");
  });

  it("says when nobody can, and when only the owner may ask", async () => {
    library.on("GET", "/admin/documents/doc-1/access", access([]));
    const first = await open();
    await first.ui.act("document-access");
    expect(first.ui.text()).toContain("no assistant can read this document");
    await first.app.close();
    library.on("GET", "/admin/documents/doc-1/access", () => {
      throw refusal(403);
    });
    const { ui } = await open();
    await ui.act("document-access");
    expect(ui.get("document-access-unavailable").props.title).toContain("Only the library owner");
    expect(ui.find("document-access-retry")).toBeUndefined();
    await ui.act("page-unavailable-back");
    expect(ui.page.props.title).not.toBe("Who can read this?");
  });
});
