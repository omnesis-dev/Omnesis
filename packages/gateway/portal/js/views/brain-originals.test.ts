// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const summaries = vi.hoisted(() => vi.fn());
vi.mock("../api.js", async (original) => ({
  ...(await original<object>()),
  getDocumentSummariesBulk: summaries,
}));
// @ts-expect-error — portal modules are plain JavaScript.
import { setSourceMeta } from "../lib/format.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { ContextSnapshot } from "./cognition-context.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { CapturedTurn } from "./cognition-turn.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { CheckResults } from "./knowledge-answer-checks.js";

const asOf = Date.parse("2027-04-09T09:00:00Z");
const preview = {
  status: "ready",
  asOf,
  timeZone: "UTC",
  today: [
    {
      when: "10:00",
      status: "scheduled",
      text: "Paint the scenery",
      refs: ["loop:studio", "source:plan", "source:missing"],
    },
  ],
  week: [
    {
      when: "Sunday",
      status: "due",
      text: "Return the props",
      refs: ["source:plan#evidence:date", "source:rental", "source:../invalid"],
    },
  ],
  overview: { text: "[Paperwork](source:prose)" },
  timing: [],
  directory: [],
};
const plan = { source_id: "fixture:scenery", title: "Unused document title" };
const summariesResult = { docs: { plan, rental: { source_id: "fixture:other" } } };

let host: HTMLElement;
let dom: ReturnType<typeof parseHTML>;
beforeEach(() => {
  dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = document.querySelector("main")!;
  summaries.mockReset().mockResolvedValue(summariesResult);
  setSourceMeta({
    fixture: { icon: "/icons/fixture.png" },
    "fixture:scenery": { icon: "/icons/scenery.png" },
  });
});
afterEach(async () => {
  await act(async () => render(null, host));
  setSourceMeta({});
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}
async function visibility(hidden: boolean) {
  Object.defineProperty(dom.document, "hidden", { value: hidden, configurable: true });
  await act(async () => {
    dom.document.dispatchEvent(new dom.window.Event("visibilitychange"));
  });
  await settle();
}
function artwork() {
  return [...host.querySelectorAll("img.kn-link-icon--source")].map((img) =>
    img.getAttribute("src"),
  );
}

it("batches only displayed original references and uses account or source artwork", async () => {
  await act(async () => render(h(ContextSnapshot, { data: preview }), host));
  await settle();
  expect(summaries).toHaveBeenCalledExactlyOnceWith(
    ["plan", "missing", "rental"],
    expect.any(AbortSignal),
  );
  expect(artwork()).toEqual(["/icons/scenery.png", "/icons/scenery.png", "/icons/fixture.png"]);
  expect(host.querySelector('a[href="/portal/doc/plan?evidence=date"] img')).not.toBeNull();
  expect(host.querySelector('a[href="/portal/doc/missing"]')?.textContent?.trim()).toBe(
    "Original 2",
  );
  expect(host.textContent).not.toContain(plan.title);
});

it("uses family artwork for a label-only account and a readable name for a source without a logo", async () => {
  setSourceMeta({
    fixture: { icon: "/icons/family.png", label: "Scenery" },
    "fixture:scenery": { label: "Private account" },
    props: { label: "Prop book" },
  });
  summaries.mockResolvedValue({
    docs: { plan, rental: { source_id: "props:backstage@example.com" } },
  });
  await act(async () => render(h(ContextSnapshot, { data: preview }), host));
  await settle();
  expect(artwork()).toEqual(["/icons/family.png", "/icons/family.png"]);
  expect(host.querySelector<HTMLAnchorElement>('a[href="/portal/doc/plan"]')?.title).toBe(
    "Scenery",
  );
  expect(host.querySelector('a[href="/portal/doc/rental"]')?.textContent).toContain(
    "Prop book · Original 2",
  );
  expect(host.textContent).not.toMatch(/Private account|backstage|📄/);
});

it("ignores a superseded response for the same document and cancels on unmount", async () => {
  const first = Promise.withResolvers<unknown>();
  summaries.mockReturnValueOnce(first.promise);
  await act(async () => render(h(ContextSnapshot, { data: preview }), host));
  const signal = summaries.mock.calls[0]![1] as AbortSignal;
  expect(host.textContent).toContain("Paint the scenery");
  await act(async () =>
    render(h(ContextSnapshot, { data: { ...preview, asOf: asOf + 50 } }), host),
  );
  await settle();
  expect(signal.aborted).toBe(true);
  await act(async () => first.resolve({ docs: { plan: { source_id: "fixture:other" } } }));
  expect(artwork()).toEqual(["/icons/scenery.png", "/icons/scenery.png", "/icons/fixture.png"]);
  summaries.mockReturnValueOnce(new Promise(() => {}));
  await act(async () => render(h(ContextSnapshot, { data: preview }), host));
  expect(artwork()).toEqual([]);
  const latest = summaries.mock.calls.at(-1)![1] as AbortSignal;
  await act(async () => render(null, host));
  expect(latest.aborted).toBe(true);
});

it("decorates only the explicit originals of a visible capture and keeps the dispatch exact", async () => {
  const text = '["source:verbatim"]';
  const result = {
    asOf,
    timeZone: "UTC",
    sections: [{ kind: "highlights", text }],
    originals: {
      mode: "appended",
      reason: "current_highlights",
      refs: ["source:plan"],
      characters: 52,
    },
  };
  await visibility(true);
  await act(async () => render(h(CapturedTurn, { result }), host));
  expect(summaries).not.toHaveBeenCalled();
  await visibility(false);
  expect(summaries).toHaveBeenCalledExactlyOnceWith(["plan"], expect.any(AbortSignal));
  expect(artwork()).toEqual(["/icons/scenery.png"]);
  expect(host.querySelector("pre")?.textContent).toBe(text);
  await visibility(true);
  expect(artwork()).toEqual([]);
  summaries.mockRejectedValueOnce(new Error("private"));
  await visibility(false);
  expect(host.textContent).not.toContain("private");
  expect(artwork()).toEqual([]);
  expect(host.querySelector('a[href="/portal/doc/plan"]')).not.toBeNull();
});

it("skips invisible checks and bounds the source lookup to one bulk request", async () => {
  const checks = Array.from({ length: 105 }, (_, i) => ({
    sourceId: "record-" + i,
    claimId: "claim-" + i,
    result: "check_updates",
  }));
  const node = {
    id: "studio",
    revision: 3,
    claims: checks.map((item) => ({ id: item.claimId, text: item.claimId })),
  };
  const data = {
    asOf,
    revision: 2,
    checks: [{ claimId: "missing", sourceId: "invisible" }, ...checks],
    mode: "check_stale_claims",
    index: { state: "not_applicable" },
  };
  await act(async () => render(h(CheckResults, { node, data }), host));
  expect(summaries).not.toHaveBeenCalled();
  await act(async () => render(h(CheckResults, { node, data: { ...data, revision: 3 } }), host));
  await settle();
  expect(summaries).toHaveBeenCalledExactlyOnceWith(
    checks.slice(0, 100).map((item) => item.sourceId),
    expect.any(AbortSignal),
  );
  expect(host.querySelector('a[href="/portal/doc/record-104"]')).not.toBeNull();
});
