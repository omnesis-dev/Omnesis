// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises plain-JS portal views from vitest.
//
// Every surface that shows a decision-model judgement renders it through the
// shared `DecisionCard`: each caller is mounted in a DOM with its data stubbed
// and must produce `.decision-card` elements carrying the scale icon, never a
// renderer of its own. A source scan backs this up for surfaces added later.
//
// All fixture data is invented; none comes from any real corpus.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getKnowledgeDecisionAudit: vi.fn(),
  getKnowledgePendingWork: vi.fn(),
  getCognitionObservation: vi.fn(),
  getKnowledgeBatch: vi.fn(),
  getDocumentSummariesBulk: vi.fn(),
  getKnowledgeNode: vi.fn(),
  listMergeCandidates: vi.fn(),
  listMergeRuleGroups: vi.fn(),
  getMergeJudgeDecision: vi.fn(),
}));
vi.mock("../api.js", async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import { DecisionSection } from "../views/cognition.js";
import { KnowledgeDecisionAudit } from "../views/knowledge-decision-audit.js";
import { DecisionContextDetails } from "../views/knowledge-decision-context.js";
import { PendingWorkDetails } from "../views/knowledge-pending-details.js";
import { ObservationDetail } from "../views/cognition-observations.js";
import { BatchDetail } from "../views/cognition-maintenance.js";
import { MergeCandidatesView } from "../views/merge-candidates.js";
import { MergeRulesView } from "../views/merge-rules.js";

const ledger = (over = {}) => ({
  id: "dec_ledger", purpose: "task-check", lane: "same_task", verdict: "pass", score: 3, threshold: 2,
  modelId: "jev-test", rubricVersion: "task-check-v1", documentId: null, subjectDocumentId: null,
  inheritedFromParent: false, subjectDoc: null, reusedFrom: null, recordId: "loop_fixture", enforced: true,
  error: null, latencyMs: 20, inputTokens: 90, createdAt: "2026-10-01T09:00:00.000Z", runId: "run_fixture",
  inputInspection: true, ...over,
});
const knowledge = (over = {}) => ({
  id: "dec_knowledge", kind: "knowledge", purpose: "review", scoreScale: "normalized-0-1", score: 0.5,
  threshold: null, recommendation: null, association: "recorded", modelId: "jev-test",
  rubricVersion: "knowledge-review-timing-v4", createdAt: 1_790_000_000_000, latencyMs: 12, inputTokens: 40,
  nodeId: "wiki_fixture", batchId: "batch_fixture", inputInspection: true, ...over,
});

let host, originalDocument, originalWindow;
const flush = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};
const mount = async (vnode) => {
  await act(async () => { render(vnode, host); });
  await flush();
};
/** Open every closed disclosure, the way an operator expands a section. */
const openAll = async () => {
  for (const details of [...host.querySelectorAll("details:not([open])")]) {
    if (details.classList.contains("decision-card")) continue;
    details.setAttribute("open", "");
    details.open = true;
    await act(async () => { details.dispatchEvent(new window.Event("toggle")); });
  }
  await flush();
};
const cards = () => [...host.querySelectorAll(".decision-card")];
const expectShared = (ids) => {
  expect(cards().map((card) => card.getAttribute("data-decision-id"))).toEqual(ids);
  for (const card of cards())
    expect(card.querySelector(".decision-card-head svg.decision-icon")?.getAttribute("aria-label")).toBe("Decision model");
};

beforeEach(() => {
  originalDocument = globalThis.document;
  originalWindow = globalThis.window;
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  host = parsed.document.querySelector("#root");
  for (const fn of Object.values(api)) fn.mockReset();
});
afterEach(async () => {
  await act(() => render(null, host));
  if (originalDocument === undefined) delete globalThis.document; else globalThis.document = originalDocument;
  if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow;
});

describe("every decision surface renders the shared card", () => {
  it("a run's decision-model section", async () => {
    await mount(h(DecisionSection, { decisions: [ledger(), ledger({ id: "dec_two", lane: "adds_new" })] }));
    expectShared(["dec_ledger", "dec_two"]);
  });

  it("the decision audit list", async () => {
    api.getKnowledgeDecisionAudit.mockResolvedValue({ items: [{ ...ledger(), kind: "legacy" }, knowledge()], hasMore: false, nextCursor: null });
    await mount(h(KnowledgeDecisionAudit, {}));
    await openAll();
    expectShared(["dec_ledger", "dec_knowledge"]);
    expect(host.querySelector(".decision-card--compact")).not.toBeNull();
    const options = [...host.querySelectorAll("option")].map((option) => option.getAttribute("value"));
    expect(options).toEqual(expect.arrayContaining(["task-check", "observation-salience", "mention-worth", "find-route"]));
  });

  it("a knowledge page's or batch input's decision details", async () => {
    await mount(h(DecisionContextDetails, { contextKey: "wiki_fixture", decisions: [knowledge()] }));
    await openAll();
    expectShared(["dec_knowledge"]);
  });

  it("pending work's decision details", async () => {
    api.getKnowledgePendingWork.mockResolvedValue({
      items: [{ id: "work_fixture", dueAt: 1_790_000_000_000, subjectRef: { kind: "wiki", id: "wiki_fixture", title: "Garden plan" }, decisions: { items: [knowledge({ purpose: "impact" })], truncated: false } }],
      hasMore: false, nextCursor: null,
    });
    await mount(h(PendingWorkDetails, { group: { reason: "change", tier: "routine" } }));
    await openAll();
    expectShared(["dec_knowledge"]);
  });

  it("an observation's salience judgements", async () => {
    api.getCognitionObservation.mockResolvedValue({
      observation: { id: "obs_fixture", summary: "The bike service is due", why: "", state: "open", citations: [], claims: [], scores: null, notedScores: null, createdAt: "2026-10-01T09:00:00.000Z" },
      relatedLoops: [],
      decisions: [ledger({ id: "dec_salience", purpose: "observation-salience", lane: "recheck", recordId: "obs_fixture" })],
      provenance: null,
    });
    await mount(h(ObservationDetail, { id: "obs_fixture" }));
    const decisionsTab = [...host.querySelectorAll("button")].find((button) => button.textContent.trim().startsWith("Decisions"));
    expect(decisionsTab).toBeDefined();
    await act(async () => decisionsTab.click());
    await flush();
    expectShared(["dec_salience"]);
  });

  it("a maintenance batch's other checks", async () => {
    api.getKnowledgeBatch.mockResolvedValue({ status: "completed", tier: "routine", reasons: [], frontier: [], decisions: { items: [knowledge({ purpose: "urgency" })], truncated: false } });
    api.getDocumentSummariesBulk.mockResolvedValue({ docs: {} });
    await mount(h(BatchDetail, { id: "batch_fixture" }));
    expectShared(["dec_knowledge"]);
  });
});

describe("the merge judge's verdicts on the people merge views", () => {
  const judgement = (over = {}) => ledger({
    id: "dec_judge", purpose: "merge-judge", lane: "unsure", verdict: "pass", score: 2, threshold: 3,
    rubricVersion: "merge-judge-v1", recordId: "mc_fixture", runId: null, kind: "legacy", scoreScale: "ordinal",
    ...over,
  });
  const person = (id: string, name: string, email: string) => ({
    id, canonicalName: name, aliases: [{ aliasType: "email", alias: email }], sourceIds: [],
  });

  /** The check's card, with its scores and model, is only inside a closed "Technical details". */
  const expectFolded = () => {
    for (const card of cards()) {
      const fold = card.closest(".merge-technical");
      expect(fold.hasAttribute("open")).toBe(false);
      expect(fold.querySelector("summary").textContent).toBe("Technical details");
    }
    const visible = host.cloneNode(true);
    for (const card of visible.querySelectorAll(".decision-card")) card.remove();
    expect(visible.textContent).not.toMatch(/judge|shadow|verdict|candidate|entit|cluster|score|threshold|jev-test/i);
  };

  it("a pending candidate the judge left, with its request and answer from the people route", async () => {
    api.listMergeCandidates.mockResolvedValue({
      items: [{
        id: "mc_fixture", clusterId: "mc_fixture", status: "pending",
        resolvedSideA: [person("p_a", "Dana Whitfield", "dana@example.com")],
        resolvedSideB: [person("p_b", "Dana Whitfield", "dwhitfield@example.org")],
        adjudicationVerdict: "unsure", adjudicationReason: "decision-scripted-v1 judged that the evidence cannot tell",
        adjudicatedAt: "2026-10-01T08:59:59.000Z", needsOperator: true,
        judgement: judgement({ createdAt: Date.parse("2026-10-01T09:00:00.000Z") }),
      }],
      counts: { pending: 1, accepted: 0, denied: 0 },
      pageInfo: { hasMore: false, nextCursor: null, limit: 20 },
    });
    api.getMergeJudgeDecision.mockResolvedValue({
      input: { availability: "unavailable", request: null, response: null, error: null },
      retained: { request: { state: "Merge candidate mc_fixture", questions: {} }, response: { model: "decision-scripted-v1", answers: {} }, requestFidelity: "stored" },
    });
    await mount(h(MergeCandidatesView, {}));
    expectShared(["dec_judge"]);
    const opinion = host.querySelector(".mc-opinion");
    expect(opinion.querySelector(".mc-opinion-sentence").textContent).toBe("Omnesis isn’t sure and leaves this to you.");
    // The judge's own stamp is shown by its card, not repeated as a bare line.
    expect(opinion.querySelector(".mc-opinion-reason")).toBeNull();
    expectFolded();
    const card = cards()[0]!;
    expect(card.textContent).toContain("Merge judge");
    expect(card.textContent).toContain("Left for you to decide.");
    expect(card.textContent).toContain("Merge candidate mc_fixture");
    const payload = card.querySelector(".cognition-decision-details:last-of-type") as HTMLDetailsElement;
    payload.setAttribute("open", "");
    payload.open = true;
    await act(async () => { payload.dispatchEvent(new window.Event("toggle")); });
    await flush();
    expect(api.getMergeJudgeDecision).toHaveBeenCalledWith("dec_judge");
    expect(card.textContent).toContain("Merge candidate mc_fixture");
  });

  it("keeps a later Brain adjudication's line beside the judge's card", async () => {
    api.listMergeCandidates.mockResolvedValue({
      items: [{
        id: "mc_fixture", clusterId: "mc_fixture", status: "pending",
        resolvedSideA: [person("p_a", "Dana Whitfield", "dana@example.com")],
        resolvedSideB: [person("p_b", "Dana Whitfield", "dwhitfield@example.org")],
        adjudicationVerdict: "unsure", adjudicationReason: "The background agent could not tell.",
        adjudicatedAt: "2026-10-02T09:00:00.000Z", needsOperator: false,
        judgement: judgement({ createdAt: Date.parse("2026-10-01T09:00:00.000Z") }),
      }],
      counts: { pending: 1, accepted: 0, denied: 0 },
      pageInfo: { hasMore: false, nextCursor: null, limit: 20 },
    });
    await mount(h(MergeCandidatesView, {}));
    expectShared(["dec_judge"]);
    expect(host.querySelector(".mc-opinion-reason")?.textContent).toBe("The background agent could not tell.");
  });

  it("a rule the judge created", async () => {
    api.listMergeRuleGroups.mockResolvedValue({
      items: [{
        key: "p_a", person: person("p_a", "Dana Whitfield", "dana@example.com"), name: "Dana Whitfield",
        canonicalEmail: "dana@example.com", sourceIds: [], kinds: ["system"], ruleIds: ["rule_judge", "rule_other"], groupIds: [],
        latest: "2026-10-01T09:00:00.000Z",
        sources: [
          { ruleId: "rule_judge", groupId: null, alias: "dwhitfield@example.org", aliasType: "email", name: "Dana Whitfield", personId: "p_b", sourceIds: [], when: null, reason: "decision-scripted-v1 judged these to be the same person", judgement: judgement({ id: "dec_merge", lane: "merge", score: 3.8 }) },
          { ruleId: "rule_other", groupId: null, alias: "dana.w@example.net", aliasType: "email", name: "Dana Whitfield", personId: "p_c", sourceIds: [], when: null, reason: "exact-name auto-detect", judgement: null },
        ],
      }],
      pageInfo: { hasMore: false, nextCursor: null, limit: 25 },
    });
    await mount(h(MergeRulesView, {}));
    expectShared(["dec_merge"]);
    expect(cards()[0]!.textContent).toContain("Merged as an undoable rule.");
    const reasons = [...host.querySelectorAll(".mr-card-source-reason")].map((node) => node.textContent);
    expect(reasons).toEqual(["Omnesis merged them. You can undo it.", "exact-name auto-detect"]);
    expectFolded();
  });
});

describe("no second decision renderer", () => {
  it("keeps the decision card's markup in the shared component alone", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".js")) files.push(path);
      }
    };
    walk(root);
    const offenders = files
      .filter((path) => !path.endsWith(join("components", "decision-card.js")))
      .filter((path) => /class="(cognition-decision|decision-card)(-head)?["\s]|cognition-decision-bar-fill|decision-verdict/.test(readFileSync(path, "utf8")))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });
});
