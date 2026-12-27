// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("../api.js", () => ({ getCognitionCalibration: api.report }));
// @ts-expect-error — portal modules are plain JavaScript.
import { CalibrationTab } from "./cognition-calibration.js";
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  api.report.mockResolvedValue({ families: [
    { family: "doc-annotation", labeled: 12, total: 18, ece: 0.14, classCounts: { verified: 12 }, bins: [{ lo: 0.7, hi: 0.8, n: 12, meanConfidence: 0.75, empiricalCorrectness: 0.9, gap: 0.15 }] },
    { family: "person-annotation", labeled: 0, total: 6, ece: null, classCounts: {}, bins: [] },
  ] });
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
it("shows all families as compact choices while inspecting only the selected measurements", async () => {
  await act(async () => render(h(CalibrationTab, {}), host));
  await act(async () => {});
  const choices = [...host.querySelectorAll<HTMLButtonElement>(".brain-family-list button")];
  expect(choices).toHaveLength(2);
  expect([...host.querySelectorAll("meter")].map((bar) => bar.getAttribute("value"))).toEqual(["0.75", "0.9"]);
  expect(choices[0].getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelectorAll(".brain-confidence-inspector table")).toHaveLength(1);
  expect(host.querySelector(".brain-confidence-inspector")?.textContent).toContain("+0.15");
  await act(async () => { choices[1].dispatchEvent(new window.Event("click", { bubbles: true })); });
  expect(host.querySelector(".brain-confidence-inspector h2")?.textContent).toBe("People notes");
  expect(host.querySelector(".brain-confidence-inspector")?.textContent).toContain("No labeled data yet");
  expect(host.querySelector(".brain-confidence-inspector table")).toBeNull();
  expect(host.querySelector(".brain-diagnostic-help")?.tagName).toBe("SECTION");
  expect(host.querySelector("details")).toBeNull();
  expect(host.querySelector(".brain-diagnostic-help")?.textContent).toContain("Small samples provide limited evidence");
});
it("explains missing measurements and offers a retry for a failed report", async () => {
  api.report.mockRejectedValueOnce(new Error("Temporarily unavailable"));
  await act(async () => render(h(CalibrationTab, {}), host));
  await act(async () => {});
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Temporarily unavailable");
  api.report.mockResolvedValueOnce({ families: [] });
  await act(async () => { host.querySelector("button")?.dispatchEvent(new window.Event("click", { bubbles: true })); });
  await act(async () => {});
  expect(host.textContent).toContain("No confidence or feedback data yet");
  expect(host.querySelector(".brain-family-list")).toBeNull();
});
