// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  preserveCurrentOwner,
  ref,
  sourceInterpretations,
} from "./brain-bench/index.js";

compressCognitionCadences();
const sentence = "The fictional planetarium demonstration is scheduled for 14 June 2034.";
const source = email({
  externalId: "temporal-scope-demonstration",
  title: "Planetarium demonstration plan",
  content: sentence,
});
const oldDay = "The paper lantern workshop takes place on 10 July 2034.";
const newDay = "Correction: the paper lantern workshop will take place on 19 July 2034.";
const move = email({
  externalId: "temporal-scope-move",
  title: "Revised paper lantern workshop date",
  content: oldDay + "\n" + newDay,
});
let bench: BrainBench;
beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    entailment: ({ claim, evidence }) =>
      claim.includes("2034-07-19") && evidence.includes(oldDay) ? "neutral" : "entailment",
    brain: { knowledge: { soonDelay: "1s", routineDelay: "1s", maxSeeds: 1, maxFrontierNodes: 1 } },
    behaviors: {
      dynamic: sourceInterpretations({
        maintainNode: preserveCurrentOwner,
        sources: [
          {
            docTitle: move.title,
            expectedRefusals: [
              { tool: "temporal_annotation_update", code: "invalid_args" },
              { tool: "temporal_annotation_update", code: "evidence_does_not_entail_claim" },
            ],
            plan: (ctx) => {
              const scope = {
                from: "2034-07-01",
                to: "2034-08-01",
                timeZone: "UTC",
                origins: ["annotation"],
                documentIds: [ctx.subject],
              };
              const edit = {
                annotationId: ref("temporal_annotation_add", "id"),
                when: "2034-07-19",
              };
              const evidence = { docId: ctx.subject, quote: oldDay };
              return {
                calls: [
                  call("temporal_query", scope),
                  call("temporal_annotation_add", {
                    sentence: "Paper lantern workshop.",
                    kind: "event",
                    when: "2034-07-10",
                    evidence,
                  }),
                  call("temporal_query", scope),
                  call("temporal_annotation_update", edit),
                  call("temporal_annotation_update", { ...edit, evidence }),
                  call("temporal_annotation_update", {
                    ...edit,
                    evidence: { docId: ctx.subject, quote: newDay },
                  }),
                ],
              };
            },
          },
          {
            docTitle: source.title,
            expectedRefusals: [{ tool: "temporal_annotation_add", code: "revision_conflict" }],
            plan: (ctx) => {
              const add = {
                when: "2034-06-14",
                sentence,
                force: true,
                evidence: { docId: ctx.subject, quote: sentence },
              };
              return {
                calls: [
                  call("temporal_query", {
                    from: "2033-06-01",
                    to: "2033-07-01",
                    timeZone: "UTC",
                    origins: ["annotation"],
                    documentIds: [ctx.subject],
                  }),
                  call("temporal_annotation_add", add),
                  call("temporal_query", {
                    from: "2034-06-01",
                    to: "2034-07-01",
                    timeZone: "UTC",
                    origins: ["annotation"],
                    documentIds: [ctx.subject],
                  }),
                  call("temporal_annotation_add", add),
                ],
              };
            },
          },
        ],
      }),
    },
  });
}, 300_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

test("a real maintenance run must reconcile the intended scope before forced creation", async () => {
  const [docId] = await bench.pushAndSettle([source]);
  const run = await bench.obs.interpretationForSource(docId!);
  const writes = (await bench.obs.executedTools(run.id)).filter(
    (step) => step.tool === "temporal_annotation_add",
  );
  expect(writes).toHaveLength(2);
  expect(writes[0]!.result).toMatchObject({ kind: "error", code: "revision_conflict" });
  expect(writes[1]!.result).toMatchObject({
    kind: "structured",
    resultType: "temporal_annotation.added",
  });
  expect(
    bench.sql
      .prepare("SELECT sentence,canonical FROM temporal_annotations WHERE sentence=?")
      .all(sentence),
  ).toEqual([{ sentence, canonical: "2034-06-14" }]);
}, 180_000);

test("moving an event verifies the new date and replaces the supporting quote", async () => {
  const [docId] = await bench.pushAndSettle([move]);
  const run = await bench.obs.interpretationForSource(docId!);
  const edits = (await bench.obs.executedTools(run.id))
    .filter((step) => step.tool === "temporal_annotation_update")
    .map((step) => step.result);
  expect(edits).toMatchObject([
    { kind: "error", code: "invalid_args" },
    { kind: "error", code: "evidence_does_not_entail_claim" },
    { kind: "structured", resultType: "temporal_annotation.updated" },
  ]);
  expect(
    bench.entailmentCalls.filter((c) => c.claim?.includes("Paper lantern workshop.")),
  ).toMatchObject([
    { claim: "[event, day 2034-07-10] Paper lantern workshop.", evidence: oldDay },
    { claim: "[event, day 2034-07-19] Paper lantern workshop.", evidence: oldDay },
    { claim: "[event, day 2034-07-19] Paper lantern workshop.", evidence: newDay },
  ]);
  expect(
    bench.sql
      .prepare(
        `SELECT t.canonical,t.revision,e.quote FROM temporal_annotations t
      JOIN temporal_annotation_evidence e ON t.id=e.annotation_id
      WHERE e.document_id=? AND t.invalidated_at IS NULL AND e.broken_at IS NULL`,
      )
      .all(docId),
  ).toEqual([{ canonical: "2034-07-19", revision: 2, quote: newDay }]);
  const visible = (await bench.obs.timeIndex({ limit: 500 })).items.filter(
    (row) => row.sentence === "Paper lantern workshop.",
  );
  expect(visible).toMatchObject([{ canonical: "2034-07-19" }]);
}, 180_000);
