// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises a plain-JS portal view from vitest. All fixture data is invented.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listMergeRuleGroups: vi.fn() }));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import { MergeRulesView } from "./merge-rules.js";

const saved = { document: globalThis.document, window: globalThis.window };
let host;

beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  Object.assign(globalThis, { document: dom.document, window: dom.window });
  host = dom.document.querySelector("main");
});
afterEach(() => {
  act(() => render(null, host));
  Object.assign(globalThis, saved);
});
const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

it("offers to try again when the merge rules did not load", async () => {
  api.listMergeRuleGroups
    .mockRejectedValueOnce(new Error("The gateway did not answer"))
    .mockResolvedValue({ items: [], pageInfo: { hasMore: false, nextCursor: null, limit: 20 } });
  await act(async () => render(h(MergeRulesView, {}), host));
  await flush();
  expect(host.querySelector(".portal-page-state h2").textContent).toBe("Couldn't load merge rules");

  await act(async () => host.querySelector(".portal-page-state button").click());
  await flush();
  expect(host.querySelector(".portal-page-state")).toBeNull();
  expect(host.querySelector(".pc-empty-state-title")).not.toBeNull();
});
