// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({ getSourceFilterEditor: vi.fn(), resyncSource: vi.fn() }));
vi.mock("../api.js", () => api);
// @ts-expect-error — portal modules are plain JavaScript.
import { SourceFilterReadinessSummary, resyncForFilters } from "./source-filter-fields.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { clearScopeLabels } from "./source-filter-labels.js";
let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  clearScopeLabels();
  api.getSourceFilterEditor.mockReset();
});
afterEach(() => {
  render(null, host);
  vi.unstubAllGlobals();
});
const editor = (state: Record<string, unknown>) => ({
  sourceId: "fictional:archive",
  fields: [{ field: "extra.room", noun: { one: "room", many: "rooms" }, state }],
  retryAfterMs: 25,
});

test("the page keeps reread progress visible outside a modal and announces readiness", async () => {
  api.getSourceFilterEditor.mockResolvedValueOnce(editor({ status: "resyncing", processed: 12, total: 50, text: "Reading archive: 12 of about 50." }))
    .mockResolvedValue(editor({ status: "ready" }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive" }), host));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Reading archive: 12 of about 50.");
  expect(host.querySelector("progress")?.getAttribute("value")).toBe("12");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Source filters are ready.");
  expect(host.querySelector("progress")).toBeNull();
});

test("an unknown total remains an honest processed count without a determinate bar", async () => {
  api.getSourceFilterEditor.mockResolvedValue(editor({ status: "resyncing", processed: 12, total: null, text: "Reading archive: 12 records so far; total unknown." }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive" }), host));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("12 records so far; total unknown.");
  expect(host.querySelector("progress")).toBeNull();
});

test("a temporary failed refresh keeps polling until the gateway reports readiness", async () => {
  api.getSourceFilterEditor.mockResolvedValueOnce(editor({ status: "resyncing", processed: 12, total: null, text: "Reading archive." }))
    .mockRejectedValueOnce(new Error("temporary"))
    .mockResolvedValue(editor({ status: "ready" }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive" }), host));
  for (let refresh = 0; refresh < 4; refresh++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }
  expect(host.textContent).toContain("Source filters are ready.");
  expect(api.getSourceFilterEditor.mock.calls.length).toBeGreaterThanOrEqual(3);
});


test("a rapidly polling account cannot postpone another account’s readiness refresh", async () => {
  const calls = new Map<string, number>();
  api.getSourceFilterEditor.mockImplementation(async (id: string) => {
    calls.set(id, (calls.get(id) ?? 0) + 1);
    return { sourceId: id, fields: [{ field: "extra.room", noun: { one: "room", many: "rooms" }, state: { status: "resyncing", processed: 1, total: null, text: "Reading." } }], retryAfterMs: id === "fictional:slow" ? 50 : 5 };
  });
  await act(async () => render(h('div', {}, [h(SourceFilterReadinessSummary, { sourceId: "fictional:slow" }), h(SourceFilterReadinessSummary, { sourceId: "fictional:fast" })]), host));
  for (let tick = 0; tick < 12; tick++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    await act(async () => {});
  }
  expect(calls.get("fictional:fast")).toBeGreaterThan(4);
  expect(calls.get("fictional:slow")).toBeGreaterThanOrEqual(2);
});

test("a source status transition refreshes a stopped readiness summary", async () => {
  api.getSourceFilterEditor.mockResolvedValueOnce({ ...editor({ status: "needs-resync", text: "Resync required." }), retryAfterMs: undefined })
    .mockResolvedValue(editor({ status: "resyncing", processed: 3, total: null, text: "Reading 3 documents." }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive", refreshKey: "synced" }), host));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Resync required.");
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive", refreshKey: "syncing" }), host));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Reading 3 documents.");
});

test("a status transition during a read obtains a fresh response after the old one", async () => {
  let finish!: (value: unknown) => void;
  api.getSourceFilterEditor.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(editor({ status: "resyncing", processed: 3, total: null, text: "Reading 3 documents." }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive", refreshKey: "synced" }), host));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive", refreshKey: "syncing" }), host));
  await act(async () => finish({ ...editor({ status: "needs-resync", text: "Old response." }), retryAfterMs: undefined }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Reading 3 documents.");
  expect(api.getSourceFilterEditor).toHaveBeenCalledTimes(2);
});


test("a modal resync refreshes the stopped summary cache for the same account", async () => {
  api.resyncSource.mockResolvedValue({ ok: true });
  api.getSourceFilterEditor.mockResolvedValueOnce({ ...editor({ status: "needs-resync", text: "Resync required." }), retryAfterMs: undefined })
    .mockResolvedValue(editor({ status: "resyncing", processed: 3, total: null, text: "Reading 3 documents." }));
  await act(async () => render(h(SourceFilterReadinessSummary, { sourceId: "fictional:archive" }), host));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Resync required.");
  await act(async () => { await resyncForFilters({ id: "fictional:archive" }); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(host.textContent).toContain("Reading 3 documents.");
});
