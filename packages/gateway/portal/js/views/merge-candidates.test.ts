// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises a plain-JS portal view from vitest. All fixture data is invented.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listMergeCandidates: vi.fn(),
  mergeCluster: vi.fn(),
  denyMergeCandidate: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import { MergeCandidatesView } from "./merge-candidates.js";

const person = (id, name) => ({ id, canonicalName: name, aliases: [{ aliasType: "email", alias: `${id}@example.com` }] });
const candidate = (id, clusterId, a, b, lane = null) => ({
  id, clusterId, resolvedSideA: [a], resolvedSideB: [b], adjudicationVerdict: null, adjudicationReason: null, needsOperator: false,
  judgement: lane && { id: `dec_${id}`, purpose: "merge-judge", lane, verdict: "pass", score: 2, threshold: 3, enforced: false, createdAt: 1 },
});
const [maya, mobile, work] = [person("maya", "Maya Reeves"), person("mobile", "Maya (mobile)"), person("work", "M. Reeves")];
const [jamie, jay] = [person("jamie", "Jamie Lopez"), person("jay", "J. Lopez")];

let host, originalDocument, originalWindow;
const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const serve = (...items) =>
  api.listMergeCandidates.mockResolvedValue({
    items, counts: { pending: items.length, accepted: 0, denied: 1 }, pageInfo: { hasMore: false, nextCursor: null, limit: 20 },
  });
const group = (index = 0) => host.querySelectorAll(".mc-cluster")[index];
const ticks = (index) => [...group(index).querySelectorAll(".mc-check")].map((box) => box.getAttribute("aria-checked") === "true");
const press = async (node) => { await act(async () => node.click()); await flush(); };
const button = (index, label) => [...group(index).querySelectorAll("button")].find((node) => node.textContent.trim() === label);

beforeEach(async () => {
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  host = parsed.document.querySelector("#root");
  for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue({});
});
afterEach(async () => {
  await act(() => render(null, host));
  globalThis.document = originalDocument;
  globalThis.window = originalWindow;
});
const mount = async () => { await act(async () => render(h(MergeCandidatesView, {}), host)); await flush(); };

describe("possible duplicates", () => {
  it("offers to try again when the list did not load", async () => {
    api.listMergeCandidates.mockRejectedValueOnce(new Error("The gateway did not answer"));
    await mount();
    expect(host.querySelector(".portal-page-state h2").textContent).toBe("Couldn't load possible duplicates");
    serve(candidate("c1", "k1", jamie, jay, "merge"));
    await press(host.querySelector(".portal-page-state button"));
    expect(host.querySelector(".portal-page-state")).toBeNull();
    expect(group().textContent).toContain("Jamie Lopez");
  });

  it("ticks everyone, unless an opinion on the group is not that they are the same", async () => {
    serve(
      candidate("c1", "k1", jamie, jay, "merge"),
      candidate("c2", "k2", maya, mobile, "merge"),
      candidate("c3", "k2", maya, work, "unsure"),
    );
    await mount();
    expect(host.querySelector("h2").textContent).toBe("Possible duplicates");
    expect(host.querySelector(".mc-explainer").textContent).toBe(
      "Tick the people who are the same person and untick anyone who isn’t, then merge them.",
    );
    expect(ticks(0)).toEqual([true, true]);
    expect(button(0, "Merge 2 people").hasAttribute("disabled")).toBe(false);
    expect(ticks(1)).toEqual([false, false, false]);
    expect(button(1, "Merge").hasAttribute("disabled")).toBe(true);
    expect([...group(1).querySelectorAll(".mc-opinion-pair")].map((node) => node.textContent)).toEqual([
      "Maya Reeves and Maya (mobile)", "Maya Reeves and M. Reeves",
    ]);
  });

  it("keeps what the owner ticked and unticked when the list is read again", async () => {
    const unsure = [candidate("c2", "k2", maya, mobile, "unsure"), candidate("c3", "k2", maya, work)];
    serve(candidate("c1", "k1", jamie, jay), ...unsure);
    await mount();
    await press(group(0).querySelectorAll(".mc-check")[1]);
    await press(group(1).querySelectorAll(".mc-check")[0]);
    await press(group(1).querySelectorAll(".mc-check")[2]);
    // Back from the dismissed list, the page is read again.
    const [review, dismissed] = host.querySelectorAll(".segmented button");
    await press(dismissed);
    expect(host.querySelector(".mc-explainer")).toBeNull();
    await press(review);
    expect(ticks(0)).toEqual([true, false]);
    expect(ticks(1)).toEqual([true, false, true]);
    await press(button(1, "Merge 2 people"));
    expect(api.mergeCluster).toHaveBeenCalledWith(["maya", "work"]);
    expect(host.querySelector(".mc-notice").textContent).toBe("Merged 2 people. You can undo this in Merge rules.");
  });

  it("ticks and unticks a whole group", async () => {
    serve(candidate("c1", "k1", maya, mobile, "unavailable"));
    await mount();
    expect(group().querySelector(".mc-opinion-sentence").textContent).toBe("Omnesis couldn’t check this one.");
    await press(button(0, "Tick all"));
    expect(ticks(0)).toEqual([true, true]);
    await press(button(0, "Untick all"));
    expect(ticks(0)).toEqual([false, false]);
  });
});
