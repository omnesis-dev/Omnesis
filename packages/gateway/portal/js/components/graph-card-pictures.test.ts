// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  getDocumentGraph: vi.fn(async () => ({ vertices: [], edges: [] })),
  getDocumentSummariesBulk: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<object>()), ...api }));

// @ts-expect-error — portal modules are plain JS.
import { GraphTimelinePanel } from "./graph-card.js";

// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { resetImageUnderstanding, setImageUnderstanding } from "../lib/image-understanding.js";

const saved = { document: globalThis.document, window: globalThis.window };
let host: HTMLElement;

beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  Object.assign(globalThis, { document: dom.document, window: dom.window });
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  setImageUnderstanding(true);
});
afterEach(() => {
  act(() => render(null, host));
  Object.assign(globalThis, saved);
  resetImageUnderstanding();
});

test("linked and similar documents show the picture their row carries, and nothing is looked up", async () => {
  const preview = (id: string) => ({ url: `/documents/${id}/preview`, width: 640, height: 480 });
  await act(async () =>
    render(
      h(GraphTimelinePanel, {
        documentId: "doc-trip",
        refs: {
          outbound: [
            { targetDocId: "out", targetTitle: "Harbour photo", targetSourceId: "example:a", preview: preview("out") },
            { targetDocId: "text", targetTitle: "Packing list", targetSourceId: "example:a" },
          ],
          inbound: [{ sourceDocId: "in", sourceTitle: "Trip album", sourceSourceId: "example:a", preview: preview("in") }],
        },
        nearDupes: [
          { otherDocId: "near", otherTitle: "Harbour photo, cropped", otherSourceId: "example:a", jaccard: 0.9, pairUniqueDf2: 5, containmentMin: 0.9, preview: preview("near") },
        ],
      }),
      host,
    ),
  );
  const rows = [...host.querySelectorAll("a.graph-row")].map((row) => [
    row.querySelector(".graph-row-title")?.textContent,
    row.querySelector("img.document-icon-picture")?.getAttribute("src") ?? null,
    row.querySelector(".graph-row-sub-thumb") !== null,
  ]);
  expect(new Map(rows.map(([title, ...rest]) => [title, rest]))).toEqual(
    new Map([
      ["Harbour photo", ["/documents/out/preview", true]],
      ["Packing list", [null, false]],
      ["Trip album", ["/documents/in/preview", true]],
      ["Harbour photo, cropped", ["/documents/near/preview", true]],
    ]),
  );
  expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

test("a timeline that did not load says so, and can be asked for again", async () => {
  api.getDocumentGraph.mockRejectedValue(new Error("The gateway did not answer"));
  await act(async () => render(h(GraphTimelinePanel, {
    documentId: "doc-trip",
    refs: { outbound: [{ targetDocId: "text", targetTitle: "Packing list", targetSourceId: "example:a" }], inbound: [] },
    nearDupes: [],
  }), host));
  const tab = [...host.querySelectorAll<HTMLElement>(".graph-card-tab")].find((node) => node.textContent?.includes("Timeline"));
  await act(async () => tab?.click());
  await settle();
  expect(host.querySelector(".portal-page-state h2")?.textContent).toBe("Couldn't load timeline");

  api.getDocumentGraph.mockResolvedValue({ vertices: [], edges: [] });
  await act(async () => host.querySelector<HTMLElement>(".portal-page-state button")?.click());
  await settle();
  expect(host.querySelector(".portal-page-state")).toBeNull();
  expect(host.querySelector(".graph-card-timeline")).not.toBeNull();
});
