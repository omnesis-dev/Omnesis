// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2027 Adrien Conrath

import "./synth-env.js";
import { expect, it } from "vitest";
import { CONTEXTUAL_VERIFIER } from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import {
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import { saveKnowledgeNode } from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import {
  BrainBench,
  compressCognitionCadences,
  note,
  preserveCurrentOwner,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();

it("offers an earlier wiki statement at a routine reading without assigning a page review", async () => {
  const page = "theatre-stencils";
  const title = "Theatre stencils";
  const fact = "Stencil RS727 is cut from acetate.";
  const drawing = note({
    externalId: "drawing",
    title: "Stencil specification",
    content: fact,
    at: Date.now() - 120000,
  });
  // The new instruction names another material without explicitly declaring
  // a correction. The puppet makes no editorial decision about it.
  const instruction = note({
    externalId: "supply",
    title: "Production supplies",
    content: "Cut stencil RS727 from kraft paper.",
    at: Date.now() - 30000,
  });
  const offers: unknown[] = [];
  const maintain = knowledgePuppet({
    plan(item, ctx, steps) {
      if (!item.source) return preserveCurrentOwner(item, ctx, steps);
      if (item.source.title === instruction.title)
        offers.push({
          source: item.source,
          prior: item.compareEarlier,
          read: item.sourceRead,
          inputs: Object.keys(item.inputVersions),
        });
      return { calls: [] };
    },
  });
  const bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    embedder: true,
    labFeatures: { brain: true, tasks: false, watches: false },
    entailment: "accept-all",
    decision: {
      policy: (request) =>
        Object.fromEntries(
          Object.entries(request.questions).map(([key, question]) => {
            if (question.type !== "score") throw new Error(`Unexpected decision ${key}`);
            return [
              key,
              { type: "score" as const, score: question.criteria.length - 1, confidence: 1 },
            ];
          }),
        ),
    },
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      workerConcurrency: 1,
      knowledge: { soonDelay: "1s", routineDelay: "5s" },
    },
    behaviors: { dynamic: maintain },
  });
  try {
    await bench.push(drawing);
    await bench.drainUntilQuiet({ timeoutMs: 90000 });
    const original = await bench.docId(drawing.externalId);
    // Restore a verified page from an earlier session. All subsequent
    // collection, routing, packet selection and receipts use the gateway.
    bench.withWriteHandle((db) => {
      const ref = "source:" + original;
      const { node } = saveKnowledgeNode(
        db,
        {
          id: page,
          kind: "wiki",
          title,
          expectedRevision: 0,
          markdown: `<claim id="stock" refs="${ref}">${fact}</claim>`,
          inputVersions: { [ref]: readKnowledgeSourceRevision(db, original)! },
        },
        Date.now() - 60000,
      );
      db.prepare(
        "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
      ).run(CONTEXTUAL_VERIFIER, page);
      upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
      publishKnowledgeCues(db, prepareKnowledgeCues(db));
    });
    await bench.push(instruction);
    await bench.drainUntilQuiet({ timeoutMs: 120000 });
    const incoming = await bench.docId(instruction.externalId);
    expect(offers).toContainEqual({
      source: expect.objectContaining({ id: incoming, content: instruction.content }),
      read: expect.objectContaining({ status: "complete" }),
      inputs: ["source:" + incoming],
      prior: expect.objectContaining({
        ref: "wiki:" + page + "#claim:stock",
        topic: title,
        statement: fact,
      }),
    });
    expect(
      bench.sql
        .prepare("SELECT 1 FROM knowledge_discovery_targets WHERE source_id=?")
        .get(incoming),
    ).toBeUndefined();
    expect(
      bench.sql.prepare("SELECT revision,validity FROM knowledge_nodes WHERE id=?").get(page),
    ).toEqual({ revision: 1, validity: "current" });
  } finally {
    await bench.destroy();
  }
}, 300000);
