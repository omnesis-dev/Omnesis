// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  getDocument: vi.fn(),
  getDocumentPeople: vi.fn(),
  getDocumentAttachments: vi.fn(),
  getDocumentDates: vi.fn(),
  getDocumentInboundRefs: vi.fn(),
  getDocumentOutboundRefs: vi.fn(),
  getDocumentNearDupes: vi.fn(),
  getDocumentAnnotations: vi.fn(),
  deleteDocument: vi.fn(),
}));
vi.mock("../api.js", () => api);
// Presentational children have their own suites; these tests exercise the read boundary.
vi.mock("../components/metadata-panel.js", () => ({ MetadataPanel: () => null }));
vi.mock("../components/graph-card.js", () => ({ GraphTimelinePanel: () => null }));
vi.mock("../components/document-preview.js", () => ({ DocumentPreview: () => null }));
vi.mock("../components/attachment-strip.js", () => ({ AttachmentStrip: () => null }));
vi.mock("../lib/markdown.js", () => ({ renderMarkdown: () => "" }));
vi.mock("../lib/format.js", () => ({
  sourceIcon: () => null,
  sourceLabel: () => "Example documents",
  timeAgo: () => "Today",
  isOpenableExternalUrl: () => false,
}));
// @ts-expect-error — portal modules are plain JavaScript.
import { DocumentView } from "./document.js";

let host: HTMLElement;
const documentRow = (id: string) => ({
  id,
  source_id: "example-docs",
  title: `Example document ${id}`,
  content: "Invented content",
  metadata: {},
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = document.querySelector("main")!;
  vi.resetAllMocks();
  api.getDocumentPeople.mockResolvedValue({ people: [] });
  api.getDocumentAttachments.mockResolvedValue({ attachments: [] });
  api.getDocumentDates.mockResolvedValue({ dates: [] });
  api.getDocumentInboundRefs.mockResolvedValue({ items: [], nextCursor: null });
  api.getDocumentOutboundRefs.mockResolvedValue({ items: [], nextCursor: null });
  api.getDocumentNearDupes.mockResolvedValue({ edges: [], nextCursor: null });
  api.getDocumentAnnotations.mockResolvedValue({ annotations: [], nextCursor: null });
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});
async function settleReads() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
async function show(id: string) {
  await act(async () => {
    render(h(DocumentView, { id }), host);
  });
  await settleReads();
}

test("only offers the Brain trace when enabled, for an original document", async () => {
  api.getDocument.mockResolvedValue(documentRow("review-source"));
  const trace = () => host.querySelector('a[href*="/debug/brain/questions/"]');
  await show("review-source");
  expect(trace()).toBeNull();
  await act(async () => render(h(DocumentView, { id:"review-source",brain:true }),host));
  expect(trace()?.getAttribute("href")).toBe("/portal/debug/brain/questions/source%3Areview-source");
  api.getDocument.mockResolvedValue({...documentRow("derived"),internal:true});
  await act(async () => render(h(DocumentView, { id:"derived",brain:true }),host));
  await settleReads();
  expect(trace()).toBeNull();
});

test("retry reloads all document reads at the same route after failure", async () => {
  api.getDocument
    .mockRejectedValueOnce(Object.assign(new Error("Service unavailable"), { status: 503 }))
    .mockResolvedValueOnce(documentRow("current"));
  await show("current");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn't load this document",
  );
  const retry = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  )!;
  await act(async () => {
    retry.click();
  });
  await settleReads();
  expect(host.querySelector("h1")?.textContent).toBe("Example document current");
  for (const read of [
    api.getDocument,
    api.getDocumentPeople,
    api.getDocumentAttachments,
    api.getDocumentDates,
  ]) {
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith("current");
  }
});

test("late success from the previous document cannot replace the current route", async () => {
  const previous = deferred<ReturnType<typeof documentRow>>();
  api.getDocument.mockImplementation((id: string) =>
    id === "previous" ? previous.promise : Promise.resolve(documentRow(id)),
  );
  await show("previous");
  await show("current");
  expect(host.querySelector("h1")?.textContent).toBe("Example document current");
  await act(async () => {
    previous.resolve(documentRow("previous"));
  });
  await settleReads();
  expect(host.querySelector("h1")?.textContent).toBe("Example document current");
  expect(host.textContent).not.toContain("Example document previous");
});

test("late failure from a previous route cannot stop the current loading state", async () => {
  const previous = deferred<ReturnType<typeof documentRow>>();
  const current = deferred<ReturnType<typeof documentRow>>();
  api.getDocument.mockImplementation((id: string) =>
    id === "previous" ? previous.promise : current.promise,
  );
  await show("previous");
  await show("current");
  await act(async () => {
    previous.reject(new Error("Earlier request failed"));
  });
  await settleReads();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading document");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => {
    current.resolve(documentRow("current"));
  });
  await settleReads();
  expect(host.querySelector("h1")?.textContent).toBe("Example document current");
});
