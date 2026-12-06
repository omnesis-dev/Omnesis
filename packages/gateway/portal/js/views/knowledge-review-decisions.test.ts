// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getKnowledgeNodeDecisions: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — the portal module is plain JavaScript.
import { KnowledgeReviewDecisions } from "./knowledge-reader.js";
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
async function mount(id = "wiki_fixture") {
  await act(async () => render(h(KnowledgeReviewDecisions, { node: { id, revision: 1 } }), host));
  await act(async () => {});
}
it("shows review audit results directly and distinguishes no recorded judgement from a truncated history", async () => {
  api.getKnowledgeNodeDecisions.mockResolvedValue({ items: [], truncated: true });
  await mount();
  expect(api.getKnowledgeNodeDecisions).toHaveBeenCalledWith("wiki_fixture");
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).toContain("No review judgements recorded.");
  expect(host.textContent).toContain("Additional recorded checks are not shown.");
});
it("offers a scoped retry after a failed audit read", async () => {
  api.getKnowledgeNodeDecisions.mockRejectedValueOnce(new Error("Fixture request failed"));
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Fixture request failed");
  api.getKnowledgeNodeDecisions.mockResolvedValueOnce({ items: [] });
  await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
  await act(async () => {});
  expect(api.getKnowledgeNodeDecisions).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("No review judgements recorded.");
});
it("ignores a delayed audit response after another page is selected", async () => {
  let resolveOld!: (data: { items: []; truncated: boolean }) => void;
  api.getKnowledgeNodeDecisions.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
  await mount("old_fixture");
  api.getKnowledgeNodeDecisions.mockResolvedValueOnce({ items: [] });
  await mount("new_fixture");
  await act(async () => resolveOld({ items: [], truncated: true }));
  expect(host.textContent).not.toContain("Additional recorded checks are not shown.");
});
