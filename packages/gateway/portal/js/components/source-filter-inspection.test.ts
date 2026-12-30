// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({ getUncheckedFilterRecords: vi.fn(), getSourceFilterEditor: vi.fn(), resyncSource: vi.fn() }));
vi.mock("../api.js", () => api);
// @ts-expect-error — portal modules are plain JavaScript.
import { HiddenRecordLines } from "./source-filter-preview.js";
let host: HTMLElement;
const policy = { sourceId: "fictional:archive", audience: { accessLevel: "fictional", capability: "direct" }, rules: [{ action: "share", match: [] }], otherwise: "hide" };
const data = { sourceId: policy.sourceId, tooOld: 2, unmatched: 0 };
beforeEach(() => {
  const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  api.getUncheckedFilterRecords.mockReset();
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
async function flush() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }

test("refreshing an unchanged saved policy does not reappend the inspector's current page", async () => {
  api.getUncheckedFilterRecords.mockResolvedValueOnce({ sourceId: data.sourceId, items: [{ id: "first", title: "First note", reason: "older" }], nextCursor: "first" })
    .mockResolvedValue({ sourceId: data.sourceId, items: [{ id: "second", title: "Second note", reason: "older" }] });
  await act(async () => render(h(HiddenRecordLines, { data, policy }), host));
  await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
  await flush();
  const more = host.querySelector(".source-filter-unchecked-records > button") as HTMLButtonElement | null;
  expect(more).not.toBeNull();
  await act(async () => more!.click());
  await flush();
  expect(host.querySelectorAll("li")).toHaveLength(2);
  await act(async () => render(h(HiddenRecordLines, { data: { ...data }, policy: JSON.parse(JSON.stringify(policy)) }), host));
  await flush();
  expect(api.getUncheckedFilterRecords).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll("li")).toHaveLength(2);
});

test("one reason stands alone, with optional sync coverage and no assumed sync error", () => {
  const counts = { ...data, tooOld: 1, rereadLimit: "Only the configured period is included." };
  act(() => render(h(HiddenRecordLines, { data: counts, policy }), host));
  expect(host.querySelector("strong")).toBeNull();
  expect(host.querySelector("p")?.textContent).toBe(
    "1 record is missing up-to-date details for this filter, so agents can’t see it.",
  );
  const details = host.querySelector("details")!;
  expect(details.hasAttribute("open")).toBe(false);
  expect(details.querySelector("summary")?.textContent).toBe("What does this sync cover?");
  expect(details.querySelector("p")?.textContent).toBe(counts.rereadLimit);
  expect(host.querySelector("button")?.textContent).toBe("Inspect hidden items");
  act(() => render(h(HiddenRecordLines, { data, policy }), host));
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).toContain("2 records are missing up-to-date details");
});

test("a long title is cut to two lines, and the whole of it stays on the link", async () => {
  const title = "Fictional quarterly review ".repeat(20).trim();
  api.getUncheckedFilterRecords.mockResolvedValue({ sourceId: data.sourceId, items: [{ id: "long", title, reason: "older" }] });
  await act(async () => render(h(HiddenRecordLines, { data, policy }), host));
  await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
  await flush();
  expect(host.querySelector(".source-filter-unchecked-item > a")?.getAttribute("title")).toBe(title);
  const css = readFileSync(new URL("../../css/source-filters.css", import.meta.url), "utf8");
  expect(/\.source-filter-unchecked-item > a \{[^}]*\}/.exec(css)?.[0]).toContain("-webkit-line-clamp: 2");
});
