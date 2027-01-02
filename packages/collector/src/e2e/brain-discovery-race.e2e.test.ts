// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import {
  knowledgeSourceGeneration,
  readKnowledgeSourceRevision,
} from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { saveKnowledgeNode } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  preserveCurrentOwner,
  seedHistory,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();
let bench: BrainBench;
afterEach(async () => {
  await bench?.destroy();
}, 60_000);

async function verifyReply(timing: "worth verdict" | "source review", edited = false) {
  const page = "ceramics-workshop";
  const prior = "kiln-request";
  const proposal = "The ceramics workshop booking HLC482 is pending.";
  const answer = "The ceramics workshop booking HLC482 is confirmed.";
  const title = "Notice HLC482";
  // The page published mid-review already cites more than one input page.
  const editions = Array.from({ length: timing === "source review" ? 32 : 0 }, (_, i) => ({
    id: "glaze-" + i,
    text: `Glaze sample ${i} has a matte finish.`,
  }));
  const samples = editions.map(
    ({ id, text }) => `<claim id="${id}" refs="source:${id}">${text}</claim>`,
  );
  let review: { runId: string; attempt: number; unchanged?: number; sources: string[] } | undefined;
  let judgments = 0;
  let publications = 0;
  function publish() {
    publications++;
    bench.withWriteHandle((db) => {
      saveKnowledgeNode(
        db,
        {
          id: page,
          kind: "wiki",
          title: "Ceramics workshop",
          expectedRevision: 0,
          markdown: [
            `<claim id="booking" refs="source:${prior}">${proposal}</claim>`,
            ...samples,
          ].join("\n"),
          inputVersions: Object.fromEntries(
            [prior, ...editions.map(({ id }) => id)].map((id) => [
              "source:" + id,
              readKnowledgeSourceRevision(db, id)!,
            ]),
          ),
        },
        Date.now(),
      );
      publishKnowledgeCues(db, prepareKnowledgeCues(db));
    });
  }
  bench = await BrainBench.start({
    experimental: true,
    syncSources: false,
    labFeatures: { brain: true, tasks: false, watches: false },
    entailment: "accept-all",
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      workerConcurrency: 1,
      knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierChars: 4096 },
    },
    decision: {
      policy: (request) =>
        Object.fromEntries(
          Object.entries(request.questions).map(([key, question]) => {
            if (question.type !== "score") throw new Error(`Unexpected decision ${key}`);
            const match =
              key === "discovery" &&
              (request.state as { source?: { title?: string } }).source?.title === title;
            const low = match && timing === "worth verdict";
            if (match && ++judgments === 1 && low) {
              // Force a concurrent save *and* publication between the matching
              // read and gate commit. Checking just the empty queue would fail.
              publish();
            }
            return [key, { type: "score" as const, score: low ? 0 : question.criteria.length - 1 }];
          }),
        ),
    },
    behaviors: {
      dynamic: knowledgePuppet({
        plan(item, context, steps) {
          // Discovery itself never nominates a target.
          if (item.source) {
            // The agent already received this source before the page existed.
            // A normal positive verdict must not let completion forget it.
            if (timing === "source review" && item.source.title === title && publications === 0)
              publish();
            return { calls: [] };
          }
          if (item.id !== page || !item.node) return preserveCurrentOwner(item, context, steps);
          const lead = z
            .array(z.object({ sourceId: z.string(), claimId: z.literal("booking") }))
            .parse(item.reconciliation)[0]!;
          let reply = "source:" + lead.sourceId;
          if (editions.length) {
            const sources = Object.keys(item.inputReview?.remaining ?? {}).filter((key) =>
              key.startsWith("source:"),
            );
            review = {
              runId: context.runId,
              attempt: context.attempt,
              unchanged: item.inputReview?.unchangedSources,
              sources,
            };
            if (sources.length === 1) reply = sources[0]!;
          }
          return {
            calls: [
              call("knowledge_list", { kind: "wiki" }),
              call("knowledge_reference", { ref: "source:" + prior }),
              call("knowledge_reference", { ref: reply }),
              call("knowledge_edit", {
                inputFingerprint: item.inputFingerprint,
                placementAssessment: { status: "standalone", reason: "Only workshop page." },
                node: {
                  id: page,
                  expectedRevision: item.node.revision,
                  edits: [
                    {
                      op: "replace_claim",
                      claimId: "booking",
                      markdown: `<claim id="booking" refs="source:${prior} source:${lead.sourceId}">${answer}</claim>`,
                    },
                  ],
                },
              }),
            ],
          };
        },
      }),
    },
  });
  seedHistory(bench, {
    id: prior,
    at: Date.now() - 60_000,
    sourceId: "synthetic:studio@example.com",
    title: "Workshop request",
    content: proposal,
  });
  for (const { id, text } of editions)
    seedHistory(bench, {
      id,
      at: Date.now() - 120_000,
      sourceId: "synthetic:studio@example.com",
      title: "Sample " + id,
      content: text,
    });
  // A replacement must be routed at its current generation even when
  // this document has already settled as an unrelated arrival.
  let previous: string | undefined;
  if (edited) {
    [previous] = await bench.pushAndSettle([
      email({
        externalId: "kiln-reply",
        title: "Practice sheet",
        content: "Bring a pencil on Thursday.",
      }),
    ]);
    expect(previous).toBeTruthy();
  }
  await bench.push(email({ externalId: "kiln-reply", title, content: "Confirmed." }));
  const id = await bench.docId("kiln-reply");
  await expect
    .poll(
      () =>
        bench.sql
          .prepare(
            "SELECT disposition FROM knowledge_routing_hints WHERE node_id=? AND source_id=? AND claim_id='booking'",
          )
          .pluck()
          .get(page, id),
      { timeout: 90_000 },
    )
    .toBe("revise");
  const markdown = bench.sql
    .prepare("SELECT markdown FROM knowledge_nodes WHERE id=?")
    .pluck()
    .get(page);
  expect(markdown).toContain(answer);
  if (editions.length) {
    for (const sample of samples) expect(markdown).toContain(sample);
    await bench.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 90_000 });
    expect(review).toMatchObject({ unchanged: editions.length + 1, sources: ["source:" + id] });
    const calls = await bench.obs.executedTools(review!.runId, review!.attempt);
    const edit = calls.findIndex(
      (step) =>
        step.tool === "knowledge_edit" &&
        step.result?.kind === "structured" &&
        z.object({ id: z.literal(page) }).safeParse(step.args.node).success,
    );
    expect(edit).toBeGreaterThan(0);
    const start = calls
      .slice(0, edit)
      .findLastIndex((step) => step.tool === "knowledge_next_frontier");
    expect(start).toBeGreaterThanOrEqual(0);
    const reads = calls.slice(start, edit);
    expect(reads.filter((step) => step.result?.kind === "structured")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: "knowledge_fetch",
          args: expect.objectContaining({ id: page, editing: true }),
        }),
        expect.objectContaining({
          tool: "knowledge_reference",
          args: expect.objectContaining({ ref: "source:" + id }),
        }),
      ]),
    );
    expect(reads.map((step) => step.tool)).not.toContain("knowledge_maintenance_inputs");
  }
  expect(
    bench.sql
      .prepare(
        "SELECT status FROM knowledge_discovery_coverage WHERE subject_id=? AND phase='interpretation'",
      )
      .pluck()
      .get(id),
  ).toBe("considered");
  if (edited) {
    expect(id).toBe(previous);
    const revision = readKnowledgeSourceRevision(bench.sql, id);
    expect(knowledgeSourceGeneration(revision)).toBeGreaterThan(0);
    expect(
      bench.sql
        .prepare(
          "SELECT source_revision,disposition FROM knowledge_routing_hints WHERE source_id=? AND node_id=? AND claim_id='booking'",
        )
        .all(id, page),
    ).toEqual([{ source_revision: revision, disposition: "revise" }]);
  }
  expect(judgments).toBe(1);
  expect(publications).toBe(1);
}
it.each(["worth verdict", "source review"] as const)(
  "reconciles a reply when a matching wiki is published during %s",
  (timing) => verifyReply(timing),
  180_000,
);

it(
  "routes the latest generation when a reply replaces an unrelated original during discovery",
  () => verifyReply("worth verdict", true),
  180_000,
);
