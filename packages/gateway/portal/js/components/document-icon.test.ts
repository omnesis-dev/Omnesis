// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getDocumentSummariesBulk: vi.fn(), getDocumentsBulk: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<object>()), ...api }));

// @ts-expect-error — portal is plain JS without sibling declarations.
import { DocumentIcon } from "./document-icon.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { resetDocumentPreviews, useDocumentPictures } from "../lib/document-previews.js";

// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { resetImageUnderstanding, setImageUnderstanding } from "../lib/image-understanding.js";

const previewOf = (id: string) => ({ url: `/documents/${id}/preview`, width: 640, height: 480 });
const icon = h("i", { class: "source" });
const saved = { document: globalThis.document, window: globalThis.window };
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  api.getDocumentSummariesBulk.mockReset();
  api.getDocumentsBulk.mockReset();
  resetDocumentPreviews();
  setImageUnderstanding(true);
  const dom = parseHTML("<html><body><main></main></body></html>");
  Object.assign(globalThis, { document: dom.document, window: dom.window });
  host = dom.document.querySelector("main") as unknown as HTMLElement;
});

afterEach(() => {
  act(() => render(null, host));
  Object.assign(globalThis, saved);
  resetImageUnderstanding();
  vi.useRealTimers();
});

const show = (...rows: Array<Record<string, unknown>>) =>
  act(() =>
    render(
      h("div", null, rows.map((row, i) => h(DocumentIcon, { key: i, icon, ...row }))),
      host,
    ),
  );
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(30)));
const pictures = () => [...host.querySelectorAll("img")].map((img) => img.getAttribute("src"));
const icons = () => host.querySelectorAll(".source").length;

describe("DocumentIcon", () => {
  test("rows that mount together share one lookup and show what it finds", async () => {
    api.getDocumentSummariesBulk.mockResolvedValue({ docs: { a: { preview: previewOf("a") }, b: {} } });
    show({ documentId: "a" }, { documentId: "b" }, { documentId: "a" });
    expect(pictures()).toEqual([]);
    expect(icons()).toBe(3);
    await settle();
    expect(api.getDocumentSummariesBulk.mock.calls).toEqual([[["a", "b"]]]);
    expect(pictures()).toEqual(["/documents/a/preview", "/documents/a/preview"]);

    // Rows that come back within the minute need no request.
    act(() => render(null, host));
    show({ documentId: "a" }, { documentId: "b" });
    await settle();
    expect(pictures()).toEqual(["/documents/a/preview"]);
    expect(api.getDocumentSummariesBulk).toHaveBeenCalledTimes(1);
  });

  test("the icon stays until the picture has loaded, and returns when it cannot", () => {
    show({ preview: previewOf("a") });
    const img = host.querySelector("img")!;
    expect(icons()).toBe(1);
    act(() => void img.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("load")));
    expect(icons()).toBe(0);
    act(() => void img.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("error")));
    expect(icons()).toBe(1);
    expect(pictures()).toEqual([]);
  });

  test("a row that already says there is no picture, or names no document, asks nothing", async () => {
    show({ documentId: "a", preview: null }, { documentId: undefined });
    await settle();
    expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
    expect(icons()).toBe(2);
  });

  test("a failed lookup keeps the icon and is asked again by the next row", async () => {
    api.getDocumentSummariesBulk.mockRejectedValueOnce(new Error("offline"));
    show({ documentId: "a" });
    await settle();
    expect(icons()).toBe(1);
    api.getDocumentSummariesBulk.mockResolvedValue({ docs: { a: { preview: previewOf("a") } } });
    act(() => render(null, host));
    show({ documentId: "a" });
    await settle();
    expect(pictures()).toEqual(["/documents/a/preview"]);
  });

  test("a preview address that is not the gateway's own is never drawn", () => {
    show({ preview: { url: "https://elsewhere.example.com/documents/a/preview" } });
    expect(pictures()).toEqual([]);
    expect(icons()).toBe(1);
  });
});

describe("while Image Understanding is off, or not known to be on", () => {
  test.each([false, null])("a row keeps its icon and asks nothing (%s)", async (enabled) => {
    setImageUnderstanding(enabled);
    let seen;
    const Probe = () => { seen = useDocumentPictures(["a"]); return null; };
    show({ documentId: "a" }, { preview: previewOf("b") });
    await settle();
    expect(host.innerHTML).toBe('<div><i class="source"></i><i class="source"></i></div>');
    await act(() => render(h(Probe, null), host));
    await settle();
    expect(seen).toEqual({ previews: {}, captions: {} });
    expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
    expect(api.getDocumentsBulk).not.toHaveBeenCalled();
  });

  test("rows follow the switch both ways while they are on the page", () => {
    show({ preview: previewOf("a") });
    act(() => setImageUnderstanding(false));
    expect(pictures()).toEqual([]);
    act(() => setImageUnderstanding(true));
    expect(pictures()).toEqual(["/documents/a/preview"]);
  });
});

describe("useDocumentPictures", () => {
  test("reads a description only for the documents that have a picture", async () => {
    const caption = { text: "A lighthouse.", model: "vision-chat", createdAt: "2026-05-02T12:00:00.000Z" };
    api.getDocumentSummariesBulk.mockResolvedValue({ docs: { a: { preview: previewOf("a") }, b: {} } });
    api.getDocumentsBulk.mockResolvedValue({ docs: { a: { content: "Photo", caption } } });
    let seen;
    const Probe = () => { seen = useDocumentPictures(["a", "b"]); return null; };
    await act(() => render(h(Probe, null), host));
    await settle();
    await settle();
    expect(api.getDocumentsBulk).toHaveBeenCalledExactlyOnceWith(["a"]);
    expect(seen).toEqual({ previews: { a: previewOf("a") }, captions: { a: caption } });
  });
});
