// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, render } from "preact";
import { parseHTML } from "linkedom";
// @ts-expect-error — portal modules are plain JavaScript.
import { BrainIndex, brainActivity, OverviewRunList } from "./cognition-overview.js";

const pulse = { ready: true, error: null, running: [], queuedCount: 0 };
const active = { active: true };
describe("Brain overview live state", () => {
  it("does not claim idle while loading, missing gate, or disconnected", () => {
    expect(brainActivity({ ...pulse, ready: false }, active).label).toBe("Checking status");
    expect(brainActivity(pulse, null).label).toBe("Checking status");
    expect(brainActivity({ ...pulse, error: "Offline" }, active).label).toBe("Connection interrupted");
  });
  it("prioritizes the explicit inactive gate over historical activity", () => {
    expect(brainActivity({ ...pulse, running: [{ id: "old-run" }] }, { active: false, reason: "No model assigned" })).toMatchObject({ label: "Inactive", description: "No model assigned" });
  });
  it("distinguishes processing, queued work, and idle", () => {
    expect(brainActivity({ ...pulse, running: [{}] }, active).label).toBe("Processing");
    expect(brainActivity({ ...pulse, queuedCount: 3 }, active).label).toBe("Work queued");
    expect(brainActivity(pulse, active).label).toBe("Idle");
    expect(brainActivity({ ...pulse, bufferedWakeCount: 2 }, active).label).toBe("Evidence waiting");
  });
});
describe("Brain snapshot run links", () => {
  let host: HTMLElement;
  beforeEach(() => {
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    host = dom.document.querySelector("main") as unknown as HTMLElement;
  });
  afterEach(() => {
    render(null, host);
    vi.unstubAllGlobals();
  });
  it("links a snapshot run to its inspector and renders model text as plain text", () => {
    const prompt = '<script>alert(1)</script><img src=x onerror="alert(1)">';
    render(h(OverviewRunList, { runs: [{ id: "run/example", kind: "knowledge_maintenance", status: "completed", trigger: { prompt } }], empty: "Empty" }), host);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/portal/debug/brain/runs/run%2Fexample");
    expect(host.textContent).toContain("knowledge maintenance");
    expect(host.querySelector(".brain-activity-meta")?.textContent).toBe(prompt);
    expect(host.querySelector("script, img, [onerror]")).toBeNull();
  });
  it("links the model explanations to actual filters and inspectors", () => {
    render(h(BrainIndex, {}), host);
    const index = host.querySelector(".brain-index")!;
    expect(index.querySelector('a[href$="/context"]')?.textContent).toContain("Chat context");
    expect(index.querySelector('a[href$="/questions"]')?.textContent).toContain("Question index");
    expect(index.querySelector('a[href$="/review"]')?.textContent).toContain("Background review");
    expect(index.querySelector('a[href$="knowledge?kind=wiki"]')?.textContent).toContain("Wiki pages");
    expect(index.querySelector('a[href$="knowledge?kind=loop"]')?.textContent).toContain("Loops");
    expect(index.querySelector('a[href$="/maintenance"]')?.textContent).toContain("several runs");
    expect(index.querySelector('a[href$="/runs"]')?.textContent).toContain("Synthesis");
    expect(index.querySelector('a[href$="/observations"]')?.textContent).toContain("morning brief");
  });
  it("uses the scheduled DTO fire time for status and date", () => {
    const fireAt = new Date(Date.now() + 3600000).toISOString();
    render(h(OverviewRunList, { scheduled: true, runs: [{ id: "later", kind: "synthesis", status: "pending", fireAt, trigger: { type: "knowledge-maintenance", batchId: "example-12345678" } }] }), host);
    expect(host.querySelector("time")?.textContent).not.toBe("—");
    expect(host.textContent).toContain("scheduled");
    expect(host.textContent).toContain("Batch 12345678");
  });
  it("explains empty snapshots", () => {
    render(h(OverviewRunList, { runs: [], empty: "No upcoming runs." }), host);
    expect(host.textContent).toContain("No upcoming runs.");
    expect(host.querySelector("a")).toBeNull();
  });
});
