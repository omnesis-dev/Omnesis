// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { GraphView } from "./graph.js";

const { getDocumentGraph, navigate } = vi.hoisted(() => ({ getDocumentGraph: vi.fn(), navigate: vi.fn() }));
vi.mock("../api.js", () => ({ getDocumentGraph, lookupDocumentsByUrl: vi.fn() }));
vi.mock("../lib/router.js", () => ({ navigate, replaceUrl: vi.fn() }));
vi.mock("../lib/graph-render.js", () => ({ renderGraph: vi.fn() }));
vi.mock("../lib/format.js", () => ({ sourceLabel: (id: string) => id === "example-docs" ? "Example documents" : "Example files" }));
let host: HTMLElement;
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); vi.clearAllMocks(); });

test("text alternative includes collapsed members, source identities, people and connections", async () => {
  const dom = parseHTML("<html><body><div id='test'></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  host = dom.document.querySelector("#test") as unknown as HTMLElement;
  getDocumentGraph.mockResolvedValue({ vertices: [
    { id: "doc:a", documentId: "a", kind: "document", title: "Project sketch", sourceId: "example-docs", depth: 0 },
    { id: "doc:b", documentId: "b", kind: "document", title: "Project copy", sourceId: "example-files", depth: 1 },
    { id: "person:p", personId: "p", kind: "person", canonicalName: "Maya", depth: 1 },
  ], edges: [
    { from: "doc:a", to: "doc:b", type: "duplicate-content", directed: false },
    { from: "doc:a", to: "person:p", type: "author", directed: true },
  ], seeds: ["doc:a"], stats: { maxDepthReached: 1, elapsedMs: 2 }, truncated: false });
  await act(async () => render(h(GraphView, { initialDocumentId: "a" }), host));
  await vi.waitFor(() => expect(host.querySelector(".graph-debug-node-list")).not.toBeNull());
  const list = host.querySelector(".graph-debug-node-list")!;
  expect(list.querySelector("summary")?.textContent).toContain("2 vertices, 1 connection");
  expect(list.textContent).toContain("Example documents, Example files");
  expect(list.querySelector('a[href="/portal/doc/b"]')?.textContent).toBe("Project copy");
  expect(list.querySelector('a[href="/portal/people/p"]')?.textContent).toBe("Maya");
  expect(list.textContent).toContain("author");
  expect(host.querySelector("svg")?.getAttribute("role")).toBe("group");
  const link = list.querySelector('a[href="/portal/doc/b"]')!;
  const modified = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { ctrlKey: true });
  link.dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
  expect(navigate).not.toHaveBeenCalled();
  link.dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  expect(navigate).toHaveBeenCalledWith("/portal/doc/b");
});
