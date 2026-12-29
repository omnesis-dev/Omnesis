// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — the portal renderer is plain JavaScript.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("../lib/router.js", () => ({ navigate: mocks.navigate }));
import { TimelineColumn, timelineDocumentIds } from "./timeline.js";

let host;
let originalDocument;
let originalWindow;
const documentRef = {
  documentId: "doc-example",
  title: "Project outline",
  sourceId: "example-files:account",
  sourceUrl: "https://example.org/documents/outline",
};
function mount(doc = documentRef, attachments = []) {
  render(h(TimelineColumn, {
    events: [{ at: "2026-06-05T10:00:00Z", kind: "document", doc, attachments, people: [] }],
  }), host);
}
beforeEach(() => {
  vi.clearAllMocks();
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const parsed = parseHTML("<html><body><div id='host'></div></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  host = parsed.document.querySelector("#host");
});
afterEach(async () => {
  await act(() => render(null, host));
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
});

describe("timeline source action", () => {
  test("keeps the title inside Omnesis and exposes a separate accessible source link", () => {
    mount();
    const title = host.querySelector("a.graph-debug-event-doc");
    const source = host.querySelector("a.graph-debug-event-source");
    expect(title.getAttribute("href")).toBe("/portal/doc/doc-example");
    expect(source.parentNode).toBe(title.parentNode);
    expect(source.getAttribute("href")).toBe(documentRef.sourceUrl);
    expect(source.getAttribute("aria-label")).toBe(`Open ${documentRef.title} in source`);
    expect(source.getAttribute("target")).toBe("_blank");
    expect(source.getAttribute("rel")).toBe("noopener noreferrer");
    title.click();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("/portal/doc/doc-example");
    mocks.navigate.mockClear();
    source.click();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test.each([undefined, "", "not a URL", "https://", "https://exa mple.org", "javascript:alert(1)", "data:text/html,unsafe", "file:///tmp/example", "about:blank"])("omits the icon for unavailable or invalid source URL %s", (sourceUrl) => {
    mount({ ...documentRef, sourceUrl });
    expect(host.querySelector(".graph-debug-event-source")).toBeNull();
    expect(host.querySelector("a.graph-debug-event-doc")).not.toBeNull();
  });

  test("accepts provider-declared app schemes and adds an independent attachment action", () => {
    mount({ ...documentRef, sourceUrl: "things:///show?id=example-task" }, [{
      kind: "attachment",
      doc: { ...documentRef, documentId: "doc-attachment", title: "Outline.pdf", documentType: "attachment" },
      people: [],
    }]);
    const links = [...host.querySelectorAll(".graph-debug-event-source")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "things:///show?id=example-task", documentRef.sourceUrl,
    ]);
    expect(host.querySelector(".graph-debug-event-child .graph-debug-event-doc").getAttribute("href")).toBe("/portal/doc/doc-attachment");
  });

  test("opens web addresses in quotes, notes and record fields in a new tab", () => {
    const event = (documentId, documentType) => ({
      at: null, kind: "document", people: [], doc: { ...documentRef, documentId, documentType },
    });
    const annotations = (id) => ({
      note: `Note https://example.com/${id}/note`,
      quotes: [{ quote: `Watch https://example.com/${id}/quote.`, note: `Why https://example.com/${id}/why` }],
    });
    render(h(TimelineColumn, {
      events: [
        event("note", "note"),
        event("chat", "conversation"),
        { at: null, kind: "record", record: {
          recordKey: "record-example", title: "Saved page", sourceId: "example-web:account",
          keyFields: [{ label: "Address", value: "https://example.com/record" }, { label: "Visits", value: 3 }],
        } },
      ],
      annotations: { byDoc: { note: annotations("note"), chat: annotations("chat") } },
    }), host);
    const links = [...host.querySelectorAll(".graph-debug-event-annotation a, dd a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      ...["note", "chat"].flatMap((id) => ["note", "quote", "why"].map((part) => `https://example.com/${id}/${part}`)),
      "https://example.com/record",
    ]);
    expect(links.every((link) => link.getAttribute("target") === "_blank" && link.getAttribute("rel") === "noopener noreferrer")).toBe(true);
    expect(host.querySelector("blockquote").textContent).toBe("Watch https://example.com/note/quote.");
    expect(host.querySelectorAll("dd")[1].textContent).toBe("3");
    links[0].click();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test("leaves record-only citations without a fabricated source action", () => {
    render(h(TimelineColumn, {
      events: [{ at: null, kind: "record", record: { recordKey: "record-example", title: "Activity total", sourceId: "example-activity:account" } }],
    }), host);
    expect(host.querySelector(".graph-debug-event-source")).toBeNull();
  });

  test("shows a cited document's kept picture, and nothing for one without", () => {
    const events = ["doc-photo", "doc-example"].map((documentId) => ({
      eventId: documentId, at: "2026-06-05T10:00:00Z", kind: "document", doc: { ...documentRef, documentId }, people: [],
    }));
    render(h(TimelineColumn, { events, previews: { "doc-photo": { url: "/documents/doc-photo/preview", width: 768, height: 512 } } }), host);
    const pictures = [...host.querySelectorAll("img.timeline-preview")];
    expect(pictures.map((picture) => picture.getAttribute("src"))).toEqual(["/documents/doc-photo/preview"]);
    expect(pictures[0].getAttribute("alt")).toBe("Preview of Project outline");
  });

  test("a cited record shows the picture of the document it belongs to", () => {
    const events = [{ at: null, kind: "record", record: { recordKey: "r", title: "Trail photo", sourceId: "example:account", boundDocumentId: "doc-photo" } }];
    expect(timelineDocumentIds(events)).toEqual(["doc-photo"]);
    render(h(TimelineColumn, { events, previews: { "doc-photo": { url: "/documents/doc-photo/preview" } } }), host);
    expect(host.querySelector("img.timeline-preview")?.getAttribute("src")).toBe("/documents/doc-photo/preview");
  });

  test("names every document it draws, attachments included, once", () => {
    const event = { doc: { ...documentRef, documentId: "a" }, attachments: [{ doc: { ...documentRef, documentId: "b" } }] };
    expect(timelineDocumentIds([event, { doc: { documentId: "a" } }, { record: { boundDocumentId: null } }])).toEqual(["a", "b"]);
    expect(timelineDocumentIds(null)).toEqual([]);
  });
});
