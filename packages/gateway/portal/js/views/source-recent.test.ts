// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { describe, expect, test, vi } from "vitest";

// @ts-expect-error — portal modules are plain JS.
import { completePeopleEnrichment, DocumentList } from "./source-recent.js";
// @ts-expect-error — portal modules are plain JS.
import { notesDayForDocument } from "../lib/notes.js";
// @ts-expect-error — portal modules are plain JS.
import { resetImageUnderstanding, setImageUnderstanding } from "../lib/image-understanding.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
function collectText(vnode: any): string {
  if (vnode == null || typeof vnode === "boolean") return "";
  if (Array.isArray(vnode)) return vnode.map(collectText).join("");
  if (typeof vnode === "string" || typeof vnode === "number") return String(vnode);
  return collectText(vnode.props?.children);
}

describe("source recent people enrichment", () => {
  test("marks every requested document complete when a document disappears", () => {
    expect(
      completePeopleEnrichment(["doc-present", "doc-removed"], {
        docs: {
          "doc-present": {
            people: [{ id: "person-1" }],
            total: 1,
          },
        },
      }),
    ).toEqual({
      "doc-present": {
        people: [{ id: "person-1" }],
        total: 1,
      },
      "doc-removed": [],
    });
  });
});

describe("DocumentList partition origin", () => {
  test("shows each recent row's friendly device name", () => {
    const vnode = DocumentList({
      documents: [
        {
          id: "doc-1",
          title: "Fictional session",
          sourceCreatedAt: "2026-08-01T00:00:00.000Z",
          deviceId: "device-maya",
          deviceName: "Maya-Laptop",
        },
      ],
      peopleByDoc: {},
      onRequestDelete: () => {},
    });
    expect(collectText(vnode)).toContain("Maya-Laptop");
  });
});

function findByClass(vnode: any, className: string): any[] {
  const found: any[] = [];
  const visit = (node: any) => {
    if (node == null || typeof node === "boolean") return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node === "object") {
      const classes = String(node.props?.class ?? node.props?.className ?? "").split(" ");
      if (classes.includes(className)) found.push(node);
      visit(node.props?.children);
    }
  };
  visit(vnode);
  return found;
}

describe("DocumentList read-only Notes rows", () => {
  const notesDoc = {
    id: "doc-notes",
    title: "Notes — March 1",
    externalId: "2026-03-01",
    sourceCreatedAt: "2026-03-01T10:00:00.000Z",
  };

  test("offers Manage notes to that day instead of a delete button", () => {
    const vnode = DocumentList({
      documents: [notesDoc],
      peopleByDoc: {},
      onRequestDelete: undefined,
      manageDayForDoc: notesDayForDocument,
    });
    expect(collectText(vnode)).toContain("Manage notes");
    const links = findByClass(vnode, "source-recent-item-manage");
    expect(links).toHaveLength(1);
    expect(links[0].props.href).toBe("/portal/capture?day=2026-03-01");
    expect(findByClass(vnode, "source-recent-item-delete")).toHaveLength(0);
  });

  test("falls back to the creation date when the external id is not a day", () => {
    const vnode = DocumentList({
      documents: [{ ...notesDoc, externalId: "not-a-day" }],
      peopleByDoc: {},
      onRequestDelete: undefined,
      manageDayForDoc: notesDayForDocument,
    });
    const links = findByClass(vnode, "source-recent-item-manage");
    expect(links).toHaveLength(1);
    expect(links[0].props.href).toBe("/portal/capture?day=2026-03-01");
  });

  test("a Notes row with no day-shaped date renders no action at all", () => {
    const vnode = DocumentList({
      documents: [{ ...notesDoc, externalId: "not-a-day", sourceCreatedAt: "garbage" }],
      peopleByDoc: {},
      onRequestDelete: undefined,
      manageDayForDoc: notesDayForDocument,
    });
    expect(findByClass(vnode, "source-recent-item-manage")).toHaveLength(0);
    expect(findByClass(vnode, "source-recent-item-delete")).toHaveLength(0);
  });

  test("regular rows keep the delete button and no manage link", () => {
    const vnode = DocumentList({
      documents: [notesDoc],
      peopleByDoc: {},
      onRequestDelete: () => {},
    });
    expect(findByClass(vnode, "source-recent-item-delete")).toHaveLength(1);
    expect(findByClass(vnode, "source-recent-item-manage")).toHaveLength(0);
    expect(collectText(vnode)).not.toContain("Manage notes");
  });
});

describe("DocumentList previews", () => {
  test("text that only repeats the title is left out with Image Understanding on, and kept with it off", async () => {
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    const host = dom.document.querySelector("main") as any;
    const snippets = () =>
      [...host.querySelectorAll(".source-recent-item-preview")].map((item: any) => item.textContent);
    const row = { sourceCreatedAt: "2026-08-01T00:00:00.000Z" };
    try {
      await act(() =>
        render(
          h(DocumentList, {
            documents: [
              { ...row, id: "doc-photo", title: "IMG_3001", contentPreview: "IMG_3001" },
              { ...row, id: "doc-mail", title: "Budget", contentPreview: "The draft is attached." },
            ],
            peopleByDoc: {},
            onRequestDelete: () => {},
          }),
          host,
        ),
      );
      expect(snippets()).toEqual(["IMG_3001", "The draft is attached."]);
      await act(() => setImageUnderstanding(true));
      expect(snippets()).toEqual(["The draft is attached."]);
      await act(() => setImageUnderstanding(false));
      expect(snippets()).toEqual(["IMG_3001", "The draft is attached."]);
    } finally {
      await act(() => render(null, host));
      resetImageUnderstanding();
      vi.unstubAllGlobals();
    }
  });

  test("a list with no previews reserves no thumbnail slot", async () => {
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    const host = dom.document.querySelector("main") as any;
    try {
      render(
        h(DocumentList, {
          documents: [{ id: "doc-plain", title: "Plain", sourceCreatedAt: "2026-08-01T00:00:00.000Z" }],
          peopleByDoc: {},
          onRequestDelete: () => {},
        }),
        host,
      );
      expect(host.querySelector(".source-recent-item-thumb")).toBeNull();
    } finally {
      await act(() => render(null, host));
      vi.unstubAllGlobals();
    }
  });

  test("a document with a preview shows its thumbnail; one without shows none", async () => {
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    const host = dom.document.querySelector("main") as any;
    try {
      render(
        h(DocumentList, {
          documents: [
            {
              id: "doc-shot",
              title: "Fictional page",
              sourceCreatedAt: "2026-08-01T00:00:00.000Z",
              preview: { url: "/documents/doc-shot/preview", contentType: "image/webp" },
            },
            { id: "doc-plain", title: "Plain page", sourceCreatedAt: "2026-08-01T00:00:00.000Z" },
          ],
          peopleByDoc: {},
          onRequestDelete: () => {},
        }),
        host,
      );
      const items = host.querySelectorAll(".source-recent-item");
      expect(items[0].querySelector("img.source-recent-item-thumb").getAttribute("src")).toBe(
        "/documents/doc-shot/preview",
      );
      expect(items[1].querySelector("img")).toBeNull();
      // The row without one keeps an empty slot, so titles line up.
      expect(items[1].querySelector(".source-recent-item-thumb-empty")).not.toBeNull();
    } finally {
      await act(() => render(null, host));
      vi.unstubAllGlobals();
    }
  });
});

describe("DocumentList attachments", () => {
  function draw(doc: object): any {
    const { document } = parseHTML("<div id='root'></div>");
    vi.stubGlobal("document", document);
    const root = document.getElementById("root")!;
    try {
      act(() => render(h(DocumentList, { documents: [doc], peopleByDoc: {} }), root as any));
    } finally {
      vi.unstubAllGlobals();
    }
    return root;
  }
  const chat = {
    id: "chat",
    title: "Trail crew",
    sourceCreatedAt: new Date(Date.now() - 8 * 3_600_000).toISOString(),
  };
  const file = (id: string, more: object = {}) => ({ id, title: `${id}.jpg`, ...more });

  test("shows each file's picture or type and its name, leading to the file", () => {
    const root = draw({
      ...chat,
      attachments: [
        file("ridge", { preview: { url: "/documents/ridge/preview" } }),
        file("plan", { title: "Plan.pdf", mimeType: "application/pdf" }),
      ],
      attachmentCount: 2,
    });
    const links = [...root.querySelectorAll(".source-recent-file-open")];
    const name = (link: any) => link.querySelector(".source-recent-file-name").textContent;
    expect(links.map((link: any) => [link.getAttribute("href"), name(link)])).toEqual([
      ["/portal/doc/ridge", "ridge.jpg"],
      ["/portal/doc/plan", "Plan.pdf"],
    ]);
    expect(links[0].querySelector("img").getAttribute("src")).toBe("/documents/ridge/preview");
    expect(links[1].querySelector("img")).toBeNull();
    expect(links[1].querySelector("svg")).not.toBeNull();
  });

  test("leads to the document for the files it does not show", () => {
    const root = draw({
      ...chat,
      attachments: Array.from({ length: 12 }, (_, n) => file(`photo-${n}`)),
      attachmentCount: 30,
    });
    expect(root.querySelectorAll(".source-recent-file")).toHaveLength(6);
    const more = root.querySelector(".source-recent-file-more").parentElement;
    expect(more.textContent.trim()).toBe("+25");
    expect(more.getAttribute("href")).toBe("/portal/doc/chat");
  });

  test("dates a row by its newest file", () => {
    const root = draw({ ...chat, latestAt: new Date(Date.now() - 60_000 * 5).toISOString() });
    expect(root.querySelector(".source-recent-item-time").textContent).toBe("5m ago");
  });

  test("a row from a gateway that lists files on their own has none inside it", () => {
    expect(draw(chat).querySelector(".source-recent-files")).toBeNull();
  });
});
