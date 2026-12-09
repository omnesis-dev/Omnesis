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
import { releaseSummary } from "./level-review.js";
// @ts-expect-error — Portal modules are JavaScript.
import { newGrantRule } from "../../components/grant-builder-state.js";

const MESSAGE =
  "Watches needs Answer over every source: the agent learns what a watch saw only by asking Answer.";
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
    step: "release",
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

const watchesBox = () => host.querySelector<HTMLInputElement>(".grant-builder-watches input");

test("offers watches with Answer's release only when the gateway has the feature on, and keeps them removable", async () => {
  await act(async () => render(flow(everySource), host));
  expect(watchesBox()).toBeNull();

  const onRules = vi.fn();
  await act(async () => render(flow(everySource, { onRules, offerWatches: true }), host));
  expect(host.querySelector(".grant-builder-watches")?.textContent).toContain(
    "An agent can ask Omnesis to tell it when something happens.",
  );
  const box = watchesBox()!;
  expect(isChecked(box)).toBe(false);
  expect(box.disabled).toBe(false);
  box.checked = true;
  await act(async () => {
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  // On means the privacy policy decides each watch, unless the owner asks for every one.
  expect(onRules).toHaveBeenLastCalledWith(
    expect.objectContaining({ answer: { ...everySource, watches: "policy" } }),
  );

  const watching = { ...everySource, watches: "policy" };
  await act(async () => render(flow(watching, { onRules, offerWatches: true }), host));
  const radios = [...host.querySelectorAll<HTMLInputElement>(".grant-builder-watch-approval input")];
  expect(radios.map((radio) => isChecked(radio))).toEqual([true, false]);
  radios[1]!.checked = true;
  await act(async () => {
    radios[1]!.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  expect(onRules).toHaveBeenLastCalledWith(
    expect.objectContaining({ answer: { ...everySource, watches: "ask" } }),
  );

  // On without the feature: still offered, so it can be turned off.
  const off = vi.fn();
  await act(async () => render(null, host));
  await act(async () => render(flow({ ...everySource, watches: "ask" }, { onRules: off }), host));
  expect(isChecked(watchesBox()!)).toBe(true);
  watchesBox()!.checked = false;
  await act(async () => {
    watchesBox()!.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  expect(off).toHaveBeenLastCalledWith(expect.objectContaining({ answer: everySource }));
});

test.each([
  ["a narrower source list", { sources: { mode: "allowlist", sourceIds: [source.id] } }],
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
  ],
])("disables watches while Answer has %s, and says why", async (_label, narrowing) => {
  const narrowed = { ...everySource, ...narrowing };
  await act(async () => render(flow(narrowed, { offerWatches: true }), host));
  expect(watchesBox()!.disabled).toBe(true);
  expect(host.querySelector(".grant-builder-watches")?.textContent).toContain(MESSAGE);
});

test("the release summary says how watches are approved", () => {
  expect(releaseSummary({ ...everySource, watches: "ask" }, policies)).toBe(
    "Privacy review · Invented policy · Keeps watches you approve",
  );
  expect(releaseSummary(everySource, policies)).toBe("Privacy review · Invented policy");
});
