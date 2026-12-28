// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getKnowledgeStatus: vi.fn(), getKnowledgeBatches: vi.fn(), getKnowledgeBatch: vi.fn(), getDocumentSummariesBulk: vi.fn(), getKnowledgeNode: vi.fn(), getKnowledgePendingWork: vi.fn(), getKnowledgeDecisionAudit: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — portal modules are plain JavaScript.
import { KnowledgeMaintenanceTab } from "./cognition-maintenance.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { __setLocaleForTest } from "../lib/i18n.js";
let host: HTMLElement;
beforeEach(() => {
  for (const mock of Object.values(api)) mock.mockReset();
  const dom = parseHTML("<html><body><main></main></body></html>");
  Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", { value: () => ({ width: 1200 }), configurable: true });
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  api.getKnowledgeStatus.mockResolvedValue({ work: [{status:"pending",tier:"soon",reason:"review",count:4,readiness:"pending_content"}], cascades: {pending:2} });
  api.getKnowledgeBatches.mockResolvedValue({ items: [{id:"batch_example",status:"completed",tier:"routine",reasons:["review"],createdAt:"2026-01-01T00:00:00Z"}], nextCursor:null });
  api.getKnowledgeBatch.mockResolvedValue({ status:"completed",tier:"routine",reasons:["review"],frontier:[],decisions:{items:[]},runId:"run_example" });
  api.getDocumentSummariesBulk.mockResolvedValue({docs:{}});
  api.getKnowledgePendingWork.mockResolvedValue({items:[],nextCursor:null});
  api.getKnowledgeDecisionAudit.mockResolvedValue({items:[],nextCursor:null});
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
async function mount(selectedId: string | null = null) {
  await act(async () => render(h(KnowledgeMaintenanceTab, { selectedId }), host));
  for (let step = 0; step < 3; step++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
}
it("shows queue state without placing pending-input details ahead of the batch catalogue", async () => {
  await mount();
  expect(host.querySelector('[aria-label="Maintenance queue summary across all work"]')?.textContent).toContain("4 inputs waiting");
  expect(host.querySelector('[aria-label="Maintenance batch list"] a')?.getAttribute("href")).toBe("/portal/debug/brain/maintenance/batch_example");
  expect(host.querySelector('[aria-label="Selected batch"]')).toBeNull();
  expect(host.querySelector('[aria-label="Pending work"]')).toBeNull();
  await click("Inspect pending inputs");
  expect(host.querySelector('[aria-label="Pending work"]')?.textContent).toContain("Awaiting content");
  expect(host.querySelector('[aria-label="Maintenance batches"]')).toBeNull();
  await click("Batches");
  expect(host.querySelector('[aria-label="Maintenance batches"]')).not.toBeNull();
});
it("leads with every reason and links each batch and run separately", async () => {
  api.getKnowledgeBatches.mockResolvedValueOnce({
    items: [
      { id: "batch/example", runId: "run/example", status: "deferred", tier: "soon", reasons: ["review", "change", "review"] },
      { id: "older", status: "completed", tier: "routine", reasons: [] },
    ],
    nextCursor: null,
  });
  await mount();
  const [recent, older] = host.querySelectorAll(".km-batch-entry");
  expect(recent.querySelector("strong")?.textContent).toBe("Scheduled review · Evidence changes");
  expect(recent.querySelector(".km-batch-state")?.textContent).toBe("Deferred");
  expect([...recent.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
    "/portal/debug/brain/maintenance/batch%2Fexample",
    "/portal/debug/brain/runs/run%2Fexample",
  ]);
  expect(older.querySelector("strong")?.textContent).toBe("Batch older");
  expect(older.querySelector("a.km-run-link")).toBeNull();
});

it("renders batch titles from the snapshot without fetching individual inputs", async () => {
  api.getKnowledgeBatch.mockResolvedValueOnce({
    tier: "routine", status: "completed", frontier: [
      { nodeId: "page", inputFingerprint: "first", status: "changed", subjectRef: { kind: "wiki", title: "Workshop notes" } },
      { nodeId: "source:doc", inputFingerprint: "second", status: "skipped", subjectRef: null },
    ],
  });
  await mount("batch_example");
  expect(host.querySelector(".km-node-list")?.textContent).toContain("Workshop notes");
  expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
  expect(api.getKnowledgeNode).not.toHaveBeenCalled();
});

it("keeps timing and identifiers when a deep link points outside the first batch page", async () => {
  api.getKnowledgeBatch.mockResolvedValueOnce({
    createdAt: Date.UTC(2024, 7, 1), finishedAt: Date.UTC(2025, 3, 1),
    tier: "routine", status: "completed", frontier: [], runId: "run_earlier",
  });
  await mount("batch_earlier");
  expect(host.querySelector(".km-detail-date")?.textContent).toMatch(/2024.*2025/);
  expect(host.querySelector(".km-identifiers")?.textContent).toContain("batch_earlier");
  expect(host.querySelector(".km-transcript")?.textContent).toContain("run_earlier");
});

it("opens the selected batch with its outcome and transcript link even before another selection", async () => {
  await mount("batch_example");
  expect(host.querySelector('[aria-label="Selected batch"]')).not.toBeNull();
  expect(host.querySelector('[aria-current="page"]')?.getAttribute("href")).toBe("/portal/debug/brain/maintenance/batch_example");
  expect(host.querySelector('[aria-label="Close details"]')?.getAttribute("href")).toBe("/portal/debug/brain/maintenance");
  expect(host.querySelector('.km-transcript')?.getAttribute("href")).toBe("/portal/debug/brain/runs/run_example");
});
it("offers a scoped retry when the batch catalogue fails", async () => {
  api.getKnowledgeBatches.mockRejectedValueOnce(new Error("Unavailable"));
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Batches could not be loaded");
  await click("Retry");
  await act(async () => { await Promise.resolve(); });
  expect(api.getKnowledgeBatches).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.km-batch-row')).not.toBeNull();
});

it("distinguishes unavailable queue telemetry from empty queue counts", async () => {
  api.getKnowledgeStatus.mockRejectedValueOnce(new Error("Unavailable"));
  await mount();
  expect(host.querySelector('.km-queue-error')?.textContent).toContain("Live queue status is unavailable");
  expect(host.querySelector('.km-live-summary')?.textContent).toContain("— inputs waiting");
  expect(host.querySelector('.km-batch-row')).not.toBeNull();
  await click("Retry queue status");
  await act(async () => { await Promise.resolve(); });
  expect(api.getKnowledgeStatus).toHaveBeenCalledTimes(2);
  expect(host.querySelector('.km-queue-error')).toBeNull();
});

it("shows the dedicated decision audit without another disclosure to open", async () => {
  await mount();
  await click("Decision audit");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(host.querySelector('.km-flat-audit')).not.toBeNull();
  expect(host.querySelector('.km-flat-audit details')).toBeNull();
  expect(api.getKnowledgeDecisionAudit).toHaveBeenCalledOnce();
});

it("uses whole singular and plural queue summaries with locale number grouping", async () => {
  api.getKnowledgeStatus.mockResolvedValue({work:[{status:"pending",tier:"soon",reason:"review",count:1}],cascades:{pending:1}});
  await mount();
  expect(host.querySelector(".km-live-summary")?.textContent).toContain("1 input waiting");
  expect(host.querySelector(".km-live-summary")?.textContent).toContain("1 dependency update");
  try {
    await __setLocaleForTest("it");
    await act(async () => render(h(KnowledgeMaintenanceTab, {}), host));
    expect(host.querySelector(".km-live-summary")?.textContent).toContain("1 aggiornamento delle dipendenze");
    api.getKnowledgeStatus.mockResolvedValue({work:[{status:"pending",tier:"soon",reason:"review",count:10000}],cascades:{pending:2}});
    await act(async () => render(h(KnowledgeMaintenanceTab, {key:"larger-queue"}), host));
    for (let step=0;step<3;step++) await act(async () => { await new Promise(resolve=>setTimeout(resolve,0)); });
    expect(host.querySelector(".km-live-summary")?.textContent).toContain("10.000 input in attesa");
    expect(host.querySelector(".km-live-summary")?.textContent).toContain("2 aggiornamenti delle dipendenze");
  } finally { await __setLocaleForTest("en"); }
});
