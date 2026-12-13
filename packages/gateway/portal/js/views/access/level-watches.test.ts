// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const api = vi.hoisted(() => ({
  getSourceFilterEditor: vi.fn(),
  getSourceFilterOptions: vi.fn(),
  previewSourceFilter: vi.fn(),
  resyncSource: vi.fn(),
}));
vi.mock("../../api.js", () => api);
// @ts-expect-error — Portal modules are JavaScript.
import { LevelFlow } from "./level-flow.js";
// @ts-expect-error — Portal modules are JavaScript.
import { releaseSummary, watchesSummary } from "./level-review.js";
// @ts-expect-error — Portal modules are JavaScript.
import { newGrantRule } from "../../components/grant-builder-state.js";

const EVERY_SOURCE =
  "Agents learn what a watch saw only by asking Answer, so watches need Answer to use every source, including new ones.";
const UNFILTERED = `${EVERY_SOURCE.slice(0, -1)}, with no filters.`;
const source = { id: "invented:maya@example.com", displayName: "Invented provider" };
const policies = [{ id: "invented-policy", name: "Invented policy" }];
const everySource = {
  ...newGrantRule("answer", "invented-policy"),
  sources: { mode: "all", sourceIds: [] },
};

/** linkedom keeps a checkbox's rendered state in the attribute until code sets the property. */
const isChecked = (input: HTMLInputElement) =>
  Object.hasOwn(input, "checked") ? input.checked : input.hasAttribute("checked");

let host: HTMLElement;
beforeEach(() => {
  const dom = parseHTML("<html><body><div id='root'></div></body></html>");
  Object.assign(globalThis, { document: dom.document, window: dom.window });
  host = dom.document.querySelector("#root") as unknown as HTMLElement;
});
afterEach(async () => {
  await act(async () => render(null, host));
});

function flow(answer: object, extra: Record<string, unknown> = {}) {
  return h(LevelFlow, {
    step: "watches",
    onStep: vi.fn(),
    rules: { answer },
    initial: { answer },
    onRules: vi.fn(),
    sources: [source],
    policies,
    sourceFiltersEnabled: true,
    accessLevel: "invented-level",
    isNew: true,
    linkDirect: true,
    onLinkDirect: vi.fn(),
    disabled: false,
    ...extra,
  });
}

const choices = () => [...host.querySelectorAll<HTMLInputElement>(".guided-watches input[type=radio]")];
const question = () => host.querySelector(".guided-question h3")?.textContent ?? "";
async function choose(input: HTMLInputElement) {
  input.checked = true;
  await act(async () => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
}

test("watches are their own step only while the gateway offers them or the level keeps them", async () => {
  // Without the feature, a new level's walk has no Watches step: it opens on the first decision.
  await act(async () => render(flow(everySource), host));
  expect(choices()).toEqual([]);

  const onRules = vi.fn();
  await act(async () => render(flow(everySource, { onRules, offerWatches: true }), host));
  expect(question()).toBe("Can agents keep watches?");
  expect(host.textContent).not.toContain("How should answers be released?");
  expect(choices().map((input) => isChecked(input))).toEqual([true, false, false]);
  expect(choices().some((input) => input.disabled)).toBe(false);
  await choose(choices()[1]!);
  expect(onRules).toHaveBeenLastCalledWith(
    expect.objectContaining({ answer: { ...everySource, watches: "policy" } }),
  );
  await choose(choices()[2]!);
  expect(onRules).toHaveBeenLastCalledWith(
    expect.objectContaining({ answer: { ...everySource, watches: "ask" } }),
  );

  // Kept without the feature: still offered, so it can be turned off.
  const off = vi.fn();
  await act(async () => render(null, host));
  await act(async () => render(flow({ ...everySource, watches: "ask" }, { onRules: off }), host));
  expect(choices().map((input) => isChecked(input))).toEqual([false, false, true]);
  await choose(choices()[0]!);
  expect(off).toHaveBeenLastCalledWith(expect.objectContaining({ answer: everySource }));
});

test.each([
  ["a narrower source list", { sources: { mode: "allowlist", sourceIds: [source.id] } }, EVERY_SOURCE],
  [
    "a source filter",
    {
      scopePolicies: [
        {
          sourceId: source.id,
          audience: { accessLevel: "invented-level", capability: "answer" },
          rules: [],
          otherwise: "hide",
        },
      ],
    },
    UNFILTERED,
  ],
])("while Answer has %s, only No watches is available, with why and a way to Answer's sources", async (_label, narrowing, reason) => {
  const narrowed = { ...everySource, ...narrowing };
  const onStep = vi.fn();
  await act(async () => render(flow(narrowed, { offerWatches: true, onStep }), host));
  expect(choices().map((input) => input.disabled)).toEqual([false, true, true]);
  const blocked = host.querySelector(".guided-watches-blocked")!;
  expect(blocked.textContent).toContain(reason);
  // Filters are named only when Answer has some.
  if (reason === EVERY_SOURCE) expect(blocked.textContent).not.toContain("filter");
  const change = blocked.querySelector("button")!;
  expect(change.textContent?.trim()).toMatch(/’s sources$/);
  await act(async () => {
    change.dispatchEvent(new window.Event("click", { bubbles: true }));
  });
  expect(onStep).toHaveBeenLastCalledWith("answer-data");
});

test("the release summary leaves watches to their own summary", () => {
  expect(releaseSummary({ ...everySource, watches: "ask" }, policies)).toBe(
    "Privacy review · Invented policy",
  );
  expect(watchesSummary({ ...everySource, watches: "ask" })).toBe("Keeps watches you approve");
  expect(watchesSummary(everySource)).toBe("No watches");
});
