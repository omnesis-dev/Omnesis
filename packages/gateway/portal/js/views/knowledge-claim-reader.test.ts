// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("dompurify", () => ({ default: { sanitize: (value: string) => value } }));
vi.mock("../api.js", () => ({
  getKnowledgeConnections: vi.fn(async () => ({
    items: [{ direction: "incoming", claimId: "consumer", targetClaimId: "detail", ref: "wiki:wiki_fixture#claim:detail", node: { id: "wiki_consumer", title: "Workshop checklist" } }],
    nextCursor: null,
  })),
}));
// @ts-expect-error Plain JavaScript portal module.
import { KnowledgeClaimReader } from "./knowledge-claim-reader.js";

let host: HTMLElement;
let saved: { document: Document; window: Window & typeof globalThis };
let restoreListeners: () => void;
const markdown = '<claim id="detail" refs="source:fixture">The workshop uses a checklist.</claim>';
const node = {
  id: "wiki_fixture", revision: 1, markdown,
  claims: [{ id: "detail", start: markdown.indexOf(">") + 1, end: markdown.indexOf("</claim>"), text: "The workshop uses a checklist.", refs: [] }],
};

beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  // Linkedom calls a bubbling listener with the event target as `this`;
  // browsers bind it to the element on which the listener was registered.
  const prototype = dom.window.HTMLElement.prototype;
  const originalListen = prototype.addEventListener;
  const listenSpy = vi.spyOn(prototype, "addEventListener").mockImplementation(function(this: HTMLElement, type: string, listener: any, options: any) {
    const element = this;
    originalListen.call(this, type, (event: Event) => listener.call(element, event), options);
  });
  restoreListeners = () => listenSpy.mockRestore();
  saved = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { document: dom.document, window: dom.window });
  host = dom.document.querySelector("main") as unknown as HTMLElement;
});

afterEach(() => {
  act(() => render(null, host));
  restoreListeners();
  Object.assign(globalThis, saved);
  vi.clearAllMocks();
});

async function openPreview(kind = "mouseover") {
  const indicator = host.querySelector(".kn-claim-indicator") as HTMLElement;
  expect(indicator).not.toBeNull();
  indicator.getBoundingClientRect = () => ({ left: 20, right: 40, top: 20, bottom: 40, width: 20, height: 20, x: 20, y: 20, toJSON() {} });
  await act(async () => {
    indicator.dispatchEvent(new window.Event(kind, { bubbles: true }));
    await Promise.resolve();
  });
}

test.each(["mouseover", "focusin"])("immediate %s after navigation keeps the preview and its loaded usage", async (kind) => {
  // Receive input on the new route before passive effects have flushed.
  render(h(KnowledgeClaimReader, { node }), host);
  await openPreview(kind);
  const preview = host.querySelector('[role="dialog"]');
  expect(preview).not.toBeNull();
  expect(preview?.querySelector('a[href*="wiki_consumer"]')?.textContent).toContain("Workshop checklist");
});

test("new claim markup closes the previous preview before receiving input", async () => {
  act(() => render(h(KnowledgeClaimReader, { node }), host));
  await openPreview();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  act(() => render(h(KnowledgeClaimReader, { node: { ...node, markdown: markdown + "\nUpdated context." } }), host));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await openPreview();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
});
