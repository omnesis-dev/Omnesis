// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  note,
  preserveCurrentOwner,
  ref,
  structuredData,
  waitFor,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();

const page = "canoe-freight";
const title = "Canoe freight handover";
const dispatch = "synthetic:dispatch";
const excluded = "synthetic:practice";
const request = email({
  externalId: "canoe-request",
  title: "FRT629 dispatch request",
  content: "The canoe trailer is booked provisionally for the east dock, pending assignment.",
  sourceId: dispatch,
  providerId: dispatch,
});
const kitAccount = "packet:equipment";
const checklist = email({
  sourceId: kitAccount,
  providerId: kitAccount,
  metadata: { extra: { threadId: "handover", stamp: "kit-request" } },
  externalId: "canoe-kit",
  title: "FRT629 equipment list",
  content:
    "At handover the paddles travel separately in the mesh bag. Should I zip the spare clasps into its pocket?",
});
const rehearsal = note({
  externalId: "practice-message",
  title: "FRT629 dispatch rehearsal",
  content: "Cancelled for the dry run. Leave the trailer in the gravel yard.",
  sourceId: excluded,
  providerId: excluded,
});
const changed = "Dispatch confirmed the west dock instead of the provisional east dock for FRT629.";
const claspAnswer = "The dispatcher agreed to pack the spare clasps in the zipped pocket.";
const placementAssessment = {
  status: "standalone",
  reason: "No other freight page in the library.",
};
const route = z.array(
  z.object({
    sourceId: z.string(),
    claimId: z.literal("dock"),
    reason: z.literal("open_question"),
  }),
);
const packing = (id: string) =>
  `<claim id="packing" refs="source:${id}">The paddles travel separately in the mesh bag.</claim>`;

const numberedKit = email({
  sourceId: kitAccount,
  providerId: kitAccount,
  externalId: checklist.externalId,
  title: "Equipment list EQ841",
  content: checklist.content,
});

const kitDeadline = "The equipment list EQ841 gives a clasp packing time of 16:15.";
const changedDeadline = "The equipment list EQ841 now gives a clasp packing time of 18:40.";
const datedKit = {
  ...numberedKit,
  content: "The paddles travel separately in the mesh bag. " + kitDeadline,
};
type Arrival = "initial" | "late" | "reference" | "replacement";
function kitFor(profile: Arrival) {
  return profile === "replacement" ? datedKit : profile === "reference" ? numberedKit : checklist;
}
function reasonFor(profile: Arrival) {
  return profile === "replacement"
    ? "subject_update"
    : profile === "reference"
      ? "open_question"
      : "linked_evidence";
}
function startCanoeBench(profile: Arrival = "initial") {
  const correction = profile === "replacement";
  const kitRequest = kitFor(profile);
  const revised = correction ? changedDeadline : claspAnswer;
  const packingClaim = correction
    ? kitDeadline
    : profile === "reference"
      ? "Should the spare clasps from equipment list EQ841 go in the zipped pocket?"
      : "Should the spare clasps go in the zipped pocket?";
  const originals = new Map<string, { id: string; version: string }>();
  // No source plan names a target. Only the engine can bring the page back
  // with a claim-level reason and the new original needed to revise it.
  const maintain = knowledgePuppet({
    maxRevisionConflictRetries: 1,
    plan(item, ctx, steps) {
      if (item.source) {
        originals.set(item.source.title, {
          id: item.source.id,
          version: item.source.sourceRevision ?? item.source.contentHash,
        });
        return { calls: [] };
      }
      if (item.id !== page || !item.node) return preserveCurrentOwner(item, ctx, steps);
      const list = call("knowledge_list", { kind: "wiki" });
      const review = { inputFingerprint: item.inputFingerprint, placementAssessment };
      const consent = z
        .array(z.object({ sourceId: z.string(), claimId: z.string(), reason: z.string() }))
        .safeParse(item.reconciliation)
        .data?.find((r) => r.claimId === "clasps" && r.reason === reasonFor(profile));
      if (consent && !item.node.markdown.includes(revised)) {
        const parent = originals.get(kitRequest.title)!.id;
        return {
          calls: [
            list,
            call("knowledge_reference", { ref: "source:" + parent }),
            call("knowledge_reference", { ref: "source:" + consent.sourceId }),
            call("knowledge_edit", {
              ...review,
              node: {
                id: page,
                edits: [
                  {
                    op: "replace_claim",
                    claimId: "clasps",
                    markdown: `<claim id="clasps" refs="source:${parent} source:${consent.sourceId}">${revised}</claim>`,
                  },
                ],
                claims: [
                  {
                    id: "clasps",
                    modality: "reported",
                    epistemicStatus: "asserted",
                    relations: {
                      ["source:" + parent]: correction ? "context" : "supports",
                      ["source:" + consent.sourceId]: "supports",
                    },
                  },
                ],
              },
            }),
          ],
        };
      }
      const reply = route.safeParse(item.reconciliation).data?.[0];
      if (!reply || item.node.markdown.includes(changed)) {
        return {
          calls: [
            list,
            call("knowledge_save", {
              ...review,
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
      }
      const prior = originals.get(request.title)!.id;
      const retried = steps.some((step) => step.name === "knowledge_edit");
      return {
        calls: [
          list,
          call("knowledge_reference", { ref: "source:" + prior }),
          call("knowledge_reference", { ref: "source:" + reply.sourceId }),
          call("knowledge_edit", {
            ...review,
            node: {
              id: page,
              // A conflicting explicit version must fail. Only after reacquiring
              // the frontier may the puppet rely on its fresh editing receipt.
              ...(retried ? {} : { expectedRevision: item.node.revision + 1 }),
              edits: [
                {
                  op: "replace_claim",
                  claimId: "dock",
                  markdown: `<claim id="dock" refs="source:${prior} source:${reply.sourceId}">${changed}</claim>`,
                },
              ],
            },
          }),
        ],
      };
    },
    organize(cohort) {
      const booking = originals.get(request.title)!;
      const kit = originals.get(kitRequest.title)!;
      if (![booking, kit].every((doc) => cohort.sourceIds.includes(doc.id))) return { calls: [] };
      return {
        calls: [
          call("fetch_many", { documents: cohort.sourceIds.map((documentId) => ({ documentId })) }),
          call("knowledge_list", { kind: "wiki" }),
          call("knowledge_candidates", {}),
          call("knowledge_propose_page", {
            title,
            identityKey: page,
            scope: "Trailer assignment and gear packing for canoe freight.",
            evidenceVersions: { [booking.id]: booking.version, [kit.id]: kit.version },
          }),
          call("knowledge_save", {
            candidateId: ref("knowledge_propose_page", "id"),
            creationAssessment: {
              reason: "The dispatch request and kit list describe one handover.",
              relatedPageIds: [],
            },
            node: {
              id: page,
              kind: "wiki",
              title,
              expectedRevision: 0,
              markdown: [
                `<claim id="dock" refs="source:${booking.id}">The east dock is provisional for FRT629, pending assignment.</claim>`,
                packing(kit.id),
                `<claim id="clasps" refs="source:${kit.id}">${packingClaim}</claim>`,
              ].join("\n\n"),
              claims: [
                {
                  id: "clasps",
                  modality: correction ? "observation" : "question",
                  epistemicStatus: correction ? "asserted" : "unsupported",
                  relations: { ["source:" + kit.id]: correction ? "supports" : "context" },
                },
              ],
              inputVersions: {
                ["source:" + booking.id]: booking.version,
                ["source:" + kit.id]: kit.version,
              },
            },
          }),
        ],
      };
    },
    organizationOutcome(cohort) {
      if (!cohort.sourceIds.includes(originals.get(request.title)!.id))
        return { outcome: "no_page", reasonCode: "insufficient_shared_context" };
      return {
        outcome: "organized",
        reasonCode: "new_context_published",
        targetIds: [page],
        targetVersions: { [page]: 1 },
      };
    },
  });

  return BrainBench.start({
    experimental: true,
    gatewayLogLevel: "info",
    labFeatures: { brain: true, tasks: false, watches: false },
    syncSources: false,
    entailment: "accept-all",
    decision: {
      policy: (request) =>
        Object.fromEntries(
          Object.entries(request.questions).map(([key, question]) => {
            if (question.type !== "score") throw new Error(`Unexpected decision ${key}`);
            const source = (request.state as { source?: { title?: string } }).source;
            const low = key === "discovery" && source?.title?.startsWith("Notice");
            return [
              key,
              {
                type: "score" as const,
                score: low ? 0 : question.criteria.length - 1,
                confidence: 1,
              },
            ];
          }),
        ),
    },
    brain: {
      excludedSources: [excluded],
      bootstrap: { enabled: false },
      workerConcurrency: 1,
      derivationBarrier: "0s",
      knowledge: { soonDelay: "1s", routineDelay: "5s" },
    },
    behaviors: {
      dynamic(ctx, steps) {
        const turn = maintain(ctx, steps);
        if (turn?.kind !== "tool" || turn.name !== "knowledge_discovery_complete") return turn;
        // A mistaken judgement cannot suppress a routed correction.
        const reply = originals.get("Notice FRT629");
        const latest = steps.findLast((s) => s.name === "knowledge_next_frontier");
        const joint = z
          .object({ organization: z.object({ sourceIds: z.array(z.string()) }) })
          .safeParse(structuredData(latest?.result)).data?.organization.sourceIds;
        const review =
          reply && turn.args.id === "source:" + reply.id
            ? "unchanged"
            : joint?.some((id) => turn.args.id === "source:" + id)
              ? "use"
              : "wait";
        return { ...turn, args: { ...turn.args, review } };
      },
    },
  });
}

async function publishReplyProfile(bench: BrainBench) {
  expect(
    await bench.harness.gatewayJson("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          {
            sourceType: "packet",
            profile: {
              documentTypes: ["email"],
              messageReply: {
                documentType: "email",
                messageIdPath: "extra.stamp",
                inReplyToPath: "extra.parent",
              },
            },
          },
        ],
      }),
    }),
  ).toMatchObject({ ok: true, count: 1 });
}

async function deliverConsent(bench: BrainBench, profile: "initial" | "late" = "initial") {
  if (profile === "initial") await publishReplyProfile(bench);
  const consent = email({
    externalId: "packing-response",
    sourceId: kitAccount,
    providerId: kitAccount,
    title: "Notice received",
    content: "Yes.",
    metadata: { extra: { threadId: "handover", stamp: "kit-response", parent: "kit-request" } },
  });
  await bench.push(consent);
  return bench.docId(consent.externalId);
}

async function checkConsentReview(
  bench: BrainBench,
  ack: string,
  phase: "interpretation" | "review",
  reason: ReturnType<typeof reasonFor> = "linked_evidence",
) {
  const runs = await bench.obs.runsForSource(ack);
  const reviews = await Promise.all(runs.map((run) => bench.obs.executedTools(run.id)));
  const relevant = reviews.filter((steps) =>
    steps.some((s) => s.tool === "knowledge_edit" && s.result?.kind === "structured"),
  );
  expect(relevant).toHaveLength(1);
  const review = relevant[0]!;
  expect(review).toContainEqual(
    expect.objectContaining({
      tool: "knowledge_discovery_complete",
      args: expect.objectContaining({
        id: "source:" + ack,
        phases: phase === "review" ? [] : expect.arrayContaining([phase]),
      }),
    }),
  );
  const frontiers = review
    .filter((s) => s.tool === "knowledge_next_frontier")
    .map((s) => s.result?.data?.items);
  expect(frontiers).toContainEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: page,
        reconciliation: expect.arrayContaining([{ sourceId: ack, claimId: "clasps", reason }]),
      }),
    ]),
  );
  expect(review.filter((s) => s.tool === "knowledge_reference").map((s) => s.args.ref)).toEqual(
    expect.arrayContaining([
      "source:" + (await bench.docId(checklist.externalId)),
      "source:" + ack,
    ]),
  );
}

function pageState(bench: BrainBench) {
  return bench.sql
    .prepare<[string], { revision: number; markdown: string }>(
      "SELECT revision,markdown FROM knowledge_nodes WHERE id=?",
    )
    .get(page)!;
}

describe("page first", () => {
  let bench: BrainBench;
  beforeAll(async () => {
    bench = await startCanoeBench();
    await bench.pushAll([request, rehearsal, checklist]);
    await bench.drainUntilQuiet();
    await waitFor(
      "a completed organization cohort",
      () =>
        bench.sql
          .prepare<[], { done: number }>(
            "SELECT 1 AS done FROM knowledge_organization_cohorts WHERE status='completed' LIMIT 1",
          )
          .get() ?? null,
      60_000,
    );
    await bench.drainUntilQuiet();
  }, 300_000);

  afterAll(async () => {
    await bench?.destroy();
  }, 60_000);

  it("publishes a chronological comparison with Tasks off and an excluded lookalike", async () => {
    const expected = [
      await bench.docId(request.externalId),
      await bench.docId(checklist.externalId),
    ].sort();
    const hidden = await bench.docId(rehearsal.externalId);
    const cohort = bench.sql
      .prepare<[], { runId: string; subject: string | null }>(
        `SELECT b.run_id AS runId, c.subject_loop_id AS subject FROM knowledge_organization_cohorts c
     JOIN knowledge_batches b ON b.id=c.batch_id WHERE c.status='completed'`,
      )
      .get()!;
    expect(cohort.subject).toBeNull();
    const steps = await bench.obs.executedTools(cohort.runId);
    const offer = steps.find((step) => step.tool === "knowledge_next_frontier")!.result?.data;
    const view = z
      .object({
        items: z.array(z.object({ source: z.object({ id: z.string() }) })),
        compareSources: z.array(z.array(z.string())),
        nextAction: z.string(),
        organization: z.object({
          sourceIds: z.array(z.string()),
          subject: z.undefined().optional(),
        }),
      })
      .parse(offer);
    expect(view.nextAction).toContain("knowledge_discovery_complete");
    expect(view.organization.sourceIds.sort()).toEqual(expected);
    expect(view.items.map((item) => item.source.id).sort()).toEqual(expected);
    expect(view.compareSources.map((ids) => ids.sort())).toEqual([expected]);
    for (const id of expected)
      expect(
        steps.find(
          (step) => step.tool === "knowledge_discovery_complete" && step.args.id === "source:" + id,
        )?.args.review,
      ).toBe("use");
    expect(JSON.stringify(steps)).not.toContain(hidden);
    expect(JSON.stringify(steps)).not.toContain("gravel yard");
    expect(await bench.obs.runsForSource(hidden)).toEqual([]);
    expect(
      steps.find((step) => step.tool === "knowledge_organization_complete")?.args,
    ).toMatchObject({ outcome: "organized", targetIds: [page] });
    expect(pageState(bench).markdown).toContain("pending assignment");
  }, 90_000);

  it("reopens the right claim before filtering, retries a conflict and stops routing after exclusion", async () => {
    const before = pageState(bench);
    async function notice(code: string, key: string, body: string) {
      const doc = email({ externalId: key, title: "Notice " + code, content: body });
      await bench.push(doc);
      const id = await bench.docId(key);
      await expect
        .poll(
          () =>
            bench.sql
              .prepare(
                "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id=? AND phase='interpretation'",
              )
              .get(id),
          { timeout: 90_000 },
        )
        .toBeDefined();
      await bench.drainUntilQuiet();
      return id;
    }
    const verdict = bench.sql.prepare<[string], { score: number }>(
      "SELECT score FROM knowledge_decisions WHERE purpose='discovery' AND node_id=?",
    );
    const targets = bench.sql.prepare<[string], { node_id: string }>(
      "SELECT node_id FROM knowledge_discovery_targets WHERE source_id=?",
    );
    const unrelated = await notice("FRT630", "other-trailer", "Confirmed for the west dock.");
    expect(verdict.get("source:" + unrelated)).toEqual({ score: 0 });
    expect(targets.all(unrelated)).toEqual([]);
    expect(pageState(bench)).toEqual(before);

    const answer = await notice("FRT629", "trailer-assigned", "Confirmed for the west dock.");
    expect(verdict.get("source:" + answer)).toBeUndefined();
    const run = await bench.obs.interpretationForSource(answer);
    const steps = await bench.obs.executedTools(run.id);
    expect(
      steps.find(
        (step) =>
          step.tool === "knowledge_discovery_complete" && step.args.id === "source:" + answer,
      )?.args,
    ).toMatchObject({ targets: [], review: "unchanged" });
    expect(readFileSync(bench.harness.getGatewayLogPath(), "utf8")).toContain(
      "Source review label=unchanged targets=0",
    );
    const edits = steps.filter((step) => step.tool === "knowledge_edit");
    expect(edits.map((step) => step.result?.code ?? step.result?.kind)).toEqual([
      "revision_conflict",
      "structured",
    ]);
    const retry = steps.slice(steps.indexOf(edits[0]!) + 1, steps.indexOf(edits[1]!));
    expect(
      retry.find((step) => step.tool === "knowledge_next_frontier")?.result?.data?.items,
    ).toContainEqual(
      expect.objectContaining({
        id: page,
        reconciliation: [{ sourceId: answer, claimId: "dock", reason: "open_question" }],
      }),
    );
    expect(retry.find((step) => step.tool === "knowledge_fetch")?.args).toMatchObject({
      id: page,
      editing: true,
    });
    const revised = pageState(bench);
    expect(revised.markdown).toContain(changed);
    expect(revised.markdown).toContain(packing(await bench.docId(checklist.externalId)));
    expect(revised.markdown).not.toContain("pending assignment");
    expect(
      bench.sql
        .prepare<[string], { id: string }>(
          "SELECT target_id AS id FROM knowledge_dependencies WHERE node_id=? AND claim_id='dock' AND target_kind='source' ORDER BY target_id",
        )
        .all(page)
        .map((row) => row.id),
    ).toEqual([answer, await bench.docId(request.externalId)].sort());
    expect(
      bench.sql
        .prepare("SELECT markdown FROM knowledge_revisions WHERE node_id=? AND revision=?")
        .get(page, before.revision),
    ).toEqual({ markdown: before.markdown });

    // The collector publishes a capability for records already present.
    // No edge declaration, subject, ticket or vocabulary links this reply.
    const reading = () =>
      bench.sql
        .prepare(
          "SELECT relation FROM knowledge_dependencies WHERE node_id=? AND claim_id='clasps' ORDER BY target_id",
        )
        .all(page);
    expect(reading()).toEqual([{ relation: "context" }]);
    const ack = await deliverConsent(bench);
    await expect.poll(() => pageState(bench).markdown, { timeout: 60_000 }).toContain(claspAnswer);
    await bench.drainUntilQuiet();
    // The exact reply bypasses screening during interpretation. Because
    // the puppet also requests organization, that later phase independently
    // scores this terse message low and keeps it out of another cohort.
    const phases = bench.sql.prepare<[string], { phase: string; status: string }>(
      "SELECT phase,status FROM knowledge_discovery_coverage WHERE subject_id=? ORDER BY phase",
    );
    await expect
      .poll(() => phases.all(ack), { timeout: 12_000 })
      .toEqual([
        { phase: "interpretation", status: "considered" },
        { phase: "organization", status: "gated" },
      ]);
    expect(verdict.get("source:" + ack)).toEqual({ score: 0 });
    await checkConsentReview(bench, ack, "interpretation");
    expect(reading()).toEqual([{ relation: "supports" }, { relation: "supports" }]);
    const confirmed = pageState(bench);
    expect(confirmed.markdown).toContain(changed);

    // Excluding one of two supporting accounts leaves history intact. A
    // subsequent permitted original still goes through normal discovery.
    await bench.patchConfig({ brain: { excludedSources: [excluded, dispatch] } });
    const blocked = await notice("FRT629", "trailer-withdrawn", "Cancelled.");
    expect(verdict.get("source:" + blocked)).toEqual({ score: 0 });
    expect(targets.all(blocked)).toEqual([]);
    expect(await bench.obs.runsForSource(blocked)).toEqual([]);
    expect(pageState(bench)).toEqual(confirmed);
  }, 360_000);
});

it.each(["initial", "late", "reference", "replacement"] as const)(
  "reopens a screened response after the request acquires a page (%s)",
  async (profile) => {
    // Dispatch can send a standalone confirmation on a different account.
    // The request arrived second but was written first.
    const unlinked = profile === "reference" || profile === "replacement";
    const kit = unlinked ? { ...kitFor(profile), at: Date.now() - 60_000 } : checklist;
    const bench = await startCanoeBench(profile);
    try {
      let ack: string;
      if (unlinked) {
        const answer = email({
          externalId: "equipment-approved",
          providerId: dispatch,
          sourceId: dispatch,
          title: "Notice equipment list EQ-841",
          content: profile === "replacement" ? "18:40." : "Agreed.",
        });
        await bench.push(answer);
        ack = await bench.docId(answer.externalId);
      } else {
        ack = await deliverConsent(bench, profile);
      }
      const coverage = bench.sql.prepare<[string], { status: string }>(
        "SELECT status FROM knowledge_discovery_coverage WHERE subject_id=? AND phase='organization'",
      );
      await expect.poll(() => coverage.get(ack)?.status, { timeout: 60_000 }).toBe("gated");
      await bench.drainUntilQuiet();
      expect(pageState(bench)).toBeUndefined();
      expect(await bench.obs.runsForSource(ack)).toEqual([]);
      await bench.pushAll([request, rehearsal, kit]);
      if (profile === "late") {
        await expect
          .poll(() => pageState(bench)?.markdown ?? "", { timeout: 90_000 })
          .toContain("Should the spare clasps");
        await bench.drainUntilQuiet();
        await expect
          .poll(
            () =>
              bench.sql.prepare("SELECT 1 FROM knowledge_cue_pending WHERE node_id=?").get(page),
            { timeout: 60_000 },
          )
          .toBeUndefined();
        expect(coverage.get(ack)?.status).toBe("gated");
        expect(pageState(bench).markdown).not.toContain(ack);
        // No new document or page revision follows this declaration.
        await publishReplyProfile(bench);
      }
      await expect
        .poll(() => pageState(bench)?.markdown ?? "", { timeout: 90_000 })
        .toContain(profile === "replacement" ? changedDeadline : claspAnswer);
      if (profile === "replacement") expect(pageState(bench).markdown).not.toContain("16:15");
      await bench.drainUntilQuiet();
      const first = bench.sql
        .prepare<[string], { markdown: string }>(
          "SELECT markdown FROM knowledge_revisions WHERE node_id=? AND revision=1",
        )
        .get(page);
      expect(first?.markdown).toContain(
        profile === "replacement" ? kitDeadline : "Should the spare clasps",
      );
      expect(first?.markdown).not.toContain(ack);
      // The two discovery phases already settled on the first arrival.
      // Organization admission schedules a review with no new phase to settle.
      await checkConsentReview(bench, ack, "review", reasonFor(profile));
      expect(pageState(bench).markdown).toContain("source:" + ack);
      const attempts = bench.sql
        .prepare<[string], { n: number }>(
          "SELECT COUNT(*) AS n FROM knowledge_discovery_targets WHERE source_id=? AND node_id='canoe-freight'",
        )
        .get(ack);
      expect(attempts?.n).toBe(1);
      if (profile === "late") {
        await publishReplyProfile(bench);
        await bench.drainUntilQuiet();
        expect(
          bench.sql
            .prepare("SELECT 1 FROM knowledge_checkpoints WHERE id=?")
            .get("knowledge:reply-profile:packet"),
        ).toBeUndefined();
        await checkConsentReview(bench, ack, "review");
      }
    } finally {
      await bench.destroy();
    }
  },
  300_000,
);
