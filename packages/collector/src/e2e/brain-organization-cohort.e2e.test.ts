// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  preserveCurrentOwner,
  waitFor,
  urgencyOnlyDecisionPolicy,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";
import { structuredData, type PuppetBehaviors } from "./brain-bench/puppet-plan.js";

compressCognitionCadences();
const documents = [
  email({
    externalId: "joint-studio-location",
    title: "Studio arrangement",
    content: "The ceramics workshop uses the community studio.",
  }),
  email({
    externalId: "joint-studio-supply",
    title: "Studio supplies",
    content: "The community studio supplies the clay for the ceramics workshop.",
  }),
];
const versions: Record<string, string> = {};
const wikiId = "wiki_fixture_studio_arrangement";
let bench: BrainBench;
let initialCohortId: string | undefined;
let interruptedRun: string | undefined;
let pausedSuccessor: string | undefined;
const selectionTime = Promise.withResolvers<void>();
let groupedRun: string | undefined;
const grouped = z.object({
  organization: z.object({ id: z.string(), readyToComplete: z.literal(false) }),
  items: z
    .array(
      z.object({
        id: z.string().startsWith("source:"),
        inputFingerprint: z.string().min(1),
        sourceRead: z.object({ status: z.literal("complete"), omitFingerprint: z.literal(true) }),
      }),
    )
    .length(2),
});
function interruptBeforeOrganizationCompletion(
  maintain: NonNullable<PuppetBehaviors["dynamic"]>,
): NonNullable<PuppetBehaviors["dynamic"]> {
  return (ctx, steps) => {
    // The second cohort uses one tool round for the two independent
    // source decisions. It must still receive a separate joint decision.
    const last = steps.at(-1);
    if (initialCohortId && last?.name === "knowledge_next_frontier" && !groupedRun) {
      const pair = grouped.safeParse(structuredData(last.result));
      if (pair.success && pair.data.organization.id !== initialCohortId) {
        groupedRun = ctx.runId;
        return {
          kind: "tool",
          name: "knowledge_discovery_complete",
          args: {
            id: pair.data.items[0]!.id,
            inputFingerprint: pair.data.items[0]!.inputFingerprint,
            targets: [],
            review: "unchanged",
            phases: [],
            additionalReviews: [{ id: pair.data.items[1]!.id, review: "unrelated" }],
          },
        };
      }
    }
    if (
      groupedRun &&
      groupedRun === ctx.runId &&
      last?.name === "knowledge_discovery_complete" &&
      last.args?.additionalReviews
    )
      return { kind: "tool", name: "knowledge_next_frontier", args: {} };
    const next = maintain(ctx, steps);
    const frontier = steps.findLast((step) => step.name === "knowledge_next_frontier");
    const ready =
      frontier &&
      z
        .object({ organization: z.object({ readyToComplete: z.literal(true) }) })
        .safeParse(structuredData(frontier.result)).success;
    if (!interruptedRun && ready) {
      interruptedRun = ctx.runId;
      return { kind: "final", text: "Preserve the pending joint disposition for the next turn." };
    }
    if (ready && !pausedSuccessor && ctx.runId !== interruptedRun && steps.length === 1) {
      pausedSuccessor = ctx.runId;
      return { kind: "final", text: "Leave the joint decision pending." };
    }
    return next;
  };
}
beforeAll(async () => {
  bench = await BrainBench.start({
    // Work without an urgency verdict waits at routine priority; these
    // changes are judged soon so they are processed within the test.
    decision: { policy: urgencyOnlyDecisionPolicy() },
    experimental: true,
    // Park the read-only retry through restart. The partial-progress
    // handoff itself must not require a clock advance.
    clock: "virtual",
    syncSources: false,
    entailment: "accept-all",
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      knowledge: { soonDelay: "0s", routineDelay: "6h" },
    },
    behaviors: {
      // The initial scan can also succeed before the polling test sees
      // both inputs. Let the read-only successor settle only after the
      // selection clock has moved, so we cannot jump over its retry.
      beforeReply: (id, turn) =>
        id === pausedSuccessor && turn.kind === "final" ? selectionTime.promise : undefined,
      dynamic: interruptBeforeOrganizationCompletion(
        knowledgePuppet({
          plan(item, ctx, steps) {
            if (item.source) {
              versions[item.source.id] = item.source.sourceRevision ?? item.source.contentHash;
              return { calls: [] };
            }
            if (item.node?.id === wikiId)
              return {
                calls: [
                  call("knowledge_list", { kind: "wiki" }),
                  call("knowledge_save", {
                    inputFingerprint: item.inputFingerprint,
                    reviewedClaimIds: item.pendingClaimIds,
                    placementAssessment: {
                      status: "standalone",
                      reason:
                        "The workshop location and supplies form one reference page without a broader project page in this library.",
                    },
                    node: {
                      id: wikiId,
                      kind: "wiki",
                      title: item.node.title,
                      markdown: item.node.markdown,
                      expectedRevision: item.node.revision,
                      inputVersions: item.inputVersions,
                    },
                  }),
                ],
              };
            return preserveCurrentOwner(item, ctx, steps);
          },
          organize(cohort, _ctx, steps) {
            expect(cohort.sourceIds).toHaveLength(2);
            initialCohortId ??= cohort.id;
            if (cohort.id !== initialCohortId) return { calls: [] };
            const candidate = steps.find((step) => step.name === "knowledge_propose_page");
            const candidateId = candidate
              ? z.object({ id: z.string() }).parse(structuredData(candidate.result)).id
              : undefined;
            const refs = cohort.sourceIds.map((id) => `source:${id}`);
            return {
              calls: [
                call("fetch_many", {
                  documents: cohort.sourceIds.map((documentId) => ({ documentId })),
                }),
                call("knowledge_list", { kind: "wiki", limit: 20 }),
                call("knowledge_candidates", {}),
                call("knowledge_propose_page", {
                  identityKey: "fixture:studio-arrangement",
                  title: "Ceramics workshop arrangement",
                  scope: "The established location and supplies for the ceramics workshop.",
                  evidenceVersions: Object.fromEntries(
                    cohort.sourceIds.map((id) => [id, versions[id]!]),
                  ),
                }),
                ...(candidateId
                  ? [
                      call("knowledge_save", {
                        candidateId,
                        creationAssessment: {
                          reason:
                            "Location and supplied materials jointly define the workshop arrangement; the inspected library has no existing page for this scope.",
                          relatedPageIds: [],
                        },
                        node: {
                          id: wikiId,
                          kind: "wiki",
                          title: "Ceramics workshop arrangement",
                          markdown: `<claim id="arrangement" refs="${refs.join(" ")}">The ceramics workshop uses the community studio, which supplies the clay.</claim>`,
                          expectedRevision: 0,
                          inputVersions: Object.fromEntries(
                            cohort.sourceIds.map((id) => [`source:${id}`, versions[id]!]),
                          ),
                        },
                      }),
                    ]
                  : []),
              ],
            };
          },
          organizationOutcome(cohort) {
            if (cohort.id !== initialCohortId)
              return { outcome: "no_page", reasonCode: "insufficient_shared_context" };
            return {
              outcome: "organized",
              reasonCode: "new_context_published",
              targetIds: [wikiId],
              targetVersions: { [wikiId]: 1 },
            };
          },
        }),
      ),
    },
  });
}, 300_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);
// Selection can legitimately run before interpretation finishes and defer
// the next scan for one virtual minute. Cross that boundary only after
// both inputs have actually been interpreted and their source work settled.
async function offerPair(pair: typeof documents) {
  await bench.pushAll(pair);
  const ids = await Promise.all(pair.map((doc) => bench.docId(doc.externalId)));
  const considered = bench.sql.prepare<[string], { covered: number }>(`
    SELECT COUNT(DISTINCT subject_id) AS covered FROM knowledge_discovery_coverage c
    WHERE subject_id IN (SELECT value FROM json_each(?)) AND phase='interpretation' AND status='considered'
    AND NOT EXISTS(SELECT 1 FROM knowledge_work w WHERE w.subject_id=c.subject_id
      AND w.subject_kind='source' AND w.reason='change' AND w.status IN ('pending','batched'))
  `);
  await waitFor(
    "both source interpretations",
    () => (considered.get(JSON.stringify(ids))?.covered === ids.length ? true : null),
    60_000,
  );
  return bench.clock.advance(2 * 60_000);
}
it("jointly organizes already-considered disjoint sources into grounded wiki context", async () => {
  const now = await offerPair(documents).finally(() => selectionTime.resolve());
  const waiting = bench.sql.prepare<
    [string, number],
    { batchId: string; runId: string; due: number }
  >(
    `SELECT c.batch_id AS batchId,b.run_id AS runId,r.next_attempt_at AS due
     FROM knowledge_organization_cohorts c JOIN knowledge_batches b ON b.id=c.batch_id
     JOIN cognition_runs r ON r.id=b.run_id
     WHERE c.id=? AND c.status='pending' AND r.status='pending'
       AND r.attempts=1 AND r.last_error IS NOT NULL AND r.next_attempt_at>?`,
  );
  const pending = await waitFor(
    "joint review retained on the read-only successor",
    () => (initialCohortId ? (waiting.get(initialCohortId, now) ?? null) : null),
    90_000,
  );
  expect(pending.runId).toBe(pausedSuccessor);
  expect(pending.runId).not.toBe(interruptedRun);
  expect(bench.runPayload(interruptedRun!)).toMatchObject({
    continuedByRunId: pending.runId,
    handoffReason: "partial_progress",
    batchId: pending.batchId,
  });
  expect(bench.runPayload(pending.runId)).toMatchObject({
    continuedFromRunId: interruptedRun,
    batchId: pending.batchId,
  });
  const initial = await bench.obs.executedTools(interruptedRun!);
  expect(initial.filter((step) => step.tool === "knowledge_discovery_complete")).toHaveLength(2);
  expect(
    initial.some(
      (step) => step.tool === "knowledge_organization_complete" || step.result?.kind === "error",
    ),
  ).toBe(false);
  expect((await bench.obs.executedTools(pending.runId, 1)).map((step) => step.tool)).toEqual([
    "knowledge_next_frontier",
  ]);
  await bench.restartGateway();
  await bench.clock.set(pending.due);
  await waitFor(
    "joint organization disposition",
    () =>
      bench.sql
        .prepare("SELECT 1 FROM knowledge_organization_cohorts WHERE status='completed' LIMIT 1")
        .get() ?? null,
    90_000,
  );
  await bench.drainUntilQuiet();
  const cohort = bench.sql
    .prepare<[], { batchId: string; outcome: string }>(
      "SELECT batch_id AS batchId,outcome_json AS outcome FROM knowledge_organization_cohorts WHERE status='completed'",
    )
    .get()!;
  expect(JSON.parse(cohort.outcome)).toMatchObject({ outcome: "organized", targetIds: [wikiId] });
  const members = bench.sql.prepare("SELECT source_id FROM knowledge_organization_members").all();
  expect(members).toHaveLength(2);
  const page = await bench.harness.gatewayJson<{
    kind: string;
    claims: Array<{ verification: string }>;
  }>(`/admin/brain/knowledge/${wikiId}`);
  expect(page.kind).toBe("wiki");
  expect(page.claims).toEqual([expect.objectContaining({ verification: "verified" })]);
  const run = bench.sql
    .prepare<[string], { runId: string }>(
      "SELECT run_id AS runId FROM knowledge_batches WHERE id=?",
    )
    .get(cohort.batchId)!;
  expect(cohort.batchId).toBe(pending.batchId);
  expect(run.runId).toBe(pending.runId);
  const resumed = bench.sql
    .prepare("SELECT attempts,status FROM cognition_runs WHERE id=?")
    .get(run.runId);
  expect(resumed).toMatchObject({ status: "completed", attempts: 2 });
  const tools = await bench.obs.executedTools(run.runId);
  expect(tools.filter((step) => step.tool === "knowledge_discovery_complete")).toHaveLength(0);
  expect(tools.filter((step) => step.tool === "knowledge_organization_complete")).toHaveLength(1);
  expect(tools.some((step) => step.result?.kind === "error")).toBe(false);

  // A fresh pair gets its first joint review without the six-hour repeat gap.
  await offerPair([
    email({
      externalId: "joint-new-library",
      title: "Library notice",
      content: "The library has added a map cabinet.",
    }),
    email({
      externalId: "joint-new-pottery",
      title: "Pottery notice",
      content: "The pottery fair has a new display stand.",
    }),
  ]);
  await waitFor(
    "next initial organization disposition",
    () =>
      bench.sql
        .prepare(
          "SELECT 1 FROM knowledge_organization_cohorts WHERE status='completed' AND id!=? LIMIT 1",
        )
        .get(initialCohortId!) ?? null,
    90_000,
  );
  await bench.drainUntilQuiet();
  const cohorts = bench.sql
    .prepare<[], { createdAt: number; outcome: string }>(
      "SELECT created_at AS createdAt,outcome_json AS outcome FROM knowledge_organization_cohorts ORDER BY created_at",
    )
    .all();
  expect(cohorts).toHaveLength(2);
  expect(groupedRun).toBeDefined();
  const groupedSteps = await bench.obs.executedTools(groupedRun!);
  const reviews = groupedSteps.filter((step) => step.tool === "knowledge_discovery_complete");
  expect(reviews).toHaveLength(1);
  expect(reviews[0]!.result).toMatchObject({
    kind: "structured",
    data: {
      reviews: [
        { settled: true, jointDecisionPending: true, targetsRequested: 0 },
        { settled: true, jointDecisionPending: true, targetsRequested: 0 },
      ],
    },
  });
  expect(groupedSteps.some((step) => step.tool === "knowledge_organization_complete")).toBe(true);
  expect(groupedSteps.some((step) => step.result?.kind === "error")).toBe(false);
  for (const key of ["joint-new-library", "joint-new-pottery"]) {
    const runs = await bench.obs.runsForSource(await bench.docId(key));
    expect(runs.some((r) => r.id === groupedRun)).toBe(true);
  }
  expect(cohorts[1]!.createdAt - cohorts[0]!.createdAt).toBeLessThan(6 * 60 * 60 * 1000);
  expect(JSON.parse(cohorts[1]!.outcome)).toMatchObject({ outcome: "no_page" });
  expect(
    bench.sql.prepare("SELECT COUNT(*) AS n FROM knowledge_nodes WHERE kind='wiki'").get(),
  ).toEqual({ n: 1 });
}, 300_000);
