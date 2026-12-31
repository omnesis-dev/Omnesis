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
import { loginPortal, portalJson, portalRequest } from "./mcp-oauth-helper.js";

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

const replacements = {
  replacement: {
    original: "The equipment list EQ841 gives a clasp packing time of 16:15.",
    obsolete: "16:15",
    update: "18:40.",
    revised: "The equipment list EQ841 now gives a clasp packing time of 18:40.",
  },
  capacity: {
    original: "The equipment list EQ841 specifies a bag capacity of 32 litres.",
    obsolete: "32 litres",
    update: "28 L.",
    revised: "The equipment list EQ841 now specifies a bag capacity of 28 litres.",
  },
};
const packingRule = "The equipment list EQ841 puts all spare clasps in the pocket.";
const packingLimit =
  "Only brass clasps go in the pocket. Put the other clasps in a separate pouch.";
type Arrival = "initial" | "late" | "reference" | "terms" | keyof typeof replacements;
function replacementFor(profile: Arrival) {
  return profile === "replacement" || profile === "capacity" ? replacements[profile] : undefined;
}
// One original can support more details than the ordinary citation
// shortlist holds. Only the last item is a question about that original.
const cargo = [
  "Rack one holds the red tandem.",
  "Rack two holds the green solo boat.",
  "The steering fin is in a canvas sleeve.",
  "The long painter is coiled under the front seat.",
  "Use the short painter for the second boat.",
  "The tow belt travels in the blue crate.",
  "There are three adult vests in the large sack.",
  "Each whistle is tied to a vest.",
  "The throw rope has an orange handle.",
  "Pack the rescue sling in the outside net.",
  "The chart tube belongs on the upper shelf.",
  "Store the deck compass in its padded sleeve.",
  "The repair tin contains two patches.",
  "The foot pump needs the narrow adaptor.",
  "Keep the deflated float bags flat.",
  "Wrap the kneeling mats around the centre yoke.",
  "Put the folding stands under the bottom rack.",
  "A pair of foam blocks covers the rear crossbar.",
  "Stow the ratchet straps in the grey bin.",
  "The trailer board has a detachable cable.",
  "The registration papers stay in the van.",
  "The loading ramp folds in half.",
  "Both trolley tyres were inflated before loading.",
  "The spare wheel is under the frame.",
];
function kitFor(profile: Arrival) {
  if (profile === "late")
    return { ...checklist, content: [checklist.content, ...cargo].join("\n") };
  if (profile === "terms")
    return {
      ...numberedKit,
      content: "The paddles travel separately in the mesh bag. " + packingRule,
    };
  const change = replacementFor(profile);
  if (change)
    return {
      ...numberedKit,
      content: "The paddles travel separately in the mesh bag. " + change.original,
    };
  return profile === "reference" ? numberedKit : checklist;
}
function reasonFor(profile: Arrival) {
  return replacementFor(profile)
    ? "subject_update"
    : profile === "reference"
      ? "open_question"
      : "linked_evidence";
}
function startCanoeBench(
  profile: Arrival = "initial",
  beforeEdit?: () => Promise<void> | undefined,
) {
  const correction = replacementFor(profile);
  const kitRequest = kitFor(profile);
  const revised = correction?.revised ?? claspAnswer;
  const packingClaim = correction
    ? correction.original
    : profile === "reference"
      ? "Should the spare clasps from equipment list EQ841 go in the zipped pocket?"
      : "Should the spare clasps go in the zipped pocket?";
  const originals = new Map<string, { id: string; version: string }>();
  let compare: [string, string] | undefined;
  // No source plan names a target. Only the engine can bring the page back
  // with a claim-level reason and the new original needed to revise it.
  const maintain = knowledgePuppet({
    maxRevisionConflictRetries: 1,
    plan(item, ctx, steps) {
      if (item.source) {
        if (profile === "terms" && item.source.title === kitRequest.title) {
          const found = z
            .object({ ref: z.tuple([z.string(), z.string()]) })
            .safeParse(item.possibleUpdate);
          if (found.success && found.data.ref[0] === "source:" + item.source.id)
            compare = found.data.ref;
        }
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
      // Only a comparison that actually reached the puppet can add
      // the second source. The hint has no dependency receipts.
      const update = compare?.[1];
      const fact = !!correction || profile === "terms";
      return {
        calls: [
          call("fetch_many", { documents: cohort.sourceIds.map((documentId) => ({ documentId })) }),
          call("knowledge_list", { kind: "wiki" }),
          call("knowledge_candidates", {}),
          ...(compare ? [call("knowledge_reference", { ref: compare })] : []),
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
                ...(profile === "late"
                  ? cargo.map(
                      (text, i) => `<claim id="cargo-${i}" refs="source:${kit.id}">${text}</claim>`,
                    )
                  : []),
                packing(kit.id),
                update
                  ? `<claim id="clasps" refs="source:${kit.id} ${update}">${packingLimit}</claim>`
                  : `<claim id="clasps" refs="source:${kit.id}">${profile === "terms" ? packingRule : packingClaim}</claim>`,
              ].join("\n\n"),
              claims: [
                {
                  id: "clasps",
                  modality: fact ? "observation" : "question",
                  epistemicStatus: fact ? "asserted" : "unsupported",
                  relations: update
                    ? { ["source:" + kit.id]: "context", [update]: "supports" }
                    : { ["source:" + kit.id]: fact ? "supports" : "context" },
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
      beforeReply(_id, turn) {
        return turn.kind === "tool" && turn.name === "knowledge_edit" ? beforeEdit?.() : undefined;
      },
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

function dispatchNotice(externalId: string, body: string) {
  const title = "Notice equipment list EQ-841";
  return email({
    externalId,
    providerId: dispatch,
    sourceId: dispatch,
    title,
    content: [
      "# " + title,
      "",
      "**From:** Paddle desk <desk@example.org>",
      "**To:** Handover <transfer@example.org>",
      "**Subject:** " + title,
      "",
      "---",
      "",
      body,
    ].join("\n"),
    metadata: { extra: { stamp: externalId } },
  });
}
async function publishReplyProfile(bench: BrainBench, sourceType = "packet") {
  expect(
    await bench.harness.gatewayJson("/admin/source-document-profiles", {
      method: "POST",
      body: JSON.stringify({
        entries: [
          {
            sourceType,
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
  phase: "interpretation" | "organization",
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
        phases: phase === "organization" ? [phase] : expect.arrayContaining([phase]),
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

async function openInspection(bench: BrainBench) {
  const { gatewayUrl } = bench.harness;
  const portal = await loginPortal(bench.harness);
  const path = "/admin/brain/inspection/";
  // These reads require the portal's synchronizer token even on GET.
  async function get(resource: string, status = 200): Promise<unknown> {
    const response = await fetch(gatewayUrl + path + resource, {
      headers: { Cookie: portal.cookie, "X-Omnesis-CSRF": portal.csrfToken },
    });
    expect(response.status, resource).toBe(status);
    if (response.ok) expect(response.headers.get("Cache-Control")).toContain("no-store");
    return response.json();
  }
  return {
    index: (body: Record<string, string>) =>
      portalJson(gatewayUrl, portal, path + "question-index", body),
    record: (id: string) =>
      portalRequest(gatewayUrl, portal, "POST", path + "record-inspection", { id }),
    checks: (status = 200) => get(page + "/answer-checks", status),
    review: () => get("review-preview"),
  };
}

describe("page first", () => {
  let bench: BrainBench;
  let editBarrier: Promise<void> | undefined;
  beforeAll(async () => {
    bench = await startCanoeBench("initial", () => editBarrier);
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
    const inspect = await openInspection(bench);
    // The owner can find a page by its ticket even if the open question
    // refers to another original and never mentions that ticket.
    await expect
      .poll(() => inspect.index({ view: "questions", q: "FRT-629" }), { timeout: 60_000 })
      .toMatchObject({
        items: [
          {
            id: page,
            revision: before.revision,
            state: "indexed",
            matched: ["frt629"],
            questions: [{ claimId: "clasps", cues: expect.arrayContaining(["clasps"]) }],
            leads: [],
          },
        ],
      });
    expect(await inspect.checks()).toMatchObject({
      revision: before.revision,
      hasOpenQuestions: true,
      checks: expect.arrayContaining([{ claimId: "clasps", result: "open_question" }]),
    });
    expect(await inspect.review()).toMatchObject({
      root: { candidates: [{ id: page, title, kind: "wiki", revision: before.revision }] },
      noticing: { repeatSuppression: "unknown" },
    });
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
    // Pause only the puppet's edit. Routing, inspection and verification
    // still run in the gateway. A possible reply cannot settle the question.
    const release = Promise.withResolvers<void>();
    editBarrier = release.promise;
    let ack: string;
    try {
      ack = await deliverConsent(bench);
      await expect
        .poll(() => inspect.index({ id: page, view: "leads" }), { timeout: 60_000 })
        .toMatchObject({
          items: [
            {
              revision: revised.revision,
              leads: expect.arrayContaining([
                expect.objectContaining({
                  sourceId: ack,
                  claimId: "clasps",
                  reason: "linked_evidence",
                  disposition: null,
                  resultRevision: null,
                }),
              ]),
            },
          ],
        });
      expect(await inspect.record(ack)).toMatchObject({
        status: 200,
        body: {
          id: ack,
          targets: [
            {
              id: page,
              routes: [{ claimId: "clasps", reason: "linked_evidence", disposition: null }],
            },
          ],
        },
      });
      expect(await inspect.checks()).toMatchObject({
        revision: revised.revision,
        checks: expect.arrayContaining([
          { claimId: "clasps", result: "open_question", reason: "linked_evidence", sourceId: ack },
        ]),
      });
    } finally {
      editBarrier = undefined;
      release.resolve();
    }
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
    await expect
      .poll(() => inspect.index({ id: page, view: "leads", q: "clasps" }), { timeout: 60_000 })
      .toMatchObject({
        items: [
          {
            revision: confirmed.revision,
            questions: [],
            assertions: expect.arrayContaining([
              expect.objectContaining({ claimId: "clasps", text: claspAnswer }),
            ]),
            leads: expect.arrayContaining([
              expect.objectContaining({
                claimId: "clasps",
                sourceId: ack,
                reason: "linked_evidence",
                disposition: "revise",
                basis: "source_cited",
                resultRevision: confirmed.revision,
              }),
            ]),
          },
        ],
      });
    expect(await inspect.record(ack)).toMatchObject({
      status: 200,
      body: {
        coverage: expect.arrayContaining([
          expect.objectContaining({ phase: "interpretation", status: "considered" }),
          expect.objectContaining({ phase: "organization", status: "gated" }),
        ]),
        targets: [
          {
            id: page,
            routes: [
              { claimId: "clasps", disposition: "revise", resultRevision: confirmed.revision },
            ],
          },
        ],
      },
    });
    expect(await inspect.index({ view: "questions" })).toMatchObject({ items: [] });
    expect(await inspect.checks()).toMatchObject({
      revision: confirmed.revision,
      hasOpenQuestions: false,
      checks: expect.arrayContaining([{ claimId: "clasps", result: "qualified" }]),
    });
    expect(await inspect.review()).toMatchObject({
      root: { candidates: [{ id: page, revision: confirmed.revision, recentChange: true }] },
      routing: { reviewPending: false },
    });

    // Excluding one of two supporting accounts leaves history intact. A
    // subsequent permitted original still goes through normal discovery.
    await bench.patchConfig({ brain: { excludedSources: [excluded, dispatch] } });
    expect(await inspect.index({ id: page })).toMatchObject({ items: [] });
    expect(await inspect.record(await bench.docId(request.externalId))).toMatchObject({
      status: 404,
    });
    expect(await inspect.record(answer)).toMatchObject({ status: 200, body: { targets: [] } });
    expect(await inspect.record(ack)).toMatchObject({ status: 200, body: { targets: [] } });
    await inspect.checks(404);
    expect(await inspect.review()).toMatchObject({ root: { candidates: [] } });
    const blocked = await notice("FRT629", "trailer-withdrawn", "Cancelled.");
    expect(verdict.get("source:" + blocked)).toEqual({ score: 0 });
    expect(targets.all(blocked)).toEqual([]);
    expect(await bench.obs.runsForSource(blocked)).toEqual([]);
    expect(pageState(bench)).toEqual(confirmed);
  }, 360_000);
});

it.each(["initial", "late", "reference", "replacement", "capacity"] as const)(
  "reopens a screened response after the request acquires a page (%s)",
  async (profile) => {
    // Dispatch can send a standalone confirmation on a different account.
    // The request arrived second but was written first.
    const correction = replacementFor(profile);
    const unlinked = profile !== "late" && profile !== "initial";
    const kit = unlinked ? { ...kitFor(profile), at: Date.now() - 60_000 } : kitFor(profile);
    const bench = await startCanoeBench(profile);
    try {
      let ack: string;
      if (unlinked) {
        await publishReplyProfile(bench, "synthetic");
        const answer = dispatchNotice("equipment-approved", correction?.update ?? "Agreed.");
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
        expect(
          bench.sql
            .prepare(
              "SELECT relation, COUNT(*) AS n FROM knowledge_dependencies WHERE node_id=? AND target_kind='source' AND target_id=? GROUP BY relation ORDER BY relation",
            )
            .all(page, await bench.docId(checklist.externalId)),
        ).toEqual([
          { relation: "context", n: 1 },
          { relation: "supports", n: 25 },
        ]);
        // No new document or page revision follows this declaration.
        await publishReplyProfile(bench);
      }
      await expect
        .poll(() => pageState(bench)?.markdown ?? "", { timeout: 90_000 })
        .toContain(correction?.revised ?? claspAnswer);
      if (correction) expect(pageState(bench).markdown).not.toContain(correction.obsolete);
      await bench.drainUntilQuiet();
      const first = bench.sql
        .prepare<[string], { markdown: string }>(
          "SELECT markdown FROM knowledge_revisions WHERE node_id=? AND revision=1",
        )
        .get(page);
      expect(first?.markdown).toContain(correction?.original ?? "Should the spare clasps");
      expect(first?.markdown).not.toContain(ack);
      // The due organization phase remains open until this review settles.
      // Interpretation is still covered by the first arrival.
      await checkConsentReview(bench, ack, "organization", reasonFor(profile));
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
        await checkConsentReview(bench, ack, "organization");
      }
    } finally {
      await bench.destroy();
    }
  },
  300_000,
);

it("compares a gated qualification at the first paid reading without creating another review", async () => {
  const bench = await startCanoeBench("terms");
  try {
    await publishReplyProfile(bench, "synthetic");
    const message = dispatchNotice("packing-exception", packingLimit);
    await bench.push(message);
    const update = await bench.docId(message.externalId);
    const coverage = () =>
      bench.sql
        .prepare(
          "SELECT status FROM knowledge_discovery_coverage WHERE subject_id=? AND phase='organization'",
        )
        .get(update);
    await expect.poll(coverage, { timeout: 60000 }).toEqual({ status: "gated" });
    await bench.drainUntilQuiet();
    expect(await bench.obs.runsForSource(update)).toEqual([]);
    const kit = { ...kitFor("terms"), at: Date.now() - 60000 };
    await bench.pushAll([request, rehearsal, kit]);
    await expect
      .poll(() => pageState(bench)?.markdown ?? "", { timeout: 90000 })
      .toContain(packingLimit);
    await bench.drainUntilQuiet();
    const parent = await bench.docId(kit.externalId);
    const refs = ["source:" + parent, "source:" + update];
    const first = bench.sql
      .prepare<[string], { markdown: string }>(
        "SELECT markdown FROM knowledge_revisions WHERE node_id=? AND revision=1",
      )
      .get(page);
    expect(first?.markdown).toContain(packingLimit);
    expect(first?.markdown).not.toContain(packingRule);
    const cohort = bench.sql
      .prepare<[], { runId: string }>(
        `SELECT b.run_id AS runId FROM knowledge_organization_cohorts c JOIN knowledge_batches b ON b.id=c.batch_id WHERE c.status='completed'`,
      )
      .get()!;
    const steps = await bench.obs.executedTools(cohort.runId);
    expect(
      steps.filter((s) => s.tool === "knowledge_reference").map((s) => s.args.ref),
    ).toContainEqual(refs);
    const links = bench.sql
      .prepare(
        "SELECT target_id AS id, relation FROM knowledge_dependencies WHERE node_id=? AND claim_id='clasps'",
      )
      .all(page);
    expect(links).toHaveLength(2);
    expect(links).toContainEqual({ id: parent, relation: "context" });
    expect(links).toContainEqual({ id: update, relation: "supports" });
    expect(coverage()).toEqual({ status: "gated" });
    expect(
      bench.sql.prepare("SELECT 1 FROM knowledge_discovery_targets WHERE source_id=?").get(update),
    ).toBeUndefined();
  } finally {
    await bench.destroy();
  }
}, 300_000);
