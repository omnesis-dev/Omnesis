// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { runAgentTurn } from "./agent-turn-helpers.js";
import {
  BrainBench,
  call,
  collectToolSteps,
  compressCognitionCadences,
  email,
  note,
  preserveCurrentOwner,
  ref,
  salienceDecisionPolicy,
  structuredData,
  waitFor,
  type ConversationContext,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";
import { waitForComplementaryEvidence } from "./brain-bench/complementary-evidence.js";

compressCognitionCadences();

const order = email({
  externalId: "press-order",
  title: "Windstitch dispatch",
  content: "The Windstitch press must travel by crane.",
});
const correction = "The Windstitch press must travel by cart. The crane is unavailable.";
const rules = note({
  externalId: "yard-lanes",
  title: "Yard lane assignments",
  content: "Crane loads leave through the red lane. Cart loads leave through the blue lane.",
});
const page = "windstitch-transfer";
const title = "Windstitch press transfer";
const lane = (color: string) => `Use the ${color} lane for the Windstitch press.`;
const originals = new Map<string, { id: string; version: string }>();
let publication: string | undefined;
let retire = false;
let bench: BrainBench;

function markup(corrected: boolean) {
  const dispatch = "source:" + originals.get(order.title)!.id;
  const routing = "source:" + originals.get(rules.title)!.id;
  return [
    `<claim id="vehicle" refs="${dispatch}">${corrected ? correction : order.content}</claim>`,
    `<claim id="lane" refs="${dispatch} ${routing}">${lane(corrected ? "blue" : "red")}</claim>`,
  ].join("\n\n");
}

// Only joint organization can publish. A later source interpretation never
// asks for a review, so the dependency on the changed order must trigger it.
const maintain = knowledgePuppet({
  maxRevisionConflictRetries: 3,
  plan(item, ctx, steps) {
    if (item.source) {
      const { id, title, sourceRevision, contentHash } = item.source;
      originals.set(title, { id, version: sourceRevision ?? contentHash });
      return { calls: [] };
    }
    if (item.node?.id !== page) return preserveCurrentOwner(item, ctx, steps);
    const expectedRevision = item.node.revision;
    if (retire && item.node.validity === "stale")
      return {
        calls: [
          call("knowledge_retire", {
            id: page,
            expectedRevision,
            reason: "The lane rules are gone. The dispatch alone cannot establish a route.",
          }),
        ],
      };
    const source = "source:" + originals.get(order.title)!.id;
    const calls = [
      call("knowledge_list", { kind: "wiki" }),
      call("knowledge_reference", { ref: source }),
    ];
    const read = steps
      .slice(steps.findLastIndex((s) => s.name === "knowledge_next_frontier") + 1)
      .findLast((s) => s.name === "knowledge_reference" && s.args?.ref === source);
    const text = structuredData(read?.result)?.text;
    if (typeof text === "string")
      calls.push(
        call("knowledge_save", {
          inputFingerprint: item.inputFingerprint,
          placementAssessment: {
            status: "standalone",
            reason: "One shipment and its yard access rules.",
          },
          node: {
            id: page,
            kind: "wiki",
            title,
            expectedRevision,
            markdown: markup(text.includes(correction)),
            inputVersions: item.inputVersions,
          },
        }),
      );
    return { calls };
  },
  organize(cohort) {
    const pair = [originals.get(order.title), originals.get(rules.title)];
    if (!pair.every((doc) => doc && cohort.sourceIds.includes(doc.id))) return { calls: [] };
    publication ??= cohort.id;
    if (cohort.id !== publication) return { calls: [] };
    const versions = pair.map((doc) => [doc!.id, doc!.version] as const);
    return {
      calls: [
        call("fetch_many", { documents: versions.map(([documentId]) => ({ documentId })) }),
        call("knowledge_list", { kind: "wiki" }),
        call("knowledge_candidates"),
        call("knowledge_propose_page", {
          identityKey: page,
          title,
          scope: "Choosing the yard exit for the press transfer.",
          evidenceVersions: Object.fromEntries(versions),
        }),
        call("knowledge_save", {
          candidateId: ref("knowledge_propose_page", "id"),
          creationAssessment: {
            reason: "Dispatch and lane rules together determine the exit.",
            relatedPageIds: [],
          },
          node: {
            id: page,
            kind: "wiki",
            title,
            expectedRevision: 0,
            markdown: markup(false),
            inputVersions: Object.fromEntries(
              versions.map(([id, version]) => ["source:" + id, version]),
            ),
          },
        }),
      ],
    };
  },
  organizationOutcome: (cohort) =>
    cohort.id === publication
      ? {
          outcome: "organized",
          reasonCode: "new_context_published",
          targetIds: [page],
          targetVersions: { [page]: 1 },
        }
      : { outcome: "no_page", reasonCode: "insufficient_shared_context" },
});

const survey = z.object({
  kind: z.literal("search.results"),
  results: z.array(z.object({ title: z.string().optional(), documentId: z.string() })),
});
const question = "Which lane should the Windstitch press take?";
const remembered = new Map<string, string>();
function stepsForTurn({ history }: ConversationContext) {
  return collectToolSteps(history.slice(history.findLastIndex((m) => m.role === "user") + 1));
}

// Search the original question and the lane rules independently. Keep
// the survey IDs so the last turn retries even the disappeared record.
function plan(context: ConversationContext) {
  const calls = [
    call("knowledge_fetch", { id: page, question }),
    call("knowledge_recall", { question: "Windstitch", subjects: [rules.title], survey: true }),
    call("search_many", { queries: [{ query: "Windstitch press" }, { query: rules.title }] }),
  ];
  const result = survey.safeParse(stepsForTurn(context)[1]?.result);
  if (!result.success) return { calls };
  for (const hit of result.data.results) if (hit.title) remembered.set(hit.title, hit.documentId);
  const dispatch = remembered.get(order.title);
  const routing = remembered.get(rules.title);
  if (dispatch && routing) {
    calls.push(
      call("fetch_many", { documents: [dispatch, routing].map((documentId) => ({ documentId })) }),
    );
    calls.push(
      call("annotate_many", {
        annotations: [
          { documentId: dispatch, quote: ref("fetch_many", "items.0.document.content") },
          {
            documentId: routing,
            quote: result.data.results.some((hit) => hit.documentId === routing)
              ? ref("fetch_many", "items.1.document.content")
              : rules.content,
          },
          ...(context.message.includes("correction")
            ? [{ documentId: dispatch, quote: order.content }]
            : []),
        ],
      }),
    );
  }
  return { calls, finalText: "Checked the dispatch and lane assignments." };
}

beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    labFeatures: { brain: true, tasks: false, watches: false },
    entailment: "accept-all",
    decision: { policy: salienceDecisionPolicy([]) },
    brain: {
      bootstrap: { enabled: false },
      workerConcurrency: 1,
      derivationBarrier: "0s",
      knowledge: { soonDelay: "1s", routineDelay: "1s" },
    },
    behaviors: { dynamic: maintain },
    agent: { behaviors: [{ messageContains: question, plan }] },
  });
}, 300_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

it("carries joint evidence into an owner turn and rechecks both citations after a correction and withdrawal", async () => {
  const [dispatch, routing] = z
    .tuple([z.string(), z.string()])
    .parse(await bench.pushAndSettle([order, rules]));
  const state = bench.sql.prepare<[string], { plain_text: string; withdrawn: number | null }>(
    "SELECT plain_text, json_extract(fields_json,'$.withdrawn') AS withdrawn FROM knowledge_nodes WHERE id=?",
  );
  await waitFor("joint page publication", () => state.get(page) ?? null, 90_000);
  await bench.drainUntilQuiet();
  await bench.harness.refreshSearchSnapshot();
  for (const doc of [order, rules]) await waitForComplementaryEvidence(bench, doc.title);

  let sessionId: string | undefined;
  async function ask(stage: string) {
    const text = `${question} Check wiki:${page} ${stage}.`;
    if (!sessionId) {
      const { session, events } = await runAgentTurn(bench.harness, text);
      sessionId = session.sessionId;
      expect(
        events.filter((event) => event.type === "agent.citation").map((event) => event.payload),
      ).toMatchObject([
        { documentId: dispatch, quote: order.content },
        { documentId: routing, quote: rules.content },
      ]);
    } else {
      await bench.harness.gatewayJson(`/agent/sessions/${sessionId}/messages`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
    }
    const steps = await waitFor(stage, async () => {
      const last = bench.conversationCalls.findLast((c) => c.context.message.includes(text));
      if (last?.emitted.kind !== "final") return null;
      const controls = await bench.harness.gatewayJson<{ busy: boolean }>(
        `/agent/sessions/${sessionId}/controls`,
      );
      return controls.busy ? null : stepsForTurn(last.context);
    });
    expect(steps.map((s) => s.name)).toEqual([
      "knowledge_fetch",
      "knowledge_recall",
      "search_many",
      "fetch_many",
      "annotate_many",
    ]);
    expect(steps[2]!.result).toMatchObject({
      kind: "search.batch",
      items: [
        {
          kind: "search.results",
          results: expect.arrayContaining([expect.objectContaining({ documentId: dispatch })]),
        },
        { kind: "search.results" },
      ],
    });
    const ids = survey
      .parse(steps[1]!.result)
      .results.map((hit) => hit.documentId)
      .sort();
    return { wiki: steps[0]!.result, ids, docs: steps[3]!.result, citations: steps[4]!.result };
  }
  const recorded = (documentId: string, quote: string) => ({
    kind: "annotate.recorded",
    documentId,
    quote,
  });
  function checkRoute(turn: Awaited<ReturnType<typeof ask>>, color: string, vehicle: string) {
    const provenance = {
      claims: expect.arrayContaining([
        expect.objectContaining({ id: "vehicle", excerpt: vehicle }),
        expect.objectContaining({ id: "lane", excerpt: lane(color) }),
      ]),
      items: expect.arrayContaining(
        [dispatch, routing].map((documentId) =>
          expect.objectContaining({ claimId: "lane", documentId, stale: false }),
        ),
      ),
    };
    expect(turn.wiki).toMatchObject({
      items: [{ document: { knowledgeContext: { validity: "current", provenance } } }],
    });
    expect(turn.ids).toEqual([dispatch, routing].sort());
    expect(turn.docs).toMatchObject({
      items: [{ document: { content: vehicle } }, { document: { content: rules.content } }],
    });
  }

  checkRoute(await ask("before pickup"), "red", order.content);

  await bench.update(order, correction);
  await waitFor(
    "dependency repair",
    () => state.get(page)?.plain_text.includes(lane("blue")) || null,
    90_000,
  );
  await bench.drainUntilQuiet();
  const corrected = await ask("after the correction");
  checkRoute(corrected, "blue", correction);
  expect(corrected.citations).toMatchObject({
    items: [
      recorded(dispatch, correction),
      recorded(routing, rules.content),
      { code: "citation_read_required" },
    ],
  });

  retire = true;
  await bench.deleteDoc(routing);
  await waitFor(
    "retirement after the rules vanished",
    () => state.get(page)?.withdrawn || null,
    90_000,
  );
  await bench.drainUntilQuiet();
  const withdrawn = await ask("after the rules were removed");
  expect(withdrawn.wiki).toMatchObject({ kind: "error", code: "knowledge_read_unavailable" });
  expect(withdrawn.ids).toEqual([dispatch]);
  expect(withdrawn.docs).toMatchObject({
    items: [{ document: { content: correction } }, { code: "not_found" }],
  });
  expect(withdrawn.citations).toMatchObject({
    items: [recorded(dispatch, correction), { code: "document_not_found" }],
  });
}, 300_000);
