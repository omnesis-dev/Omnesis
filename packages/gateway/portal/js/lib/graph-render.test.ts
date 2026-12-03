// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { renderGraph } from "./graph-render.js";

vi.mock("./format.js", () => ({ sourceIconUrl: () => null, sourceLabel: (id: string) => `Source ${id}` }));
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const dom = parseHTML("<html><body><svg id='graph'></svg></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  const svg = dom.document.querySelector("svg") as unknown as SVGSVGElement;
  svg.getBoundingClientRect = () => ({ left: 10, top: 20, right: 610, bottom: 420, width: 600, height: 400, x: 10, y: 20, toJSON: () => ({}) });
  return svg;
}

test("documents and people render as named navigation links with keyboard activation", () => {
  const svg = setup();
  const doc = { id: "doc:a", kind: "document", documentId: "a/b", title: "Project sketch", sourceId: "example-docs", depth: 0 };
  const person = { id: "person:p", kind: "person", personId: "p1", canonicalName: "Maya", depth: 1 };
  const row = { id: "row:r", kind: "analytics-row", tableName: "measurements", depth: 1 };
  const activate = vi.fn();
  renderGraph(svg, { vertices: [doc, person, row], edges: [], seeds: [doc.id] }, { onVertexClick: activate });
  const links = svg.querySelectorAll("a.graph-node");
  expect(links.length).toBe(2);
  expect(links[0].getAttribute("href")).toBe("/portal/doc/a%2Fb");
  expect(links[0].getAttribute("tabindex")).toBe("0");
  expect(links[0].getAttribute("aria-label")).toContain("Project sketch, Document · Source example-docs");
  expect(links[1].getAttribute("aria-label")).toBe("Maya, Person");
  expect(svg.querySelector('.graph-node[role="img"]')?.getAttribute("aria-label")).toBe("measurements, Analytics row");
  for (const key of ["Enter", " "]) {
    const event = Object.assign(new window.Event("keydown", { cancelable: true }), { key });
    links[0].dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  }
  expect(activate).toHaveBeenCalledTimes(2);
  expect(activate.mock.calls[0][0].documentId).toBe("a/b");
  const modified = Object.assign(new window.Event("click", { cancelable: true }), { ctrlKey: true });
  links[0].dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
  expect(activate).toHaveBeenCalledTimes(2);
  const plain = new window.Event("click", { cancelable: true });
  links[0].dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(activate).toHaveBeenCalledTimes(3);
  expect(svg.textContent).not.toContain("📄");
});

test("duplicate detail opens on focus as well as hover and dismisses on blur", () => {
  const svg = setup();
  const hover = vi.fn();
  const doc = { id: "doc:a", kind: "document", documentId: "a", title: "Project sketch", depth: 0,
    mergedDocuments: [{ documentId: "a", sourceId: "example-docs" }, { documentId: "b", sourceId: "example-files" }] };
  renderGraph(svg, { vertices: [doc], edges: [] }, { onVertexHover: hover });
  const node = svg.querySelector("a.graph-node") as SVGElement;
  node.getBoundingClientRect = () => ({ left: 30, top: 50, right: 78, bottom: 98, width: 48, height: 48, x: 30, y: 50, toJSON: () => ({}) });
  node.dispatchEvent(new window.Event("focus"));
  expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: "a" }), expect.objectContaining({ left: 20, top: 30 }));
  expect(node.getAttribute("aria-label")).toContain("2 duplicate documents");
  node.dispatchEvent(new window.Event("blur"));
  expect(hover).toHaveBeenLastCalledWith(null, null);
  node.dispatchEvent(new window.Event("mouseenter"));
  expect(hover).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: "a" }), expect.any(Object));
});
