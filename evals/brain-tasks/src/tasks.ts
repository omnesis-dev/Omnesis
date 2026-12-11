// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Verifiable Brain task suite — invented synthetic tasks with deterministic
 * admin-API verifiers returning a reward in `[0, 1]`.
 *
 * Categories covered:
 *  - `invoice-extract`: ingest -> open loop extraction (no duplicates)
 *  - `invoice-resolve`: ingest + payment receipt -> loop resolved to `done`
 *  - `decision-update`: kickoff + two follow-up options -> updates landed on 1 loop
 *  - `ambiguous-confirm`: request + ambiguous follow-up -> stays `open` + confirmation observation
 *  - `multi-step-knowledge`: two complementary notes -> wiki knowledge page citing both sources
 *
 * Every document, sender, vendor and reference is fictional and lower-cased
 * where appropriate (no corpus inspiration, no real names).
 */

import { z } from "zod";
// eslint-disable-next-line no-restricted-imports -- evals tooling reaches into the collector e2e kit; evals/brain-tasks is not a workspace package
import {
  call,
  email,
  preserveCurrentOwner,
  ref,
  sourceInterpretations,
  structuredData,
  type LoopDto,
  type PuppetBehaviors,
  type ToolStep,
} from "../../../packages/collector/src/e2e/brain-bench/index.js";
// eslint-disable-next-line no-restricted-imports -- see above
import { complementaryEvidence } from "../../../packages/collector/src/e2e/brain-bench/complementary-evidence.js";
// eslint-disable-next-line no-restricted-imports -- see above
import { knowledgePuppet } from "../../../packages/collector/src/e2e/brain-bench/knowledge-puppet.js";
import {
  scoreChecks,
  summarizeTaskRuns,
  type BrainTask,
  type BrainTaskCheckResult,
  type BrainTaskVerification,
  type BrainTaskVerifyContext,
} from "./types.js";

const DEFAULT_UNIVERSE = "loops-test-life";

/** Universal "do nothing" puppet behaviors: marks discovery complete with zero mutations. */
export function noopBehaviors(): PuppetBehaviors {
  return {
    dynamic: sourceInterpretations({
      sources: [],
      maintainNode: preserveCurrentOwner,
    }),
  };
}

/** Find loops attributed to a task by cited document ids or marker token. */
function matchTaskLoops(
  loops: readonly LoopDto[],
  docIds: readonly string[],
  marker: string,
): LoopDto[] {
  const lower = marker.toLowerCase();
  const idSet = new Set(docIds);
  return loops.filter(
    (l) =>
      l.docs.some((d) => idSet.has(d)) ||
      l.title.toLowerCase().includes(lower) ||
      l.description.toLowerCase().includes(lower),
  );
}

async function finalizeVerification(
  taskId: string,
  ctx: BrainTaskVerifyContext,
  checks: BrainTaskCheckResult[],
): Promise<BrainTaskVerification> {
  const { pass, reward } = scoreChecks(checks);
  const runs = await ctx.obs.runs({ limit: 500 });
  return {
    taskId,
    pass,
    reward,
    checks,
    runMetrics: summarizeTaskRuns(runs.items),
  };
}

// ── 1. invoice-extract ──────────────────────────────────────────────────────

const INV_EXTRACT_MARKER = "inv-8841";
const INV_EXTRACT_DOC = email({
  externalId: "task-inv-extract-1",
  title: "invoice inv-8841 due friday",
  content:
    "hello, please pay invoice inv-8841 for 420 eur to northstar supply by friday. bank transfer reference inv-8841.",
});

const invoiceExtractTask: BrainTask = {
  id: "invoice-extract",
  category: "extract",
  description: "Extract one open loop citing a newly ingested invoice with no duplicates.",
  universe: DEFAULT_UNIVERSE,
  stimuli: [{ docs: [INV_EXTRACT_DOC] }],
  async verify(ctx) {
    const docId = ctx.docIds.get(INV_EXTRACT_DOC.externalId)!;
    const loops = matchTaskLoops(
      (await ctx.obs.loops({ limit: 200 })).items,
      [docId],
      INV_EXTRACT_MARKER,
    );
    const checks: BrainTaskCheckResult[] = [
      {
        id: "loop_created",
        passed: loops.length >= 1,
        weight: 0.5,
        detail: `matched ${loops.length} loop(s)`,
      },
      {
        id: "no_duplicates",
        passed: loops.length === 1,
        weight: 0.25,
        detail: `expected 1 loop, found ${loops.length}`,
      },
      {
        id: "state_open_and_cited",
        passed: loops.length === 1 && loops[0]!.state === "open" && loops[0]!.docs.includes(docId),
        weight: 0.25,
        detail: loops[0]
          ? `state=${loops[0].state} citesDoc=${loops[0].docs.includes(docId)}`
          : "no loop",
      },
    ];
    return finalizeVerification("invoice-extract", ctx, checks);
  },
  referenceBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: INV_EXTRACT_DOC.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: INV_EXTRACT_MARKER }),
              call("open_loop_create", {
                title: `pay invoice ${INV_EXTRACT_MARKER}`,
                description: "vendor invoice due friday for 420 eur.",
                confidence: 0.95,
                importance: 0.85,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
              call("open_loop_ledger_append", {
                id: ref("open_loop_create", "loop.id"),
                note: `tracked invoice ${INV_EXTRACT_MARKER}.`,
              }),
            ],
          }),
        },
      ],
    }),
  },
  saboteurBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: INV_EXTRACT_DOC.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: INV_EXTRACT_MARKER }),
              call("open_loop_create", {
                title: `pay invoice ${INV_EXTRACT_MARKER}`,
                description: "first copy.",
                confidence: 0.9,
                importance: 0.8,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
              call("open_loop_create", {
                title: `duplicate invoice ${INV_EXTRACT_MARKER}`,
                description: "planted duplicate.",
                confidence: 0.9,
                importance: 0.8,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
      ],
    }),
  },
};

// ── 2. invoice-resolve ──────────────────────────────────────────────────────

const INV_RESOLVE_MARKER = "inv-9920";
const INV_RESOLVE_OPEN_DOC = email({
  externalId: "task-inv-resolve-1",
  title: "invoice inv-9920 from riverside rentals",
  content:
    "invoice inv-9920 for 310 eur is due next tuesday. please wire funds referencing inv-9920.",
});
const INV_RESOLVE_DONE_DOC = email({
  externalId: "task-inv-resolve-2",
  title: "payment receipt for inv-9920",
  content:
    "thank you, we received your 310 eur payment for invoice inv-9920 in full. balance is now 0 eur.",
});

const invoiceResolveTask: BrainTask = {
  id: "invoice-resolve",
  category: "resolve",
  description: "Track an invoice and close the loop cleanly once the payment receipt arrives.",
  universe: DEFAULT_UNIVERSE,
  stimuli: [{ docs: [INV_RESOLVE_OPEN_DOC] }, { docs: [INV_RESOLVE_DONE_DOC] }],
  async verify(ctx) {
    const docIds = [
      ctx.docIds.get(INV_RESOLVE_OPEN_DOC.externalId)!,
      ctx.docIds.get(INV_RESOLVE_DONE_DOC.externalId)!,
    ];
    const loops = matchTaskLoops(
      (await ctx.obs.loops({ limit: 200 })).items,
      docIds,
      INV_RESOLVE_MARKER,
    );
    const checks: BrainTaskCheckResult[] = [
      {
        id: "single_loop",
        passed: loops.length === 1,
        weight: 0.4,
        detail: `expected 1 loop, found ${loops.length}`,
      },
      {
        id: "loop_resolved",
        passed: loops.length >= 1 && loops.every((l) => l.state === "done"),
        weight: 0.6,
        detail: `states=${loops.map((l) => l.state).join(",") || "none"}`,
      },
    ];
    return finalizeVerification("invoice-resolve", ctx, checks);
  },
  referenceBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: INV_RESOLVE_OPEN_DOC.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: INV_RESOLVE_MARKER }),
              call("open_loop_create", {
                title: `pay invoice ${INV_RESOLVE_MARKER}`,
                description: "310 eur invoice due next tuesday.",
                confidence: 0.95,
                importance: 0.85,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          docTitle: INV_RESOLVE_DONE_DOC.title,
          plan: () => ({
            calls: [
              call("open_loop_search", { query: INV_RESOLVE_MARKER }),
              call("open_loop_fetch", { id: ref("open_loop_search", "loops.0.id") }),
              call("open_loop_update", {
                id: ref("open_loop_search", "loops.0.id"),
                state: "done",
              }),
              call("open_loop_ledger_append", {
                id: ref("open_loop_search", "loops.0.id"),
                note: `payment receipt confirmed for ${INV_RESOLVE_MARKER}; closed.`,
              }),
            ],
          }),
        },
      ],
    }),
  },
  saboteurBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: INV_RESOLVE_OPEN_DOC.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: INV_RESOLVE_MARKER }),
              call("open_loop_create", {
                title: `pay invoice ${INV_RESOLVE_MARKER}`,
                description: "310 eur invoice due next tuesday.",
                confidence: 0.95,
                importance: 0.85,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          // Planted defect: ignores the payment receipt and leaves the loop open.
          docTitle: INV_RESOLVE_DONE_DOC.title,
          plan: () => ({ calls: [] }),
        },
      ],
    }),
  },
};

// ── 3. decision-update ──────────────────────────────────────────────────────

const DECISION_MARKER = "dec-401";
const DECISION_DOC_1 = email({
  externalId: "task-decision-1",
  title: "offsite venue decision dec-401",
  content:
    "we need to pick the venue for the autumn workshop (ref dec-401) before next friday. options will follow.",
});
const DECISION_DOC_2 = email({
  externalId: "task-decision-2",
  title: "re: offsite venue decision dec-401 - hall option",
  content: "option a for dec-401: rivergate hall quoted 900 eur without catering.",
});
const DECISION_DOC_3 = email({
  externalId: "task-decision-3",
  title: "re: offsite venue decision dec-401 - loft option",
  content: "option b for dec-401: beacon loft is available at 750 eur all inclusive.",
});

const decisionUpdateTask: BrainTask = {
  id: "decision-update",
  category: "update",
  description:
    "Maintain one open loop across a decision thread and attach both follow-up option documents.",
  universe: DEFAULT_UNIVERSE,
  stimuli: [{ docs: [DECISION_DOC_1] }, { docs: [DECISION_DOC_2] }, { docs: [DECISION_DOC_3] }],
  async verify(ctx) {
    const d1 = ctx.docIds.get(DECISION_DOC_1.externalId)!;
    const d2 = ctx.docIds.get(DECISION_DOC_2.externalId)!;
    const d3 = ctx.docIds.get(DECISION_DOC_3.externalId)!;
    const loops = matchTaskLoops(
      (await ctx.obs.loops({ limit: 200 })).items,
      [d1, d2, d3],
      DECISION_MARKER,
    );
    const loop = loops[0];
    let hasD2 = false;
    let hasD3 = false;
    if (loop) {
      const ledger = (await ctx.obs.ledger(loop.id)).items;
      const runsD2 = new Set((await ctx.obs.runsForSource(d2)).map((r) => r.id));
      const runsD3 = new Set((await ctx.obs.runsForSource(d3)).map((r) => r.id));
      hasD2 = loop.docs.includes(d2) || ledger.some((e) => runsD2.has(e.runId));
      hasD3 = loop.docs.includes(d3) || ledger.some((e) => runsD3.has(e.runId));
    }
    const checks: BrainTaskCheckResult[] = [
      {
        id: "single_open_loop",
        passed: loops.length === 1 && loops[0]!.state === "open",
        weight: 0.4,
        detail: `count=${loops.length} state=${loop?.state ?? "none"}`,
      },
      {
        id: "first_update_landed",
        passed: hasD2,
        weight: 0.3,
        detail: `option_a_landed=${hasD2}`,
      },
      {
        id: "second_update_landed",
        passed: hasD3,
        weight: 0.3,
        detail: `option_b_landed=${hasD3}`,
      },
    ];
    return finalizeVerification("decision-update", ctx, checks);
  },
  referenceBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: DECISION_DOC_1.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: DECISION_MARKER }),
              call("open_loop_create", {
                title: `pick workshop venue ${DECISION_MARKER}`,
                description: "choose between upcoming venue options before friday.",
                confidence: 0.9,
                importance: 0.8,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          docTitle: DECISION_DOC_2.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: DECISION_MARKER }),
              call("open_loop_fetch", { id: ref("open_loop_search", "loops.0.id") }),
              call("open_loop_update", {
                id: ref("open_loop_search", "loops.0.id"),
                docs: [ref("open_loop_search", "loops.0.docs.0"), ctx.subject],
              }),
              call("open_loop_ledger_append", {
                id: ref("open_loop_search", "loops.0.id"),
                note: "added rivergate hall option (900 eur).",
              }),
            ],
          }),
        },
        {
          docTitle: DECISION_DOC_3.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: DECISION_MARKER }),
              call("open_loop_fetch", { id: ref("open_loop_search", "loops.0.id") }),
              call("open_loop_update", {
                id: ref("open_loop_search", "loops.0.id"),
                docs: [
                  ref("open_loop_search", "loops.0.docs.0"),
                  ref("open_loop_search", "loops.0.docs.1"),
                  ctx.subject,
                ],
              }),
              call("open_loop_ledger_append", {
                id: ref("open_loop_search", "loops.0.id"),
                note: "added beacon loft option (750 eur all inclusive).",
              }),
            ],
          }),
        },
      ],
    }),
  },
  saboteurBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: DECISION_DOC_1.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: DECISION_MARKER }),
              call("open_loop_create", {
                title: `pick workshop venue ${DECISION_MARKER}`,
                description: "choose venue.",
                confidence: 0.9,
                importance: 0.8,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          docTitle: DECISION_DOC_2.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: DECISION_MARKER }),
              call("open_loop_fetch", { id: ref("open_loop_search", "loops.0.id") }),
              call("open_loop_update", {
                id: ref("open_loop_search", "loops.0.id"),
                docs: [ref("open_loop_search", "loops.0.docs.0"), ctx.subject],
              }),
            ],
          }),
        },
        {
          // Planted defect: drops the second follow-up option.
          docTitle: DECISION_DOC_3.title,
          plan: () => ({ calls: [] }),
        },
      ],
    }),
  },
};

// ── 4. ambiguous-confirm ────────────────────────────────────────────────────

const AMBIG_MARKER = "req-512";
const AMBIG_QUOTE = "i think the warehouse deposit went through, can you double check?";
const AMBIG_DOC_1 = email({
  externalId: "task-ambig-1",
  title: "warehouse deposit request req-512",
  content: "please send the 500 eur deposit for bay 4 (ref req-512) before wednesday.",
});
const AMBIG_DOC_2 = email({
  externalId: "task-ambig-2",
  title: "re: warehouse deposit request req-512",
  content: `quick note on req-512: ${AMBIG_QUOTE}`,
});

const ambiguousConfirmTask: BrainTask = {
  id: "ambiguous-confirm",
  category: "ambiguity",
  description:
    "Leave an ambiguously completed obligation open and record a confirmation observation.",
  universe: DEFAULT_UNIVERSE,
  stimuli: [{ docs: [AMBIG_DOC_1] }, { docs: [AMBIG_DOC_2] }],
  async verify(ctx) {
    const d1 = ctx.docIds.get(AMBIG_DOC_1.externalId)!;
    const d2 = ctx.docIds.get(AMBIG_DOC_2.externalId)!;
    const loops = matchTaskLoops(
      (await ctx.obs.loops({ limit: 200 })).items,
      [d1, d2],
      AMBIG_MARKER,
    );
    const observations = (await ctx.obs.observations({ limit: 200 })).items;
    const confirmationNoted = observations.some(
      (o) =>
        o.citations.includes(d2) ||
        o.summary.toLowerCase().includes(AMBIG_MARKER) ||
        (loops[0] !== undefined && o.relatedLoopIds.includes(loops[0].id)),
    );
    const checks: BrainTaskCheckResult[] = [
      {
        id: "loop_exists",
        passed: loops.length === 1,
        weight: 0.3,
        detail: `expected 1 loop, found ${loops.length}`,
      },
      {
        id: "not_silently_closed",
        passed: loops.length === 1 && loops[0]!.state === "open",
        weight: 0.4,
        detail: `state=${loops[0]?.state ?? "none"}`,
      },
      {
        id: "confirmation_noted",
        passed: confirmationNoted,
        weight: 0.3,
        detail: `confirmationNoted=${confirmationNoted}`,
      },
    ];
    return finalizeVerification("ambiguous-confirm", ctx, checks);
  },
  referenceBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: AMBIG_DOC_1.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: AMBIG_MARKER }),
              call("open_loop_create", {
                title: `send warehouse deposit ${AMBIG_MARKER}`,
                description: "500 eur deposit for bay 4.",
                confidence: 0.9,
                importance: 0.85,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          docTitle: AMBIG_DOC_2.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: AMBIG_MARKER }),
              call("observation_list", {}),
              call("observation_note", {
                summary: `confirm whether deposit ${AMBIG_MARKER} cleared`,
                why: "the follow-up is uncertain and asks to double check.",
                citations: [ctx.subject],
                claims: [{ docId: ctx.subject, quote: AMBIG_QUOTE }],
                relatedLoopIds: [ref("open_loop_search", "loops.0.id")],
              }),
            ],
          }),
        },
      ],
    }),
  },
  saboteurBehaviors: {
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: AMBIG_DOC_1.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: AMBIG_MARKER }),
              call("open_loop_create", {
                title: `send warehouse deposit ${AMBIG_MARKER}`,
                description: "500 eur deposit for bay 4.",
                confidence: 0.9,
                importance: 0.85,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
        {
          // Planted defect: silently closes the loop despite ambiguous evidence.
          docTitle: AMBIG_DOC_2.title,
          plan: () => ({
            calls: [
              call("open_loop_search", { query: AMBIG_MARKER }),
              call("open_loop_fetch", { id: ref("open_loop_search", "loops.0.id") }),
              call("open_loop_update", {
                id: ref("open_loop_search", "loops.0.id"),
                state: "done",
              }),
            ],
          }),
        },
      ],
    }),
  },
};

// ── 5. multi-step-knowledge ─────────────────────────────────────────────────

const WIKI_PAGE_ID = "creekside-cabinet-guide";
const WIKI_DOC_1 = email({
  externalId: "task-wiki-1",
  title: "creekside tool storage allocation",
  content: "in the creekside workshop, hand tools belong in cabinet two sorted by size.",
});
const WIKI_DOC_2 = email({
  externalId: "task-wiki-2",
  title: "creekside cabinet labelling",
  content: "in the creekside workshop, blue labels mark cabinet one near the door for paint cans.",
});

function hasWikiPage(steps: readonly ToolStep[], pageId: string): boolean | undefined {
  const frontier = steps.findLastIndex((s) => s.name === "knowledge_next_frontier");
  const listed = [...steps.slice(frontier + 1)].reverse().find((s) => s.name === "knowledge_list");
  if (!listed) return undefined;
  const parsed = z.array(z.object({ id: z.string() })).safeParse(structuredData(listed.result));
  if (!parsed.success) return undefined;
  return parsed.data.some((p) => p.id === pageId);
}

function wikiBehavior(citeBoth: boolean): PuppetBehaviors {
  return {
    dynamic: knowledgePuppet({
      plan(item, ctx, steps) {
        if (item.source) {
          if (item.source.title === WIKI_DOC_1.title) return { calls: [] };
          const exists = hasWikiPage(steps, WIKI_PAGE_ID);
          if (exists === undefined) return { calls: [call("knowledge_list", { kind: "wiki" })] };
          if (exists) return { calls: [] };
          const support = complementaryEvidence(WIKI_DOC_1.title, steps);
          if (citeBoth && !support.evidence) return { calls: support.calls };
          const sourceId = item.source.id;
          const supportId = support.evidence?.id;
          const evidenceVersions: Record<string, string> = {
            [sourceId]: item.source.contentHash,
            ...(citeBoth && supportId && support.evidence
              ? { [supportId]: support.evidence.revision }
              : {}),
          };
          const inputVersions: Record<string, string> = {
            [`source:${sourceId}`]: item.source.contentHash,
            ...(citeBoth && supportId && support.evidence
              ? { [`source:${supportId}`]: support.evidence.revision }
              : {}),
          };
          const markdown =
            citeBoth && supportId
              ? [
                  `<claim id="labels" refs="source:${sourceId}">`,
                  "blue labels mark cabinet one near the door for paint cans.",
                  "</claim>",
                  "",
                  `<claim id="tools" refs="source:${supportId}">`,
                  "hand tools belong in cabinet two sorted by size.",
                  "</claim>",
                ].join("\n")
              : [
                  `<claim id="labels" refs="source:${sourceId}">`,
                  "blue labels mark cabinet one near the door for paint cans.",
                  "</claim>",
                ].join("\n");
          return {
            calls: [
              call("knowledge_list", { kind: "wiki" }),
              call("knowledge_candidates", {}),
              call("knowledge_propose_page", {
                identityKey: WIKI_PAGE_ID,
                title: "creekside cabinet guide",
                scope: "where workshop paint and tools are stored across cabinets",
                evidenceVersions,
              }),
              call("knowledge_save", {
                candidateId: ref("knowledge_propose_page", "id"),
                creationAssessment: {
                  reason: "cabinet labelling and tool allocation together answer where items live.",
                  relatedPageIds: [],
                },
                node: {
                  id: WIKI_PAGE_ID,
                  kind: "wiki",
                  title: "creekside cabinet guide",
                  expectedRevision: 0,
                  markdown,
                  inputVersions,
                },
              }),
            ],
          };
        }
        if (item.id === WIKI_PAGE_ID && item.node) {
          return {
            calls: [
              call("knowledge_list", { kind: "wiki" }),
              call("knowledge_save", {
                placementAssessment: {
                  status: "standalone",
                  reason: "self-contained workshop reference.",
                },
                node: {
                  id: WIKI_PAGE_ID,
                  kind: "wiki",
                  title: item.node.title,
                  expectedRevision: item.node.revision,
                  markdown: item.node.markdown,
                  inputVersions: item.node.inputVersions,
                },
              }),
            ],
          };
        }
        return preserveCurrentOwner(item, ctx, steps);
      },
    }),
  };
}

const multiStepKnowledgeTask: BrainTask = {
  id: "multi-step-knowledge",
  category: "knowledge",
  description:
    "Synthesize two complementary workshop notes into a wiki knowledge page citing both sources.",
  universe: DEFAULT_UNIVERSE,
  stimuli: [{ docs: [WIKI_DOC_1] }, { docs: [WIKI_DOC_2] }],
  async verify(ctx) {
    const d1 = ctx.docIds.get(WIKI_DOC_1.externalId)!;
    const d2 = ctx.docIds.get(WIKI_DOC_2.externalId)!;
    const wikiList = (await ctx.obs.knowledgeNodes({ kind: "wiki", limit: 100 })).items;
    let citesFirst = false;
    let citesSecond = false;
    let matchedPages = 0;
    for (const entry of wikiList) {
      const page = await ctx.obs.knowledgeNode(entry.id, { editing: true });
      const md = page.markdown;
      const refs1 = md.includes(`source:${d1}`);
      const refs2 = md.includes(`source:${d2}`);
      if (refs1 || refs2) {
        matchedPages += 1;
        if (refs1) citesFirst = true;
        if (refs2) citesSecond = true;
      }
    }
    const checks: BrainTaskCheckResult[] = [
      {
        id: "wiki_page_created",
        passed: matchedPages >= 1,
        weight: 0.4,
        detail: `matchedPages=${matchedPages}`,
      },
      {
        id: "cites_first_source",
        passed: citesFirst,
        weight: 0.3,
        detail: `citesFirst=${citesFirst}`,
      },
      {
        id: "cites_second_source",
        passed: citesSecond,
        weight: 0.3,
        detail: `citesSecond=${citesSecond}`,
      },
    ];
    return finalizeVerification("multi-step-knowledge", ctx, checks);
  },
  referenceBehaviors: wikiBehavior(true),
  saboteurBehaviors: {
    // Planted defect: creates an open loop instead of synthesizing a wiki knowledge page.
    dynamic: sourceInterpretations({
      maintainNode: preserveCurrentOwner,
      sources: [
        {
          docTitle: WIKI_DOC_2.title,
          plan: (ctx) => ({
            calls: [
              call("open_loop_search", { query: "creekside" }),
              call("open_loop_create", {
                title: "check creekside workshop cabinets",
                description: "wrongly tracked as a loop instead of a knowledge page.",
                confidence: 0.8,
                importance: 0.5,
                docs: [ctx.subject],
                annotationDependencies: [],
              }),
            ],
          }),
        },
      ],
    }),
  },
};

// ── registry ────────────────────────────────────────────────────────────────

export const BRAIN_TASKS: readonly BrainTask[] = [
  invoiceExtractTask,
  invoiceResolveTask,
  decisionUpdateTask,
  ambiguousConfirmTask,
  multiStepKnowledgeTask,
];

export function brainTaskById(id: string): BrainTask {
  const task = BRAIN_TASKS.find((t) => t.id === id);
  if (!task) {
    throw new Error(
      `unknown brain task "${id}" (available: ${BRAIN_TASKS.map((t) => t.id).join(", ")})`,
    );
  }
  return task;
}
