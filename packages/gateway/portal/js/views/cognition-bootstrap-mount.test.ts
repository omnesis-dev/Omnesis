// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getCognitionBootstrap: vi.fn(),
  getCognitionBootstrapInventory: vi.fn(),
  getCognitionBudget: vi.fn(),
  getCognitionBootstrapTimeline: vi.fn(),
  getStatus: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — portal is plain JS without sibling declarations.
import { BootstrapTab } from "./cognition-bootstrap.js";

let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  // Keep effect scheduling real, but never allow a polling tick.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  api.getStatus.mockResolvedValue({ brain: { active: true } });
  api.getCognitionBudget.mockResolvedValue(null);
  api.getCognitionBootstrapInventory.mockResolvedValue({ inventory: [] });
  api.getCognitionBootstrapTimeline.mockResolvedValue({ months: [] });
  api.getCognitionBootstrap.mockResolvedValue({
    mode: "knowledge", state: "running", reason: "Discovery is running.",
    settings: { enabled: true },
    admission: { today: 0, total: 0, pending: 0, batched: 0, completed: 0 },
    revisionCoverage: [], conversion: [],
  });
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("loads status and budget on each mount without waiting for the polling interval", async () => {
  for (let mount = 1; mount <= 2; mount++) {
    await act(async () => render(h(BootstrapTab, {}), host));
    await act(async () => { await Promise.resolve(); });
    expect(api.getCognitionBootstrap).toHaveBeenCalledTimes(mount);
    expect(api.getCognitionBudget).toHaveBeenCalledTimes(mount);
    expect(host.textContent).not.toContain("Loading discovery status");
    expect(host.textContent).toContain("Discovery is running.");
    await act(async () => render(null, host));
  }
});

it("shows an initial request failure without waiting for a polling retry", async () => {
  api.getCognitionBootstrap.mockRejectedValue(new Error("Discovery temporarily unavailable"));
  await act(async () => render(h(BootstrapTab, {}), host));
  // Rejection flows through the catch after the resolved gate request.
  await act(async () => { await Promise.resolve(); });
  expect(api.getCognitionBootstrap).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Discovery temporarily unavailable");
  expect(host.textContent).not.toContain("Loading discovery status");
});


it("exposes source import diagnostics and coverage without collapsible sections", async () => {
  await act(async () => render(h(BootstrapTab, {}), host));
  await act(async () => { await Promise.resolve(); });
  const section = host.querySelector('[aria-label="Source import diagnostics"]');
  expect(section?.tagName).toBe("SECTION");
  expect(section?.querySelector("h2")?.textContent).toContain("Source import diagnostics");
  expect(host.querySelector("details")).toBeNull();
  expect(host.textContent).toContain("Coverage milestones");
});


it("puts historical admission controls before coverage and keeps source diagnostics available", async () => {
  await act(async () => render(h(BootstrapTab, {}), host));
  await act(async () => { await Promise.resolve(); });
  const page = host.querySelector(".brain-discovery");
  const children = [...(page?.children ?? [])];
  const controls = host.querySelector(".brain-discovery-top");
  const timeline = host.querySelector(".cognition-timeline");
  expect(children.indexOf(controls!)).toBeLessThan(children.indexOf(timeline!));
  expect(controls?.textContent).toContain("Pause backfill");
  expect(host.querySelector(".brain-admission-counts")?.textContent).toContain("Settled work items");
  expect(host.querySelectorAll(".brain-discovery-diagnostics > section")).toHaveLength(2);
});

it("shows the controls and starts the timeline while inventory is still loading", async () => {
  const scan = Promise.withResolvers<{inventory: unknown[]}>();
  api.getCognitionBootstrapInventory.mockReturnValueOnce(scan.promise);
  await act(async () => render(h(BootstrapTab, {}), host));
  await act(async () => { await Promise.resolve(); });
  expect(host.textContent).toContain("Pause backfill");
  expect(api.getCognitionBootstrapTimeline).toHaveBeenCalledExactlyOnceWith();
  expect(api.getCognitionBootstrapInventory).toHaveBeenCalledOnce();
  const section = host.querySelector('[aria-label="Source import diagnostics"]');
  expect(section?.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => { scan.resolve({ inventory: [] }); });
  expect(section?.querySelector('[role="status"]')).toBeNull();
});

it("keeps admission controls available when an inventory request fails", async () => {
  api.getCognitionBootstrapInventory.mockRejectedValueOnce(new Error("Inventory unavailable"));
  await act(async () => render(h(BootstrapTab, {}), host));
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
  expect(host.textContent).toContain("Pause backfill");
  expect(host.textContent).toContain("Inventory unavailable");
});

it("replaces in-flight discovery reads when a status poll reports a scope change", async () => {
  const oldInventory = Promise.withResolvers<{ inventory: unknown[] }>();
  api.getCognitionBootstrapInventory.mockReturnValueOnce(oldInventory.promise);
  await act(async () => render(h(BootstrapTab, {}), host));
  await act(async () => { await Promise.resolve(); });
  expect(api.getCognitionBootstrapInventory).toHaveBeenCalledOnce();
  const original = await api.getCognitionBootstrap.mock.results[0]!.value;
  api.getCognitionBootstrap.mockResolvedValue({ ...original, excludedSources: ["fixture"] });
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  await act(async () => { await Promise.resolve(); });
  expect(api.getCognitionBootstrapTimeline).toHaveBeenCalledTimes(2);
  expect(api.getCognitionBootstrapInventory).toHaveBeenCalledTimes(2);
  await act(async () => { oldInventory.resolve({ inventory: [{ sourceId: "stale-import" }] }); });
  expect(host.textContent).not.toContain("stale-import");
  expect(host.textContent).toContain("fixture");
});
