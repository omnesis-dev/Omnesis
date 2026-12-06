// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { __setLocaleForTest } from "../lib/i18n.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { DebugNavigation } from "./debug-navigation.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { InspectorClose } from "./cognition-layout.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { brainActivity, OverviewRunList } from "./cognition-overview.js";

let host: HTMLElement;
beforeEach(async () => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  await __setLocaleForTest("en");
});
afterEach(async () => {
  // Inside act: Preact runs unmount cleanups after paint, so a bare render(null)
  // leaves them to run after the DOM globals below are gone.
  await act(async () => render(null, host));
  await __setLocaleForTest("en");
  vi.unstubAllGlobals();
});

it("translates the flat tabs and Brain directory after changing language", async () => {
  const props = { experimental: true, tab: "brain", cognitionTab: "knowledge" };
  await act(async () => render(h(DebugNavigation, props), host));
  expect([...host.querySelectorAll(".config-tab")].map((link) => link.textContent)).toEqual([
    "Health", "Metrics", "Jobs", "Watch runtime", "Tables", "SQL", "Graph", "Brain",
  ]);
  await __setLocaleForTest("it");
  await act(async () => render(h(DebugNavigation, props), host));
  expect([...host.querySelectorAll(".config-tab")].map((link) => link.textContent?.split(/\s+/))).toEqual([
    ["Salute"], ["Metriche"], ["Processi"], ["Runtime", "Watch"], ["Tabelle"], ["SQL"], ["Grafo"], ["Brain"],
  ]);
  expect(host.querySelector('.config-tab.active')?.getAttribute("href")).toBe("/portal/debug/brain/overview");
  expect(host.querySelector('a[href="/portal/debug/brain/knowledge"]')?.textContent).toBe("Raccolta");
});
it("translates the inspector close action while preserving its route", async () => {
  await act(async () => render(h(InspectorClose, { href: "/portal/debug/brain/runs" }), host));
  expect(host.querySelector("a")?.textContent?.trim()).toBe("Close");
  await __setLocaleForTest("it");
  await act(async () => render(h(InspectorClose, { href: "/portal/debug/brain/runs" }), host));
  expect(host.querySelector("a")?.textContent?.trim()).toBe("Chiudi");
  expect(host.querySelector("a")?.getAttribute("aria-label")).toBe("Chiudi dettagli");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/portal/debug/brain/runs");
});
it("translates live status and selects whole singular and plural descriptions", async () => {
  const pulse = { ready: true, error: null, running: [{}], queuedCount: 0 };
  expect(brainActivity(pulse, { active: true }).description).toBe("1 run is active.");
  await __setLocaleForTest("it");
  expect(brainActivity(pulse, { active: true })).toMatchObject({ label: "Elaborazione in corso", description: "1 esecuzione è attiva." });
  expect(brainActivity({ ...pulse, running: [{}, {}] }, { active: true }).description).toBe("2 esecuzioni sono attive.");
});

it("renders a populated overview status in Italian without exposing catalog keys", async () => {
  await __setLocaleForTest("it");
  await act(async () => render(h(OverviewRunList, { runs: [{ id: "example-run", kind: "scheduled", status: "completed" }], empty: "" }), host));
  expect(host.querySelector(".brain-activity-main > span")?.textContent).toBe("completata");
  expect(host.textContent).not.toContain("brain.library.");
});

it("uses singular grammar for one queued run", () => {
  expect(brainActivity({ ready: true, error: null, running: [], queuedCount: 1 }, { active: true }).description)
    .toMatch(/^1 run is waiting\./);
});
