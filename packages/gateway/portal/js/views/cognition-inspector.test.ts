// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  getCognitionRun: vi.fn(),
  getCognitionTranscript: vi.fn(),
  getCognitionRuns: vi.fn(),
  getCognitionRunKinds: vi.fn(),
  getCognitionPulse: vi.fn(),
  getCognitionMechanismSpend: vi.fn(),
  getCognitionSpend: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — portal modules are plain JavaScript.
import { CognitionView, RunDetail } from "./cognition.js";
let host: HTMLElement;
beforeEach(() => {
  vi.clearAllMocks();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  api.getCognitionRun.mockResolvedValue({
    run: { id: "example-run", kind: "scheduled", status: "pending", attempts: 0,
      nextAttemptAt: "2030-01-01T10:00:00Z", enqueuedAt: "2029-12-30T10:00:00Z",
      trigger: { type: "scheduled", prompt: "Review project milestones" } },
    transcripts: [], decisions: [], knowledgeDecisions: [],
  });
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
async function open() {
  await act(async () => render(h(RunDetail, { id: "example-run" }), host));
  await act(async () => { await Promise.resolve(); });
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}
it("leads with the trigger and transcript and reveals metadata only when requested", async () => {
  await open();
  expect(host.textContent).toContain("Review project milestones");
  expect(host.textContent).toContain("No transcript yet");
  expect(host.querySelector('[aria-label="Run transcript"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Run details"]')).toBeNull();
  await click("Run details");
  expect(host.querySelector('[aria-label="Run transcript"]')).toBeNull();
  expect(host.textContent).toContain("example-run");
  expect(host.textContent).toContain("Fires at");
  await click("Decisions 0");
  expect(host.textContent).toContain("No admission or synthesis checks are recorded");
});
it("retries a failed selected run without losing its identity", async () => {
  api.getCognitionRun.mockRejectedValueOnce(new Error("Temporarily unavailable"));
  await open();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Temporarily unavailable");
  expect(host.querySelector('[aria-label="Close run"]')?.getAttribute("href")).toBe("/portal/debug/brain/runs");
  await click("Retry");
  await act(async () => { await Promise.resolve(); });
  expect(api.getCognitionRun).toHaveBeenNthCalledWith(2, "example-run");
  expect(host.textContent).toContain("Review project milestones");
});

it("keeps a catalogue exit available while a selected run is still loading", async () => {
  api.getCognitionRun.mockReturnValue(new Promise(() => {}));
  await open();
  expect(host.textContent).toContain("Loading");
  expect(host.querySelector('[aria-label="Close run"]')?.getAttribute("href")).toBe("/portal/debug/brain/runs");
});

it("shows recorded reasoning without requiring an accordion to be opened", async () => {
  api.getCognitionRun.mockResolvedValue({ run: { kind: "scheduled", status: "completed", trigger: {} }, transcripts: [{ fileName: "example-transcript", attempt: 1 }] });
  api.getCognitionTranscript.mockResolvedValue({ transcript: {
    attempt: 1, kind: "scheduled", startedAt: 1000, finishedAt: 2000, outcome: "completed",
    events: [{ type: "agent.thinking.delta", payload: { sessionId: "s", messageId: "m", delta: "Check the project milestones before deciding." } }],
    finalText: "",
  } });
  await open();
  await act(async () => { await Promise.resolve(); });
  const reasoning = host.querySelector('[aria-label="Thinking"]');
  expect(reasoning?.textContent).toContain("Check the project milestones before deciding.");
  expect(reasoning?.tagName).toBe("SECTION");
  expect(host.querySelector(".cognition-transcript-thinking details")).toBeNull();
});

it("distinguishes jobs of the same kind and keeps usage available without pushing history down", async () => {
  api.getCognitionRunKinds.mockResolvedValue({ items: [{ kind: "synthesis", label: "Synthesis" }] });
  api.getCognitionRuns.mockResolvedValue({
    items: [
      { id: "review", kind: "synthesis", status: "completed", trigger: { type: "knowledge-maintenance", batchId: "kb_12345678" } },
      { id: "check", kind: "synthesis", status: "completed", trigger: { type: "synthesis-collision", loopIds: ["a"], temporalAnnotationIds: ["b"] } },
    ],
  });
  api.getCognitionPulse.mockResolvedValue({ counts: {} });
  api.getCognitionSpend.mockResolvedValue({
    items: [{ day: "2020-02-03", runs: 2, promptTokens: 90, completionTokens: 20 }],
  });
  api.getCognitionMechanismSpend.mockResolvedValue({
    rows: [{ mechanism: "example", runs: 2, promptTokens: 90, completionTokens: 20 }],
  });
  await act(async () => render(h(CognitionView, { subTab: "runs" }), host));
  await act(async () => { await Promise.resolve(); });
  const rows = [...host.querySelectorAll(".brain-run-row")];
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "Review knowledge · Batch 12345678",
    "Check items for overlap (2)",
  ]);
  expect(rows[0]?.getAttribute("href")).toBe("/portal/debug/brain/runs/review");
  expect(rows[0]?.textContent).toContain("Synthesis");
  expect(host.querySelector(".brain-run-metrics")?.textContent).toContain("2020");
  const ledger = host.querySelector(".brain-usage-breakdown details");
  expect(ledger?.hasAttribute("open")).toBe(false);
  expect(ledger?.querySelector("tbody")?.textContent).toContain("example");
  expect(ledger?.querySelector("td:last-child")?.textContent).toBe("110");
});

it("keeps the run outcome separate from the linked batch and exposes the original record", async () => {
  const run = {
    kind: "synthesis",
    status: "completed",
    attempts: 2,
    trigger: { type: "knowledge-maintenance", batchId: "batch/source?12345678" },
    context: { handoffReason: "context_budget", peakInputTokens: 750 },
    lastError: "<script>example</script>",
  };
  api.getCognitionRun.mockResolvedValue({ run, transcripts: [] });
  await open();
  expect(host.querySelector("h2")?.textContent).toBe("Review knowledge · Batch 12345678");
  expect(host.querySelector(".brain-run-outcome")?.textContent).toContain("completed");
  expect(host.textContent).toContain("Work passed to another run");
  expect(host.querySelector('a[href*="/maintenance/"]')?.getAttribute("href")).toBe(
    "/portal/debug/brain/maintenance/batch%2Fsource%3F12345678",
  );
  await click("Run details");
  expect(JSON.parse(host.querySelector(".brain-run-wire pre")?.textContent ?? "null")).toEqual(run);
  expect(host.querySelector("script")).toBeNull();
});
