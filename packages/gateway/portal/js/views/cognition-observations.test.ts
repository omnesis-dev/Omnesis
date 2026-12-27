// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getCognitionObservations: vi.fn(),
  getCognitionObservation: vi.fn(),
  getStatus: vi.fn(),
}));
const routing = vi.hoisted(() => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
vi.mock("../lib/router.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...routing }));
import {
  OBSERVATION_STATE_FILTERS,
  ObservationsTab,
  applyObservationFilterChange,
  closeReasonLabel,
  observationScoreParts,
  observationScoreSummary,
  observationStateColor,
  shippedMessageHref,
  // @ts-expect-error — the portal is plain JS, no .d.ts ships alongside.
} from "./cognition-observations.js";

describe("observation rendering helpers", () => {
  it("reads the decision model's three judgements with their scales", () => {
    const scores = { consequence: 3, timing: 1, alreadyKnown: 0.2, modelId: "fixture-decision", at: 1 };
    expect(observationScoreParts(scores)).toEqual([
      { key: "consequence", label: "Consequence", value: "3/4" },
      { key: "timing", label: "Timing", value: "1/3" },
      { key: "alreadyKnown", label: "Already known", value: "20%" },
    ]);
    expect(observationScoreSummary(scores)).toBe("Consequence 3/4 · Timing 1/3 · Already known 20%");
  });

  it("reads missing judgements as dashes and missing scores as not scored", () => {
    expect(observationScoreSummary({ consequence: null, timing: 0, alreadyKnown: null, modelId: null, at: 1 })).toBe(
      "Consequence — · Timing 0/3 · Already known —",
    );
    expect(observationScoreSummary(null)).toBe("not scored");
  });

  it("explains every close reason and passes an unknown one through readably", () => {
    expect(closeReasonLabel(null)).toBeNull();
    expect(closeReasonLabel("below_bar")).toBe("Below the bar this morning");
    expect(closeReasonLabel("already_known")).toBe("The user already knows it");
    expect(closeReasonLabel("suppressed")).toBe("The user asked not to see it");
    expect(closeReasonLabel("some_new_reason")).toBe("some new reason");
  });

  it("links a shipped observation to the conversation its brief message sits in", () => {
    expect(shippedMessageHref({ shippedConversationId: "conv/morning" })).toBe("/portal/agent/conv%2Fmorning");
    expect(shippedMessageHref({ shippedConversationId: null })).toBeNull();
  });

  it("colours every lifecycle state and filters on open (live + held) by default", () => {
    const colors = ["live", "held", "shipped", "dropped"].map(observationStateColor);
    expect(new Set(colors).size).toBe(4);
    expect(OBSERVATION_STATE_FILTERS[0].value).toBe("open");
  });
});


describe("observation filtering and navigation", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    host = dom.document.querySelector("main") as unknown as HTMLElement;
    api.getStatus.mockResolvedValue({ brain: { active: true } });
    api.getCognitionObservations.mockResolvedValue({ items: [] });
    api.getCognitionObservation.mockResolvedValue({
      observation: { id: "obs_fixture", summary: "A fictional deadline", state: "live" },
      relatedLoops: [], decisions: [], provenance: null,
    });
  });
  afterEach(() => {
    render(null, host);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  async function mount(selectedId: string | null = null) {
    await act(async () => render(h(ObservationsTab, { selectedId }), host));
    await act(async () => {});
  }
  const button = (label: string) => [...host.querySelectorAll("button")].find((element) => element.textContent?.trim().startsWith(label))!;

  it("offers all states for an empty filter and explains an empty history", async () => {
    await mount();
    expect(api.getCognitionObservations).toHaveBeenLastCalledWith({ state: "open", limit: 50, cursor: undefined });
    await act(async () => button("Show all observations").click());
    await act(async () => {});
    expect(api.getCognitionObservations).toHaveBeenLastCalledWith({ limit: 50, cursor: undefined });
    expect(host.textContent).toContain("No observations recorded yet.");
    expect(host.textContent).toContain("Agent runs add observations");
    expect(button("Show all observations")).toBeUndefined();
  });

  it("clears the selected observation on a changed state but leaves an active filter alone", async () => {
    await mount("obs_fixture");
    await act(async () => button("Open").click());
    expect(routing.replaceRoute).not.toHaveBeenCalled();
    await act(async () => button("Shipped").click());
    expect(routing.replaceRoute).toHaveBeenCalledWith("/portal/debug/brain/observations");
    expect(api.getCognitionObservations).toHaveBeenLastCalledWith({ state: "shipped", limit: 50, cursor: undefined });
  });

  it("switches from the selected inspector to a different view without preserving its history entry", async () => {
    await mount("obs_fixture");
    await act(async () => button("Morning brief").click());
    expect(routing.replaceRoute).toHaveBeenCalledWith("/portal/debug/brain/observations");
    expect(routing.navigate).not.toHaveBeenCalled();
  });

  it("preserves browser modified and middle clicks on observation back links", async () => {
    await mount("obs_fixture");
    const link = host.querySelector('[aria-label="Close details"]')!;
    for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      const event = new window.Event("click", { bubbles: true, cancelable: true });
      Object.assign(event, { button: 0, ...extra });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(routing.navigate).not.toHaveBeenCalled();
    const click = new window.Event("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(routing.navigate).toHaveBeenCalledWith("/portal/debug/brain/observations");
  });

  it("uses the full-width catalogue until an observation is selected", async () => {
    api.getCognitionObservations.mockResolvedValue({ items: [{ id: "obs_fixture", summary: "A fictional deadline", state: "live", createdAt: "2026-01-01T00:00:00Z" }], nextCursor: null });
    await mount();
    expect(host.querySelector(".observation-row")?.getAttribute("href")).toBe("/portal/debug/brain/observations/obs_fixture");
    expect(host.querySelector(".cognition-detail")?.textContent).toBe("");
    expect(host.textContent).toContain("1 observation");
  });

  it("identifies initial scores and a sent brief even if its conversation is unavailable", async () => {
    const observation = {
      id: "obs/example", state: "shipped", summary: "A fictional deadline",
      createdAt: 1, createdByRun: "run/source", shippedAt: 2, shippedMessageId: "message_example",
      notedScores: { consequence: 2, timing: 1, alreadyKnown: 0.2, at: 1 },
    };
    api.getCognitionObservations.mockResolvedValue({ items: [observation] });
    api.getCognitionObservation.mockResolvedValue({ observation, decisions: [] });
    await mount(observation.id);
    const row = host.querySelector(".observation-row-scores");
    expect(row?.getAttribute("title")).toBe("Scores when noted");
    expect(row?.textContent).toContain("2/4");
    const detail = host.querySelector(".observation-inspector");
    expect(detail?.textContent).toContain("Scores when noted");
    expect(detail?.textContent).toContain("2/4");
    expect(detail?.textContent).toContain("message_example");
    expect(detail?.textContent).not.toContain("not shipped");
    expect(detail?.querySelector('a[href="/portal/debug/brain/runs/run%2Fsource"]')).not.toBeNull();
    expect(detail?.querySelector('a[href="/portal/debug/brain/knowledge/obs%2Fexample?kind=observation"]')).not.toBeNull();
  });

  it("keeps evidence and record detail accessible without putting them ahead of the explanation", async () => {
    api.getCognitionObservation.mockResolvedValue({
      observation: { id: "obs_fixture", summary: "A fictional deadline", state: "live", why: "The invented plan has a new due date", citations: [], claims: [{docId:"doc_example", quote:"The deadline changed", verification:"entailed"}], createdByRun:"run_example" },
      relatedLoops: [], decisions: [], provenance: null,
    });
    await mount("obs_fixture");
    expect(host.querySelector('[aria-label="Observation content"]')?.textContent).toContain("The invented plan has a new due date");
    expect(host.querySelector('[aria-label="Observation evidence"]')).toBeNull();
    await act(async () => button("Evidence").click());
    expect(host.querySelector('[aria-label="Observation evidence"]')?.textContent).toContain("The deadline changed");
    await act(async () => button("Record").click());
    expect(host.querySelector('[aria-label="Observation record"]')?.textContent).toContain("run_example");
    expect(host.querySelector('[aria-label="Observation record"]')?.textContent).toContain("obs_fixture");
    await act(async () => button("Decisions").click());
    expect(host.querySelector('[aria-label="Observation decisions"]')?.textContent).toContain("No salience judgements recorded");
  });

  it("keeps a filter change on the list local and ignores an unchanged value", () => {
    const setter = vi.fn();
    expect(applyObservationFilterChange(null, "open", "all", setter)).toBe(true);
    expect(setter).toHaveBeenCalledWith("all");
    expect(routing.replaceRoute).not.toHaveBeenCalled();
    setter.mockClear();
    expect(applyObservationFilterChange("obs_fixture", "open", "open", setter)).toBe(false);
    expect(setter).not.toHaveBeenCalled();
  });
});
