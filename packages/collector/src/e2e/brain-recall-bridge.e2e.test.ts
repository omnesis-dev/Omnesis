// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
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
import {
  complementaryEvidence,
  waitForComplementaryEvidence,
} from "./brain-bench/complementary-evidence.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();

// Only one original contains the lookup term. The page never names it.
// The third, independently supported claim shares just one word with the
// first. Returning every source on the page would include the wrong object.
const keyword = "Vellbirch";
const arrival = email({
  externalId: "cabinet-delivery",
  title: "Vellbirch intake",
  content: "Vellbirch received the porcelain nightjar on Monday. It arrived by van.",
});
const packing = note({
  externalId: "nightjar-cradle",
  title: "Walnut cradle instructions",
  content: "The porcelain nightjar must travel in a padded walnut tray.",
});
const mount = note({
  externalId: "turtle-support",
  title: "Slate bracket installation",
  content: "Fasten the porcelain turtle to the slate bracket.",
});
const page = "cabinet-handling";
const title = "Exhibit cabinet handling guide";
const claims = {
  intake: "The porcelain nightjar arrived on Monday.",
  transport: "Move the porcelain nightjar in a cushioned walnut tray.",
  fitting: "The porcelain turtle needs a slate bracket.",
};
let bench: BrainBench;
let holdRepair = false;

const maintain = knowledgePuppet({
  maxRevisionConflictRetries: 3,
  // Leave the old prose in place after the correction. The read fence must
  // close the bridge even before an agent can update or retire the page.
  leavePending: (item) => holdRepair && item.id === page,
  plan(item, ctx, steps) {
    if (item.source) {
      if (item.source.title !== mount.title) return { calls: [] };
      // This delivery triggers publication only after the cold survey. Find
      // both earlier records through real search and reference reads.
      const since = steps.slice(
        steps.findLastIndex((s) => s.name === "knowledge_next_frontier") + 1,
      );
      const delivery = complementaryEvidence(arrival.title, since);
      const transport = complementaryEvidence(packing.title, since);
      const calls = [...delivery.calls, ...transport.calls];
      if (!delivery.evidence || !transport.evidence) return { calls };
      calls.push(call("knowledge_list", { kind: "wiki" }));
      const library = structuredData(since.findLast((s) => s.name === "knowledge_list")?.result);
      if (Array.isArray(library) && library.some((node) => node?.id === page)) return { calls };
      const evidence = [
        delivery.evidence,
        transport.evidence,
        {
          id: item.source.id,
          revision: item.source.sourceRevision ?? item.source.contentHash,
        },
      ];
      calls.push(
        call("knowledge_candidates"),
        call("knowledge_propose_page", {
          identityKey: page,
          title,
          scope: "Receiving, moving and mounting pieces in the exhibit cabinet.",
          evidenceVersions: Object.fromEntries(evidence.map(({ id, revision }) => [id, revision])),
        }),
        call("knowledge_save", {
          candidateId: ref("knowledge_propose_page", "id"),
          creationAssessment: {
            reason: "Keep the cabinet's intake and handling instructions together.",
            relatedPageIds: [],
          },
          node: {
            id: page,
            kind: "wiki",
            title,
            expectedRevision: 0,
            markdown: [
              `<claim id="intake" refs="${delivery.evidence.ref}">${claims.intake}</claim>`,
              `<claim id="transport" refs="${transport.evidence.ref}">${claims.transport}</claim>`,
              `<claim id="fitting" refs="source:${item.source.id}">${claims.fitting}</claim>`,
            ].join("\n\n"),
            inputVersions: Object.fromEntries(
              evidence.map(({ id, revision }) => ["source:" + id, revision]),
            ),
          },
        }),
      );
      return { calls };
    }
    if (item.node?.id !== page) return preserveCurrentOwner(item, ctx, steps);
    return {
      calls: [
        call("knowledge_list", { kind: "wiki" }),
        call("knowledge_save", {
          inputFingerprint: item.inputFingerprint,
          placementAssessment: {
            status: "standalone",
            reason: "One cabinet and its handling rules.",
          },
          node: {
            id: page,
            kind: "wiki",
            title,
            expectedRevision: item.node.revision,
            markdown: item.node.markdown,
            inputVersions: item.inputVersions,
          },
        }),
      ],
    };
  },
  targets: (item) => (item.source?.title === mount.title ? [page] : []),
});

const hits = z.object({
  kind: z.literal("search.results"),
  results: z.array(
    z.object({
      documentId: z.string(),
      title: z.string().optional(),
      snippet: z.string().optional(),
    }),
  ),
});
const draft = "Unsent preview-only draft.";
const reply = "Checked the available records.";
function plan({ history, message }: ConversationContext) {
  const survey = !message.includes("Ordinary");
  const question = message.includes("Detailed")
    ? `${keyword} intake arrived Monday. Move cushioned samples, spools, cans, labels or bookplates?`
    : keyword;
  const calls = [call("knowledge_recall", { question, ...(survey ? { survey: true } : {}) })];
  if (message.includes("Inspect")) {
    const result = hits.safeParse(collectToolSteps(history)[0]?.result);
    const hit = result.data?.results.find((row) => row.title === packing.title);
    if (hit?.snippet) {
      // Finding the same preview in an ordinary search still grants no
      // read. Then open the original and submit the same quote again.
      const annotations = [{ documentId: hit.documentId, quote: hit.snippet }];
      calls.push(
        call("search_many", { queries: [{ query: keyword }, { query: hit.title }] }),
        call("annotate_many", { annotations }),
        call("annotate_many", { annotations, finalAnswer: draft }),
        call("fetch_many", { documents: [{ documentId: hit.documentId }] }),
        call("annotate_many", { annotations }),
      );
    }
  }
  return { calls, finalText: reply };
}

beforeAll(async () => {
  vi.stubEnv("OMNESIS_CHAT_DEBOUNCE_MS", "0");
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
    agent: { behaviors: [{ messageContains: keyword, plan }] },
  });
}, 300_000);

afterAll(async () => {
  try {
    await bench?.destroy();
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

// Each probe gets a fresh owner session. No prior read can supply an ID or
// authorize a citation for a later probe.
async function ask(stage: string) {
  const text = `${stage} records for ${keyword}.`;
  const { events, session } = await runAgentTurn(bench.harness, text);
  const last = bench.conversationCalls.findLast((c) => c.context.message.includes(text));
  expect(last?.emitted.kind).toBe("final");
  const steps = collectToolSteps(last!.context.history);
  const recall = steps[0]!.result;
  for (const prose of [title, ...Object.values(claims)])
    expect(JSON.stringify(recall)).not.toContain(prose);
  const citations = events
    .filter((event) => event.type === "agent.citation")
    .map((event) => event.payload);
  return { recall, steps, citations, sessionId: session.sessionId };
}

it("follows independent wiki claims for a survey or focused read and drops a changed anchor", async () => {
  const [seed, sibling] = z
    .tuple([z.string(), z.string()])
    .parse(await bench.pushAndSettle([arrival, packing]));
  await bench.harness.refreshSearchSnapshot();
  for (const doc of [arrival, packing]) await waitForComplementaryEvidence(bench, doc.title);
  const ids = (result: unknown) =>
    hits
      .parse(result)
      .results.map((hit) => hit.documentId)
      .sort();
  expect(ids((await ask("Initial")).recall)).toEqual([seed]);

  const [unrelated] = z.tuple([z.string()]).parse(await bench.pushAndSettle([mount]));
  const state = bench.sql.prepare<[string], { validity: string; plain_text: string }>(
    "SELECT validity, plain_text FROM knowledge_nodes WHERE id=? AND NOT EXISTS(SELECT 1 FROM knowledge_cue_pending WHERE node_id=knowledge_nodes.id)",
  );
  await waitFor(
    "a current published cabinet page with searchable claims",
    () => state.get(page)?.validity === "current" || null,
    90_000,
  );
  await bench.drainUntilQuiet();
  await bench.harness.refreshSearchSnapshot();
  await waitForComplementaryEvidence(bench, mount.title);
  expect(
    bench.sql
      .prepare(
        "SELECT claim_id,target_id FROM knowledge_dependencies WHERE node_id=? AND target_kind='source' AND relation='supports' ORDER BY claim_id",
      )
      .all(page),
  ).toEqual([
    { claim_id: "fitting", target_id: unrelated },
    { claim_id: "intake", target_id: seed },
    { claim_id: "transport", target_id: sibling },
  ]);
  expect(state.get(page)?.plain_text).not.toContain(keyword);

  const ordinary = await ask("Ordinary");
  expect(ordinary.recall).toMatchObject({
    kind: "document.batch",
    items: [{ ref: { documentId: seed }, document: { content: arrival.content } }],
  });
  const survey = await ask("Inspect");
  expect(ids(survey.recall)).toEqual([seed, sibling].sort());
  expect(survey.steps.map((s) => s.name)).toEqual([
    "knowledge_recall",
    "search_many",
    "annotate_many",
    "annotate_many",
    "fetch_many",
    "annotate_many",
  ]);
  expect(survey.steps[1]!.result).toMatchObject({
    kind: "search.batch",
    items: [
      { kind: "search.results" },
      {
        kind: "search.results",
        results: expect.arrayContaining([expect.objectContaining({ documentId: sibling })]),
      },
    ],
  });
  for (const step of survey.steps.slice(2, 4))
    expect(step.result).toMatchObject({
      kind: "annotate.batch",
      items: [{ kind: "error", code: "citation_read_required" }],
    });
  expect(survey.steps[4]!.result).toMatchObject({
    kind: "document.batch",
    items: [{ ref: { documentId: sibling }, document: { content: packing.content } }],
  });
  expect(survey.steps[5]!.result).toMatchObject({
    kind: "annotate.batch",
    items: [{ kind: "annotate.recorded", documentId: sibling, quote: packing.content }],
  });
  expect(survey.citations).toMatchObject([{ documentId: sibling, quote: packing.content }]);
  // The stream ends before the transcript write. Session controls stay busy
  // through persistence. Once idle, a missing conversation is a real failure.
  await waitFor("the survey turn to finish saving", async () => {
    const controls = await bench.harness.gatewayJson<{ busy: boolean }>(
      `/agent/sessions/${survey.sessionId}/controls`,
    );
    return controls.busy === false ? true : null;
  });
  const saved = await bench.obs.conversation(survey.sessionId);
  const last = saved.messages.at(-1);
  expect(last?.role).toBe("assistant");
  expect(last?.parts).toContainEqual(expect.objectContaining({ kind: "text", text: reply }));
  expect(JSON.stringify(saved)).not.toContain(draft);

  // Six search matches fill a direct batch. The packing note contains
  // none of these query terms. The page can supply a route only once its
  // own independent statements have current proofs and a readable mirror.
  const programs = (
    [
      ["Glass painting", "Blue samples on the top shelf of the stockroom."],
      ["Sewing supplies", "Spools are in the main stockroom."],
      ["Garden beds", "Watering cans are by the stockroom."],
      ["Flower sale", "Pick up labels from the stockroom."],
      ["Library", "The stockroom cupboard holds extra bookplates."],
    ] as const
  ).map(([name, content], i) => note({ externalId: `poster-${i}`, title: name, content }));
  const posters = await bench.pushAndSettle(programs);
  await bench.drainUntilQuiet();
  await bench.harness.refreshSearchSnapshot();
  for (const doc of programs) await waitForComplementaryEvidence(bench, doc.title);
  await waitFor(
    "all independent claims and their projection",
    () =>
      bench.sql
        .prepare(
          `SELECT n.id FROM knowledge_nodes n JOIN documents d ON n.id=d.external_id
    WHERE n.id=? AND n.validity='current'
    AND json_extract(d.metadata,'$.extra.knowledgeRevision')=n.revision
    AND 3=(SELECT COUNT(*) FROM knowledge_claims c WHERE c.node_id=n.id AND c.verification='verified')
    AND NOT EXISTS(SELECT 1 FROM knowledge_cue_pending WHERE node_id=n.id)`,
        )
        .get(page) ?? null,
    90_000,
  );
  const batch = z.object({
    kind: z.literal("document.batch"),
    items: z.array(z.object({ ref: z.object({ documentId: z.string() }) })),
  });
  const detailed = async () =>
    batch.parse((await ask("Ordinary/Detailed")).recall).items.map((i) => i.ref.documentId);
  const connected = await detailed();
  expect(connected).toHaveLength(6);
  expect(connected[0]).toBe(seed);
  expect(connected[5]).toBe(sibling);
  expect(connected.filter((id) => posters.includes(id))).toHaveLength(4);

  holdRepair = true;
  await bench.update(arrival, "Vellbirch received a brass heron instead.");
  await waitFor(
    "the changed intake to invalidate the old page",
    () => state.get(page)?.validity === "stale" || null,
    90_000,
  );
  expect(state.get(page)?.plain_text).toContain(claims.intake);
  await bench.harness.refreshSearchSnapshot();
  await waitForComplementaryEvidence(bench, packing.title);
  expect(ids((await ask("Recheck")).recall)).toEqual([seed]);
  expect((await detailed()).sort()).toEqual([seed, ...posters].sort());
}, 300_000);
