// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getKnowledgeStatus: vi.fn(), getKnowledgeCoverage: vi.fn(), getKnowledgeBatches: vi.fn(), getKnowledgeBatch: vi.fn(), getDocumentSummariesBulk: vi.fn(), getKnowledgeNode: vi.fn(), getKnowledgePendingWork: vi.fn(), getKnowledgeDecisionAudit: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
// @ts-expect-error — portal modules are plain JavaScript.
import { KnowledgeMaintenanceTab } from "./cognition-maintenance.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { __setLocaleForTest } from "../lib/i18n.js";
// @ts-expect-error — portal modules are plain JavaScript.
import { setSourceMeta } from "../lib/format.js";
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
  api.getKnowledgeCoverage.mockResolvedValue({ retrieval: { awaitingPublication: 0, reconsiderationDue: 0 }, parked: [], coverage: [], organization: [], nodes: [], conversion: [] });
  api.getKnowledgePendingWork.mockResolvedValue({items:[],nextCursor:null});
  api.getKnowledgeDecisionAudit.mockResolvedValue({items:[],nextCursor:null});
});
afterEach(() => { render(null, host); setSourceMeta({}); vi.unstubAllGlobals(); });
async function mount(selectedId: string | null = null) {
  await act(async () => render(h(KnowledgeMaintenanceTab, { selectedId }), host));
  await settle();
}
async function settle() {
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

it("uses the family logo for a label-only account and a readable fallback without a logo", async () => {
  setSourceMeta({
    books: { icon: "/icons/books.png", label: "Books" },
    "books:studio": { label: "Private studio" },
    prints: { label: "Prints" },
  });
  api.getKnowledgeBatch.mockResolvedValueOnce({
    status: "completed", tier: "routine",
    frontier: [
      { nodeId: "source:ledger", inputFingerprint: "fp1", status: "changed",
        subjectRef: { kind: "source", title: "Binding supplies", sourceId: "books:studio" } },
      { nodeId: "source:folder", inputFingerprint: "fp2", status: "unchanged",
        subjectRef: { kind: "source", title: "Workshop patterns", sourceId: "prints:private" } },
      { nodeId: "source:blank", inputFingerprint: "fp3", status: "unchanged",
        subjectRef: { kind: "source", title: "  " } },
    ],
  });
  await mount("batch_example");
  const links = host.querySelectorAll(".km-node-list li > a");
  expect(links[0]?.querySelector("img")?.getAttribute("src")).toBe("/icons/books.png");
  expect(links[1]?.textContent).toContain("Prints · Workshop patterns");
  expect(links[2]?.textContent?.trim()).toBe("Source document");
  expect(links[2]?.getAttribute("href")).toBe("/portal/doc/blank");
  expect(host.querySelector(".km-node-list")?.innerHTML).not.toMatch(/📄|[Pp]rivate/);
  expect(api.getDocumentSummariesBulk).not.toHaveBeenCalled();
});

it("distinguishes a recent change at planning from a recorded start, including on refresh", async () => {
  const row = {
    id: "batch_example", tier: "routine", status: "pending", reasons: ["change"],
    createdAt: Date.UTC(2032, 0, 10), recentSourceUntil: Date.UTC(2032, 0, 11), lastAttemptAt: null,
  };
  const continued = {
    ...row, status: "running", lastAttemptAt: Date.UTC(2032, 0, 12), recentSourceUntil: null,
  };
  api.getKnowledgeBatches.mockResolvedValueOnce({ items: [row], nextCursor: null })
    .mockResolvedValueOnce({ items: [continued], nextCursor: null });
  api.getKnowledgeBatch.mockResolvedValueOnce(row).mockResolvedValueOnce(continued);
  await mount(row.id);
  expect(host.querySelector(".km-batch-name")?.textContent).toContain("Recent change");
  expect(host.querySelector(".km-recent")?.textContent).toMatch(/one in four.*2032/);
  expect(host.querySelector(".km-detail-date")?.textContent).not.toContain("Last start");
  await click("Refresh");
  await settle();
  expect(host.querySelector(".km-recent")).toBeNull();
  expect(host.querySelector(".km-batch-name")?.textContent).not.toContain("Recent change");
  expect(host.querySelector(".km-detail-date")?.textContent).toMatch(/Last start.*2032/);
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

it("keeps coverage off the live path and reports revision, group and record counts separately", async () => {
  api.getKnowledgeCoverage.mockResolvedValueOnce({
    retrieval: { awaitingPublication: 12345, reconsiderationDue: 7 },
    parked: [],
    coverage: [
      { phase: "interpretation", status: "gated", policyVersion: "policy-v1", count: 8 },
      { phase: "organization", status: "considered", policyVersion: "policy-v2", count: 5 },
    ],
    organization: [
      { kind: "subject", status: "completed", outcome: "organized", count: 2, lastCreatedAt: Date.UTC(2026, 1, 5) },
      { kind: "chronological", status: "completed", outcome: "no_page", count: 1, lastCreatedAt: Date.UTC(2025, 2, 4) },
    ],
    nodes: [{ kind: "wiki", validity: "stale", count: 10 }],
    conversion: [{ kind: "loop", converted: 3, deferred: { revision_conflict: 4 } }],
  });
  await mount();
  expect(api.getKnowledgeCoverage).not.toHaveBeenCalled();
  await click("Coverage & retries");
  await settle();
  expect(host.querySelector(".km-filter")).toBeNull();
  expect([...host.querySelectorAll(".km-coverage dd")].map((cell) => cell.textContent)).toEqual(["12,345", "7"]);
  const [review, groups, records, conversion] = host.querySelectorAll(".km-coverage table");
  expect(review.textContent).toMatch(/Interpretation.*policy-v1.*Gated.*8.*Organization.*policy-v2.*Considered.*5/s);
  expect(groups.textContent).toMatch(/By loop.*2026.*Linked to a page.*2.*By date.*2025.*No page selected.*1/s);
  expect(records.textContent).toMatch(/Wiki page.*Needs review.*10/s);
  expect(conversion.textContent).toMatch(/Converted.*3.*Deferred.*Record changed during conversion.*4/s);
  expect(api.getKnowledgePendingWork).not.toHaveBeenCalled();
  await click("Refresh");
  await settle();
  expect(api.getKnowledgeCoverage).toHaveBeenCalledTimes(2);
  expect(host.querySelector(".km-coverage")?.textContent).toContain("No groups recorded yet.");
  expect(host.querySelector(".km-coverage")?.textContent).not.toContain("policy-v1");
});

it("groups paused inputs by their exact paging scope without implying a new retry date", async () => {
  const common = { reason: "change", tier: "soon" };
  api.getKnowledgeCoverage.mockResolvedValueOnce({
    parked: [
      { ...common, subjectKind: "source", count: 4, maxFailures: 3, oldestParkedAt: Date.UTC(2026, 2, 3) },
      { ...common, subjectKind: "node", count: 1, maxFailures: 5, oldestParkedAt: Date.UTC(2025, 5, 2) },
    ],
  });
  api.getKnowledgePendingWork.mockResolvedValueOnce({
    items: [{ id: "item-a", subjectRef: { kind: "wiki", id: "wiki_clay", title: "Clay workshop" }, dueAt: 1, decisions: { items: [] } }],
    nextCursor: "next",
  }).mockResolvedValueOnce({
    items: [{ id: "item-b", subjectRef: null, decisions: { items: [] } }], nextCursor: null,
  });
  await mount();
  await click("Coverage & retries");
  await settle();
  expect(host.querySelectorAll(".km-parked")).toHaveLength(1);
  expect(host.querySelector(".km-coverage .km-count")?.textContent).toBe("5");
  const button = host.querySelector<HTMLButtonElement>(".km-parked button")!;
  expect(button.textContent).toMatch(/Documents 4 · Records 1.*Most failures per input 5.*2025/s);
  expect(api.getKnowledgePendingWork).not.toHaveBeenCalled();
  await act(async () => button.click());
  await settle();
  const scope = { ...common, readiness: "parked", limit: 20 };
  expect(api.getKnowledgePendingWork).toHaveBeenCalledWith(scope);
  expect(host.querySelector(".km-parked a")?.getAttribute("href")).toBe("/portal/debug/brain/knowledge/wiki_clay");
  expect(host.querySelector(".km-parked")?.textContent).not.toContain("Eligible");
  await click("Show more");
  await settle();
  expect(api.getKnowledgePendingWork).toHaveBeenCalledWith({ ...scope, cursor: "next" });
  expect(host.querySelectorAll(".km-parked .km-flat-work-item")).toHaveLength(2);
  expect(host.querySelectorAll(".km-parked a")).toHaveLength(1);
  await act(async () => button.click());
  expect(host.querySelector(".km-parked a")).toBeNull();
});

it("cancels closed coverage requests and retries failures without reloading batches", async () => {
  api.getKnowledgeCoverage.mockImplementationOnce((signal: AbortSignal) => new Promise((resolve) => {
    // A stale read may settle after navigation, even when its signal is aborted.
    signal.addEventListener("abort", () => resolve({ parked: [] }));
  })).mockRejectedValueOnce(new Error("Private error detail"));
  await mount();
  await click("Coverage & retries");
  await settle();
  const signal = api.getKnowledgeCoverage.mock.calls[0][0] as AbortSignal;
  expect(signal.aborted).toBe(false);
  await click("Batches");
  await settle();
  expect(signal.aborted).toBe(true);
  await click("Coverage & retries");
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load coverage and retries.");
  expect(host.textContent).not.toContain("Private error detail");
  await click("Retry");
  await settle();
  expect(api.getKnowledgeCoverage).toHaveBeenCalledTimes(3);
  expect(api.getKnowledgeBatches).toHaveBeenCalledOnce();
  expect(host.querySelector(".km-coverage .km-count")?.textContent).toBe("0");
});

it("distinguishes preparation, response inclusion and settlement without assuming an input was read", async () => {
  api.getKnowledgeBatch.mockResolvedValueOnce({
    tier: "soon", status: "running", frontier: [
      { nodeId: "source:note", inputFingerprint: "first", status: "offered", attempts: 0, depth: 0 },
      { nodeId: "wiki_clay", inputFingerprint: "second", status: "offered", attempts: 1, depth: 1 },
      { nodeId: "wiki_art", inputFingerprint: "third", status: "changed", attempts: 1, depth: 2, resultRevision: 10 },
    ],
  });
  await mount("batch_example");
  const [prepared, included, changed] = host.querySelectorAll(".km-node-list li");
  expect(prepared.textContent).toMatch(/Prepared only.*Initial input/s);
  expect(included.textContent).toMatch(/Included in tool response.*Follow-up at depth 1/s);
  expect(changed.textContent).toContain("Resulting revision 10");
  expect(changed.textContent).not.toContain("Included in tool response");
  expect(host.querySelector(".km-outcomes")?.textContent).toMatch(/1 Prepared only.*1 Included in tool response/s);
});

it("describes a preparation cooldown without implying a charged failure", async () => {
  api.getKnowledgeStatus.mockResolvedValueOnce({ work: [{ status: "pending", tier: "routine", reason: "review", count: 1, readiness: "offer_backoff" }] });
  await mount();
  await click("Inspect pending inputs");
  await settle();
  expect(host.querySelector(".km-readiness")?.textContent).toContain("failure count unchanged");
  expect(api.getKnowledgePendingWork).toHaveBeenCalledWith({ reason: "review", tier: "routine", readiness: "offer_backoff", limit: 20 });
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
