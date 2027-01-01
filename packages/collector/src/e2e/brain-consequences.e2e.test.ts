// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { CONTEXTUAL_VERIFIER } from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { saveKnowledgeNode } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { runAgentTurn } from "./agent-turn-helpers.js";
import {
  BrainBench,
  call,
  collectToolSteps,
  compressCognitionCadences,
  email,
  ref,
  sourceInterpretations,
} from "./brain-bench/index.js";

compressCognitionCadences();

const first = email({
  externalId: "bench-gauge",
  title: "Pipe survey",
  content: "The north pipe is nine centimetres wide.",
});
const followUp = email({
  externalId: "bench-calibration",
  title: "Gauge calibration",
  content: "The adjustable gauge slipped. Measure the north pipe again.",
});
const question = "Which crate should I pack for the pipe?";
let bench: BrainBench;

beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    labFeatures: { brain: true, tasks: false, watches: false },
    universe: "e2e-minimal",
    syncSources: false,
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      workerConcurrency: 1,
      derivationBarrier: "0s",
      knowledge: { soonDelay: "1s", routineDelay: "1s" },
    },
    behaviors: { dynamic: sourceInterpretations({ sources: [] }) },
    agent: {
      behaviors: [
        {
          messageContains: question,
          plan: () => ({
            // The script starts with the overview only. Every later ID is
            // copied from a result actually delivered to this conversation.
            calls: [
              call("knowledge_fetch", { id: "packing-summary", question }),
              call("fetch_many", {
                documents: [
                  {
                    documentId: ref(
                      "knowledge_fetch",
                      "items.0.document.knowledgeContext.rechecks.0.documentId",
                    ),
                  },
                ],
              }),
              call("fetch_many", {
                documents: [
                  {
                    documentId: ref(
                      "fetch_many",
                      "items.0.document.knowledgeContext.provenance.items.0.documentId",
                    ),
                  },
                ],
              }),
              call("search_many", {
                queries: [{ query: "Pipe survey" }, { query: "Gauge calibration" }],
              }),
              call("annotate_many", {
                annotations: [
                  {
                    documentId: ref("fetch_many", "items.0.document.id", 1),
                    quote: ref("fetch_many", "items.0.document.content", 1),
                  },
                ],
              }),
            ],
            finalText: "The earlier measurement needs checking.",
          }),
        },
      ],
    },
  });
}, 240_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

it("takes an owner from a consequence to its challenged premise and the original in two batches", async () => {
  const [record, later] = await bench.pushAndSettle([first, followUp]);
  if (!record || !later) throw Error("Missing measurements");
  // Install a persisted chain and a discovery awaiting review. The original
  // has not changed, so all three page revisions remain current.
  bench.withWriteHandle((db) =>
    db
      .transaction(() => {
        function page(id: string, dependency: string, version: number | string, statement: string) {
          const node = saveKnowledgeNode(
            db,
            {
              id,
              kind: "wiki",
              title: id,
              expectedRevision: 0,
              markdown: `<claim id="choice" refs="${dependency}">${statement}</claim>`,
              inputVersions: { [dependency]: version },
            },
            Date.now(),
          ).node;
          db.prepare(
            "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
          ).run(CONTEXTUAL_VERIFIER, id);
          upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
        }
        page("survey", "source:" + record, readKnowledgeSourceRevision(db, record)!, first.content);
        page("coupling", "wiki:survey#claim:choice", 1, "Use the nine centimetre coupling.");
        page(
          "packing-summary",
          "wiki:coupling#claim:choice",
          1,
          "Pack the wide crate for the pipe.",
        );
        recordKnowledgeDiscoveryTargets(
          db,
          {
            sourceId: later,
            sourceRevision: readKnowledgeSourceRevision(db, later)!,
            nodeIds: ["survey"],
            routes: [
              {
                nodeId: "survey",
                kind: "wiki",
                claimId: "choice",
                revision: 1,
                reason: "linked_evidence",
              },
            ],
          },
          Date.now(),
        );
      })
      .immediate(),
  );

  const { events } = await runAgentTurn(bench.harness, question);
  const turn = bench.conversationCalls.findLast((c) => c.context.message.includes(question));
  const steps = collectToolSteps(turn!.context.history);
  expect(steps.map((step) => step.name)).toEqual([
    "knowledge_fetch",
    "fetch_many",
    "fetch_many",
    "search_many",
    "annotate_many",
  ]);
  expect(steps[0]!.result).toMatchObject({
    items: [
      {
        document: {
          knowledgeContext: {
            nodeId: "packing-summary",
            validity: "current",
            answerPolicy: { mode: "source_checks" },
            rechecks: [{ action: "check_updates", affects: ["choice"] }],
          },
        },
      },
    ],
  });
  expect(JSON.stringify(steps[0]!.result)).not.toContain(later);
  expect(steps[1]!.result).toMatchObject({
    items: [{ document: { knowledgeContext: { nodeId: "survey" } } }],
  });
  expect(
    events.filter((event) => event.type === "agent.citation").map((event) => event.payload),
  ).toMatchObject([{ documentId: record, quote: first.content }]);
}, 180_000);
