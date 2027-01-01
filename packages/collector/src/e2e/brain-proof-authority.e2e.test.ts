// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { CONTEXTUAL_VERIFIER } from "@omnesis/gateway/src/brain/knowledge/claim-context.js";
import { WAITING_FOR_PROOF } from "@omnesis/gateway/src/brain/knowledge/proof-policy.js";
import { KnowledgeReferenceReader } from "@omnesis/gateway/src/brain/knowledge/reference-reader.js";
import { readKnowledgeSourceRevision } from "@omnesis/gateway/src/brain/knowledge/source-revision.js";
import {
  getKnowledgeClaims,
  getKnowledgeNode,
  saveKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  preserveCurrentOwner,
  seedHistory,
  sourceInterpretations,
} from "./brain-bench/index.js";

compressCognitionCadences();
const start = Date.parse("2030-04-01T12:00:00Z");
const legacy = "contextual-entailment-verifier-v5";
const original = "dome-record";
const plan = "dome-access";
const dependent = "visitor-program";
const control = "storage-guide";
const selected = `wiki:${plan}#claim:opening`;
const proposal = "A Tuesday opening is proposed for the west dome.";
const consequence = "The curator proposed a Tuesday opening.";
const surrounding = "Protective caps are stored upstairs.";
const unrelated = "The spare key fits the green cabinet.";
const semantics = {
  attribution: "Night curator",
  modality: "proposal" as const,
  validFrom: Date.parse("2030-04-01T00:00:00Z"),
  validUntil: Date.parse("2030-04-05T00:00:00Z"),
};
let bench: BrainBench;

beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    labFeatures: { brain: true, tasks: false, watches: false },
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: start,
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      workerConcurrency: 1,
      derivationBarrier: "0s",
      knowledge: { soonDelay: "1m", routineDelay: "6h" },
    },
    entailment: ({ claim, assessment }) =>
      assessment === "contextual_segments" && (claim === proposal || claim === consequence)
        ? "entailment"
        : "neutral",
    behaviors: {
      dynamic: sourceInterpretations({
        sources: [],
        maintainNode(item, ctx, steps) {
          const node = item.node;
          if (!node || node.kind !== "wiki") return preserveCurrentOwner(item, ctx, steps);
          return {
            calls: [
              call("knowledge_list", { kind: "wiki" }),
              call("knowledge_reference", {
                // Read the overlapping visitor page on the curator's review.
                // Only the actual citation in the markup can authorize a verdict.
                ref:
                  item.id === dependent
                    ? selected
                    : [`source:${original}`, `wiki:${dependent}#claim:visit`],
              }),
              call("knowledge_save", {
                inputFingerprint: item.inputFingerprint,
                reviewedClaimIds: item.pendingClaimIds,
                placementAssessment: {
                  status: "standalone",
                  reason: "Keep the existing reference scope.",
                },
                node: {
                  id: node.id,
                  kind: "wiki",
                  title: node.title,
                  markdown: node.markdown,
                  expectedRevision: node.revision,
                },
              }),
            ],
          };
        },
      }),
    },
  });
  await bench.drainUntilQuiet({ includeUpcoming: false });
}, 240_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

/** Persist the previous installation's pages and a recent completed review.
 * Its ordinary retry delay makes the dependent eligible before the plan.
 * No new work, offered claims or repair outcomes are supplied by the fixture. */
function previousLibrary() {
  seedHistory(bench, {
    id: original,
    at: start - 180_000,
    sourceId: "synthetic:observatory@example.com",
    title: "Night curator's April notes",
    content: `${surrounding} ${proposal} ${unrelated}`,
  });
  bench.withWriteHandle((db) => {
    const source = `source:${original}`;
    const inputVersions = { [source]: readKnowledgeSourceRevision(db, original)! };
    const created = start - 120_000;
    const common = { kind: "wiki" as const, expectedRevision: 0, inputVersions };
    saveKnowledgeNode(
      db,
      {
        ...common,
        id: plan,
        title: "Observatory arrangements",
        markdown: `<claim id="equipment" refs="${source}">${surrounding} <claim id="opening" refs="${source}">${proposal}</claim></claim>`,
        claims: [{ id: "opening", ...semantics }],
      },
      created,
    );
    saveKnowledgeNode(
      db,
      {
        ...common,
        id: dependent,
        title: "Visitor program",
        markdown: `<claim id="visit" refs="${selected}">${consequence}</claim>`,
        inputVersions: { [selected]: 1 },
      },
      created,
    );
    saveKnowledgeNode(
      db,
      {
        ...common,
        id: control,
        title: "Storage guide",
        markdown: `<claim id="key" refs="${source}">${unrelated}</claim>`,
      },
      created,
    );
    for (const id of [plan, dependent, control]) {
      db.prepare(
        "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
      ).run(legacy, id);
      db.prepare("DELETE FROM knowledge_changes WHERE kind='node_changed' AND entity_id=?").run(id);
    }
    const reviewed = start - 30_000;
    db.prepare(
      `INSERT INTO knowledge_work
      (id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status)
      VALUES ('earlier-review',?,'node','review','1',?,'immediate',?,?,?,'completed')`,
    ).run(plan, created, reviewed, reviewed, reviewed);
    const reader = new KnowledgeReferenceReader(db);
    expect(reader.reference(selected).verified).toBe(false);
    expect(reader.reference(`wiki:${dependent}#claim:visit`).verified).toBe(false);
    expect(reader.reference(`wiki:${control}#claim:key`).verified).toBe(true);
  });
}

it("repairs a dependent reviewed before its qualified premise, exposing only the selected statement as a witness", async () => {
  previousLibrary();
  const reviews = () =>
    bench.sql
      .prepare<[string, string, string], { subject_id: string }>(
        `SELECT subject_id FROM knowledge_work WHERE subject_id IN (?,?,?) AND subject_kind='node'
      AND reason='review' AND status='completed' AND id!='earlier-review' ORDER BY rowid`,
      )
      .all(plan, dependent, control)
      .map((row) => row.subject_id);
  const waitForReviews = (ids: string[]) => expect.poll(reviews, { timeout: 60_000 }).toEqual(ids);
  const checks = () =>
    bench.entailmentCalls.filter((entry) => entry.assessment === "contextual_segments");
  await waitForReviews([dependent]);
  expect(getKnowledgeClaims(bench.sql, dependent)[0]).toMatchObject({
    verification: "unverified",
    verifier: WAITING_FOR_PROOF,
    witnessRefs: [],
  });
  expect(checks()).toHaveLength(0);

  // The premise is now due. The dependent's own minute has not elapsed.
  await bench.clock.advance(45_000);
  await waitForReviews([dependent, plan]);
  const reader = new KnowledgeReferenceReader(bench.sql);
  expect(reader.reference(selected).verified).toBe(true);
  expect(reader.reference(`wiki:${dependent}#claim:visit`).verified).toBe(false);
  expect(checks().map((entry) => entry.claim)).toEqual([proposal]);
  expect(JSON.parse(checks()[0]!.context!)).toMatchObject({ selectedSemantics: semantics });

  await bench.clock.advance(20_000);
  await waitForReviews([dependent, plan, dependent]);
  await bench.drainUntilQuiet({ includeUpcoming: false });
  expect(reader.reference(`wiki:${dependent}#claim:visit`)).toMatchObject({
    verified: true,
    revision: 1,
  });
  expect(checks().map((entry) => entry.claim)).toEqual([proposal, consequence]);
  // Inspect the actual wire packet. Surrounding prose is unnumbered.
  const check = checks()[1]!;
  const wire = z
    .object({
      evidence: z.object({
        sources: z
          .array(
            z.object({
              authority: z.literal("selected_quote"),
              text: z.string(),
              title: z.null(),
              selectedQuotes: z.array(z.array(z.object({ id: z.string(), text: z.string() }))),
            }),
          )
          .length(1),
        verifiedReferences: z.array(z.unknown()).length(0),
      }),
    })
    .parse(JSON.parse(check.prompt.trim().split("\n").at(-1)!));
  const source = wire.evidence.sources[0]!;
  expect(JSON.parse(source.text)).toMatchObject({
    pageTitle: "Observatory arrangements",
    selectedSemantics: semantics,
    enclosingClaims: [expect.stringContaining(surrounding)],
  });
  expect(source.selectedQuotes).toEqual([[{ id: expect.any(String), text: proposal }]]);
  expect(JSON.parse(check.answer)).toMatchObject({
    contentInContext: {
      verdict: "supported",
      evidenceSegments: [source.selectedQuotes[0]![0]!.id],
    },
  });
  for (const id of [dependent, plan]) {
    const node = getKnowledgeNode(bench.sql, id)!;
    expect(node.metadata.reviewReason).toBe("verifier_policy_revalidation");
    expect(node.meaningRevision).toBe(1);
  }
  expect(getKnowledgeClaims(bench.sql, plan).map((c) => [c.id, c.verifier])).toEqual([
    ["equipment", legacy],
    ["opening", CONTEXTUAL_VERIFIER],
  ]);
  expect(getKnowledgeClaims(bench.sql, dependent)[0]?.verifier).toBe(CONTEXTUAL_VERIFIER);
  expect(getKnowledgeNode(bench.sql, control)?.revision).toBe(1);
  expect(reviews()).toEqual([dependent, plan, dependent]);
}, 240_000);
