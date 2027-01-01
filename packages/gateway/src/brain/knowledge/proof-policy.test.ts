// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { KEYED_MIGRATIONS } from "../../data/keyed-migrations.js";
import { resolveBrainSettings } from "../config.js";
import { createAnnotationStorageTables, createDocAnnotation } from "../storage/annotations.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { snapshotClaimMaintenance } from "./claim-maintenance.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { proofPolicyDueSql } from "./proof-policy.js";
import { readKnowledgeCollectionRevision } from "./reconciliation.js";
import { listDueKnowledgeReviews } from "./review-selection.js";
import { KnowledgeService, type KnowledgeProposal } from "./service.js";
import {
  createKnowledgeTables,
  getKnowledgeClaims,
  getKnowledgeNode,
  recordKnowledgeSourceChange,
  registerKnowledgeEvidence,
} from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { scheduleKnowledgeReview } from "./work-lifecycle.js";
import {
  createKnowledgeBatch,
  finishKnowledgeBatch,
  getKnowledgeWork,
  setKnowledgeFrontierOutcome,
  settleKnowledgeFrontier,
} from "./work.js";
import { directKnowledgeGate } from "./writer.js";

let db: Database.Database;
let now: number;
let brain: KnowledgeService;
const verify = vi.fn(async () => ({ label: "entailment" as const }));
beforeEach(() => {
  verify.mockClear();
  db = new Database(":memory:");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT); INSERT INTO documents VALUES('record','Observatory trial Tuesday.','v1')",
  );
  createBriefsStorageTables(db);
  createAnnotationStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  now = 100;
  brain = new KnowledgeService({
    db,
    tasksEnabled: () => true,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    getEntailmentVerifier: async () => ({ verify, dispose() {} }),
    clock: () => now,
    log: createLogger("proof-policy-test"),
  });
});
afterEach(() => db.close());

function page(id: string, kind: KnowledgeProposal["kind"], ref: string): KnowledgeProposal {
  return {
    id,
    kind,
    title: "Observatory trial",
    expectedRevision: 0,
    markdown: `<claim id="trial" refs="${ref}">Observatory trial Tuesday.</claim>`,
    inputVersions: { [ref]: ref.startsWith("source:") ? "v1" : 1 },
  };
}

function createObservation() {
  createDocAnnotation(
    db,
    {
      id: "observation",
      docId: "record",
      claimType: "Observatory trial",
      claimText: "Observatory trial Tuesday.",
      evidenceDocId: "record",
      evidenceQuote: "Observatory trial Tuesday.",
      confidence: 0.8,
      claimBasis: "quoted",
      createdByRun: "seed",
      verificationState: "verified",
      lastVerifiedAt: 10,
    },
    now,
  );
}

async function sharedPremise() {
  createObservation();
  const note: KnowledgeProposal = {
    ...page("observation", "doc_annotation", "source:record"),
    ownerId: "observation",
    claims: [{ id: "trial", modality: "proposal" }],
  };
  const shared = "annotation:observation#claim:trial";
  const wiki = page("telescope", "wiki", shared);
  const root = page("life", "root", shared);
  for (const node of [note, wiki, root]) await brain.save(node);
  db.exec(`UPDATE knowledge_claims SET verifier=CASE WHEN node_id='observation'
    THEN 'annotation-context-verifier-v3' ELSE 'contextual-entailment-verifier-v5' END;
    DELETE FROM knowledge_changes`);
  verify.mockClear();
  return { note, wiki, root };
}

it("does not treat an old owner's positive quote check as a proof for a converted annotation", () => {
  createObservation();
  convertKnowledgeOwner(db, "doc_annotation", "observation", now);
  expect(brain.reference("annotation:observation#claim:legacy").verified).toBe(false);
  expect(getKnowledgeClaims(db, "observation")[0]).toMatchObject({
    verification: "unverified",
    verifier: null,
  });
  expect(due()).toEqual([]);
  expect(verify).not.toHaveBeenCalled();
});

it("indexes policy checks by claim for both legacy and blocked proofs", () => {
  const plan = db
    .prepare<[string], { detail: string }>(
      `EXPLAIN QUERY PLAN
    SELECT 1 FROM knowledge_nodes n JOIN knowledge_claims c ON c.node_id=n.id
    WHERE n.id=? AND ${proofPolicyDueSql}`,
    )
    .all("life")
    .map((row) => row.detail)
    .join("\n");
  expect(plan).toMatch(/SEARCH proof USING .* \(node_id=\? AND claim_id=\?\)/);
  expect(plan).toMatch(/SEARCH d USING .* \(node_id=\? AND claim_id=\?\)/);
  expect(plan).toMatch(/SEARCH p USING .* \(node_id=\? AND id=\?\)/);
  expect(plan).toContain("SEARCH child USING INDEX knowledge_nested_claims");
  expect(plan).not.toMatch(/SCAN (?:proof|d|c|p|child|opposed)\b/);
});

it("retains an equivalent exact annotation at its original verifier version", async () => {
  createObservation();
  const note = {
    ...page("observation", "doc_annotation", "source:record"),
    ownerId: "observation",
  };
  await brain.save(note);
  db.exec("UPDATE knowledge_claims SET verifier='annotation-context-verifier-v3'");
  expect(brain.reference("annotation:observation#claim:trial").verified).toBe(true);
  expect(due()).toEqual([]);
  await brain.save({ ...note, expectedRevision: 1 });
  expect(getKnowledgeClaims(db, "observation")[0]?.verifier).toBe("annotation-context-verifier-v3");
  expect(verify).toHaveBeenCalledOnce();
});

function due(policyOnly = true) {
  return listDueKnowledgeReviews(db, {
    now,
    limit: 16,
    soonDelayMs: 60_000,
    routineDelayMs: 300_000,
    maxReviewIntervalMs: 86_400_000,
    checkpointLeadMs: 30_000,
  })
    .filter((row) => !policyOnly || row.proof_policy_review)
    .map((row) => row.id)
    .sort();
}

async function review(node: KnowledgeProposal) {
  now++;
  const nodeId = node.id;
  const revision = getKnowledgeNode(db, nodeId)!.revision;
  const batchId = `batch-${nodeId}-${revision}`;
  const runId = `run-${batchId}`;
  const inputFingerprint = `input-${batchId}`;
  const workId = `work-${batchId}`;
  scheduleKnowledgeReview(
    db,
    {
      id: nodeId,
      expectedRevision: revision,
      workId,
      decision: "now",
      nextReviewAt: now,
      reason: "verifier_policy_revalidation",
    },
    now,
  );
  const work = getKnowledgeWork(db, workId)!;
  createKnowledgeBatch(
    db,
    {
      id: batchId,
      runId,
      tier: "immediate",
      work: [{ id: work.id, generation: work.generation, inputRevision: work.inputRevision }],
      frontier: [{ nodeId, inputFingerprint, inputVersions: node.inputVersions, depth: 0 }],
      regionNodeIds: [nodeId],
    },
    now,
  );
  const identity = { batchId, nodeId, inputFingerprint, runId };
  setKnowledgeFrontierOutcome(db, { ...identity, status: "offered" }, now);
  snapshotClaimMaintenance(db, identity);
  const saved = await brain.save(
    {
      ...node,
      expectedRevision: revision,
      maintenance: {
        batchId,
        inputFingerprint,
        runId,
        reviewedClaimIds: ["trial"],
        placementAssessment: {
          status: "standalone",
          reason: "Independent observatory trial records.",
        },
      },
    },
    undefined,
    {
      batchId,
      runId,
      placementLibrary: {
        collection: "wiki",
        revision: readKnowledgeCollectionRevision(db, "wiki"),
      },
    },
  );
  expect(saved.meaningChanged).toBe(false);
  settleKnowledgeFrontier(
    db,
    {
      outcome: { ...identity, status: "unchanged", resultRevision: saved.node.revision },
      append: [],
    },
    now,
  );
  expect(finishKnowledgeBatch(db, batchId, now, runId)).toBe(true);
}

it.each(["premise first", "dependents first"])(
  "repairs a shared exact annotation across review waves, %s",
  async (order) => {
    const { note, wiki, root } = await sharedPremise();
    expect(due()).toEqual(["life", "observation", "telescope"]);
    if (order === "dependents first") {
      await review(root);
      await review(wiki);
      expect(verify).not.toHaveBeenCalled();
      expect(getKnowledgeClaims(db, "life")[0]).toMatchObject({
        verification: "unverified",
        witnessRefs: [],
      });
      expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
      expect(due()).toEqual(["observation"]);
      now += 60_000;
      expect(due()).toEqual(["observation"]);
    }
    await review(note);
    expect(verify).toHaveBeenCalledOnce();
    if (order === "dependents first") {
      expect(due(false)).toEqual(["life", "telescope"]);
    }
    expect(due()).toEqual(["life", "telescope"]);
    await review(root);
    await review(wiki);
    expect(verify).toHaveBeenCalledTimes(3);
    for (const id of ["life", "telescope"])
      expect(brain.reference(`wiki:${id}#claim:trial`)).toMatchObject({
        verified: true,
        stale: false,
        revision: 1,
      });
    expect(due()).toEqual([]);
    now += 86_400_000;
    expect(due()).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_changes").get()).toEqual({ n: 0 });
  },
);

it("waits for a selected child's enclosing proof even when the child's own verdict is compatible", async () => {
  const nested = {
    ...page("plan", "wiki", "source:record"),
    markdown:
      '<claim id="scope" refs="source:record">Trial schedule. <claim id="trial" refs="source:record">Observatory trial Tuesday.</claim></claim>',
    claims: [{ id: "scope", attribution: "Observatory curator" }],
  };
  const root = page("life", "root", "wiki:plan#claim:trial");
  root.markdown = root.markdown.replace("Observatory trial", "[Observatory trial](wiki:plan)");
  await brain.save(nested);
  await brain.save(root);
  db.exec("UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5'");
  verify.mockClear();
  await review(root);
  expect(verify).not.toHaveBeenCalled();
  now += 60_000;
  expect(due()).toEqual(["plan"]);
  await brain.save({ ...nested, expectedRevision: 1 });
  expect(due()).toEqual(["life"]);
  await review(root);
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(true);
  expect(due()).toEqual([]);
});

it("does not revive an old review for a different premise revision", async () => {
  const { root, note } = await sharedPremise();
  await review(root);
  now += 60_000;
  await brain.save({
    ...note,
    claims: [{ id: "trial", modality: "reported" }],
    expectedRevision: 1,
  });
  expect(due()).not.toContain("life");
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
});

it.each(["all", "any"] as const)(
  "reactivates a blocked %s proof only once the required branches are ready",
  async (supportLogic) => {
    const premises = ["first", "second"].map((id) => ({
      ...page(id, "wiki", "source:record"),
      claims: [{ id: "trial", attribution: "Observatory curator" }],
    }));
    const refs = premises.map((node) => `wiki:${node.id}#claim:trial`);
    const dependent: KnowledgeProposal = {
      ...page("joint", "wiki", refs.join(" ")),
      inputVersions: Object.fromEntries(refs.map((ref) => [ref, 1])),
      claims: [{ id: "trial", supportLogic }],
    };
    for (const node of [...premises, dependent]) await brain.save(node);
    db.exec("UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5'");
    verify.mockClear();
    await review(dependent);
    now += 60_000;
    expect(due()).toEqual(["first", "second"]);
    // Repair the unchosen alternative first. A new verdict may use it,
    // but a joint proof still needs the original witness as well.
    await review(premises[1]!);
    expect(due()).toEqual(supportLogic === "any" ? ["first", "joint"] : ["first"]);
    if (supportLogic === "any") await review(dependent);
    await review(premises[0]!);
    if (supportLogic === "all") {
      expect(due()).toEqual(["joint"]);
      await review(dependent);
    }
    expect(getKnowledgeClaims(db, "joint")[0]?.witnessRefs).toEqual(
      supportLogic === "any" ? [refs[1]] : refs,
    );
    expect(verify).toHaveBeenCalledTimes(3);
    expect(due()).toEqual([]);
  },
);

it("backs off a failed repair without losing the pending root or spending on every tick", async () => {
  const { note, root } = await sharedPremise();
  await review(root);
  await review(note);
  expect(due()).not.toContain("life");
  now += 60_000;
  expect(due()).toContain("life");
  verify.mockRejectedValueOnce(new Error("temporary outage"));
  await review(root);
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
  now += 119_999;
  expect(due()).not.toContain("life");
  expect(verify).toHaveBeenCalledTimes(2);
  now++;
  expect(due()).toContain("life");
  await review(root);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(true);
  now += 86_400_000;
  expect(due()).not.toContain("life");
});

it("retries a first root outage after its prerequisite was already repaired", async () => {
  const { note, root } = await sharedPremise();
  await review(note);
  verify.mockRejectedValueOnce(new Error("temporary outage"));
  await review(root);
  expect(getKnowledgeClaims(db, "life")[0]).toMatchObject({
    verification: "unverified",
    witnessRefs: [],
  });
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
  now += 59_999;
  expect(due()).not.toContain("life");
  now++;
  expect(due()).toContain("life");
  await review(root);
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(true);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(due()).not.toContain("life");
});

it.each(["resolve", "verify"])(
  "retries a direct premise after failure to %s, then releases its waiting dependent",
  async (stage) => {
    const { note, root } = await sharedPremise();
    if (stage === "resolve")
      vi.spyOn(brain.deps, "getEntailmentVerifier").mockRejectedValueOnce(new Error("offline"));
    else verify.mockRejectedValueOnce(new Error("offline"));
    await review(note);
    await review(root);
    expect(brain.reference("annotation:observation#claim:trial").verified).toBe(false);
    expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
    now += 60_000;
    expect(due()).toEqual(["observation", "telescope"]);
    await review(note);
    expect(due()).toEqual(["life", "telescope"]);
    await review(root);
    expect(brain.reference("wiki:life#claim:trial").verified).toBe(true);
    expect(verify).toHaveBeenCalledTimes(stage === "resolve" ? 2 : 3);
  },
);

it("backs off repeated direct outages and stops on a disabled verifier", async () => {
  const root = {
    ...page("life", "root", "source:record"),
    claims: [{ id: "trial", attribution: "Observatory curator" }],
  };
  await brain.save(root);
  db.exec("UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5'");
  verify.mockClear();
  for (const delay of [60_000, 120_000]) {
    verify.mockRejectedValueOnce(new Error("temporary outage"));
    await review(root);
    now += delay - 1;
    expect(due()).not.toContain("life");
    now++;
    expect(due()).toContain("life");
  }
  vi.spyOn(brain.deps, "getEntailmentVerifier").mockResolvedValue(null);
  await review(root);
  now += 86_400_000;
  expect(due(false)).not.toContain("life");
  expect(brain.reference("wiki:life#claim:trial").verified).toBe(false);
  expect(verify).toHaveBeenCalledTimes(2);
});

it.each(["all", "any"] as const)(
  "respects %s when an accepted premise loses authority between retries",
  async (supportLogic) => {
    const { note } = await sharedPremise();
    await review(note);
    db.exec("INSERT INTO documents VALUES('copy','Trial confirmed for Tuesday.','v1')");
    const premise = "annotation:observation#claim:trial";
    const mixed: KnowledgeProposal = {
      ...page("mixed", "wiki", premise + " source:copy"),
      inputVersions: { [premise]: 1, "source:copy": "v1" },
      claims: [{ id: "trial", supportLogic, modality: "reported" }],
    };
    await brain.save(mixed);
    db.exec(
      "UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5' WHERE node_id='mixed'",
    );
    verify.mockRejectedValueOnce(new Error("offline"));
    if (supportLogic === "any") verify.mockRejectedValueOnce(new Error("offline"));
    await review(mixed);
    now += 60_000;
    expect(due()).toContain("mixed");
    db.exec(
      "UPDATE knowledge_claims SET verification='unverified', verifier=NULL WHERE node_id='observation'",
    );
    expect(due().includes("mixed")).toBe(supportLogic === "any");
    if (supportLogic === "all") {
      await review(note);
      expect(due()).toContain("mixed");
    }
    await review(mixed);
    expect(getKnowledgeClaims(db, "mixed")[0]?.witnessRefs).toEqual(
      supportLogic === "any" ? ["source:copy"] : [premise, "source:copy"],
    );
    expect(due()).not.toContain("mixed");
  },
);

it("never carries a failed upgrade across an edited claim or a new unverified assertion", async () => {
  const { note } = await sharedPremise();
  verify.mockRejectedValueOnce(new Error("temporary outage"));
  await review(note);
  verify.mockRejectedValueOnce(new Error("temporary outage"));
  await brain.save({
    ...note,
    expectedRevision: 2,
    claims: [{ id: "trial", modality: "reported" }],
  });
  verify.mockRejectedValueOnce(new Error("temporary outage"));
  await brain.save(page("new", "wiki", "source:record"));
  now += 86_400_000;
  // The edited premise invalidates both prior dependents. No fresh
  // policy review may be inferred from a new or rewritten assertion.
  expect(due()).toEqual([]);
  for (const id of ["observation", "new"])
    expect(getKnowledgeClaims(db, id)[0]).toMatchObject({
      verification: "unverified",
      verifier: null,
      witnessRefs: [],
    });
});

it("refuses an outage marker if the source changes while its verdict is pending", async () => {
  const { note } = await sharedPremise();
  verify.mockImplementationOnce(async () => {
    db.exec("UPDATE documents SET content_hash='v2' WHERE id='record'");
    recordKnowledgeSourceChange(db, { documentId: "record", contentHash: "v2" }, ++now);
    throw new Error("offline");
  });
  await expect(brain.save({ ...note, expectedRevision: 1 })).rejects.toMatchObject({
    code: "revision_conflict",
  });
  expect(getKnowledgeClaims(db, "observation")[0]).toMatchObject({
    verification: "stale",
    verifier: null,
  });
  now += 86_400_000;
  expect(due()).not.toContain("observation");
});

it("rechecks only chosen repeated quotes and restores their downstream support", async () => {
  const text = "Observatory trial Tuesday.";
  const whole = "source:record";
  const source = "🔭 " + text + "\nEarlier notice. " + text;
  db.prepare("UPDATE documents SET content=? WHERE id='record'").run(source);
  const passage = (quote: string, start: number) =>
    whole +
    "#evidence:" +
    registerKnowledgeEvidence(db, { documentId: "record", contentHash: "v1", quote, start }, now)
      .id;
  const repeated = passage(text, source.lastIndexOf(text));
  const unique = passage("🔭 " + text, 0);
  const cited = (id: string, ref: string, other: string): KnowledgeProposal => ({
    ...page(id, "wiki", ref + " " + other),
    inputVersions: { [ref]: "v1", [other]: "v1" },
    claims: [{ id: "trial", supportLogic: "any" }],
  });
  const direct = page("draft", "wiki", repeated);
  const combined = cited("chosen", repeated, whole);
  const other = cited("other", whole, repeated);
  const context = {
    ...other,
    id: "context",
    claims: [{ id: "trial", relations: { [repeated]: "context" as const } }],
  };
  const sibling = page("specific", "wiki", unique);
  const both = {
    ...cited("joint", unique, repeated),
    claims: [{ id: "trial", supportLogic: "all" as const }],
  };
  const root = page("life", "root", "wiki:draft#claim:trial");
  root.markdown = root.markdown.replace("Observatory trial", "[Observatory trial](wiki:draft)");
  for (const item of [direct, combined, other, context, sibling, both, root])
    await brain.save(item);
  expect(getKnowledgeClaims(db, "chosen")[0]?.witnessRefs).toEqual([repeated]);
  expect(getKnowledgeClaims(db, "other")[0]?.witnessRefs).toEqual([whole]);
  const before = getKnowledgeNode(db, "draft")!;
  const check = (id: string) => brain.reference("wiki:" + id + "#claim:trial").verified;
  expect(check("life")).toBe(true);
  expect(due()).toEqual([]);
  db.exec(
    "UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5' WHERE node_id!='life'",
  );
  expect(due()).toEqual(["chosen", "draft", "joint", "specific"]);
  const repair = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-30-knowledge-quote-positions")!;
  db.transaction(() => {
    repair.up(db);
    repair.up(db);
  })();
  expect(due()).toEqual(["chosen", "draft", "joint"]);
  expect(check("draft")).toBe(false);
  expect(check("chosen")).toBe(false);
  expect(check("joint")).toBe(false);
  expect(check("life")).toBe(false);
  for (const id of ["specific", "context", "other"]) expect(check(id)).toBe(true);
  expect(getKnowledgeNode(db, "draft")).toEqual(before);
  verify.mockClear();
  await review(direct);
  expect(check("life")).toBe(true);
  expect(due()).toEqual(["chosen", "joint"]);
  await review(combined);
  await review(both);
  expect(due()).toEqual([]);
  expect(verify).toHaveBeenCalledTimes(3);
  // Older software can write an unchecked proof after this migration.
  db.exec(
    "UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v5' WHERE node_id='draft'",
  );
  expect(check("life")).toBe(false);
  expect(due()).toEqual([]);
  now += 60_000;
  expect(due()).toEqual(["draft"]);
});

it("distinguishes placement from evidence when qualifying a blocked review", async () => {
  const ref = "wiki:plan#claim:summary";
  await brain.save({
    ...page("plan", "wiki", "source:record"),
    markdown:
      '<claim id="summary" refs="source:record">Schedule: <claim id="session" refs="source:record">Observatory trial Tuesday.</claim></claim>',
    claims: [{ id: "session", modality: "proposal" }],
  });
  const summary = page("later", "wiki", ref);
  await brain.save(summary);
  db.prepare(
    "UPDATE knowledge_claims SET verification='unverified',verifier='awaiting-prerequisite-verification' WHERE node_id='later'",
  ).run();
  const ready = () =>
    db
      .prepare(
        `SELECT 1 FROM knowledge_nodes n JOIN knowledge_claims c ON c.node_id=n.id WHERE n.id='later' AND ${proofPolicyDueSql}`,
      )
      .pluck()
      .get();
  expect(ready()).toBeUndefined();
  db.prepare(
    "UPDATE knowledge_dependencies SET ref='wiki:plan#claim:session' WHERE node_id='later'",
  ).run();
  expect(ready()).toBe(1);
});
it("withholds a paragraph with contradicting evidence and invalidates a legacy reference when its scope changes", async () => {
  db.prepare("INSERT INTO documents VALUES('update','The date remains open.','v1')").run();
  const ref = "wiki:plan#claim:summary";
  const ordinary: KnowledgeProposal = {
    ...page("plan", "wiki", "source:record"),
    markdown:
      '<claim id="summary" refs="source:record">Schedule: <claim id="session" refs="source:record source:update">Observatory trial Tuesday.</claim></claim>',
    inputVersions: { "source:record": "v1", "source:update": "v1" },
  };
  await brain.save(ordinary);
  const old = db
    .prepare("SELECT meaning_hash FROM knowledge_claims WHERE node_id='plan' AND id='summary'")
    .pluck()
    .get();
  const dispute = { id: "session", relations: { "source:update": "contradicts" as const } };
  await brain.save({ ...ordinary, expectedRevision: 1, claims: [dispute] });
  expect(brain.reference(ref)).toMatchObject({ verified: false, revision: 2 });
  db.prepare(
    "UPDATE knowledge_claims SET meaning_hash=? WHERE node_id='plan' AND id='summary'",
  ).run(old);
  // The first save of an old page can be the one removing a restriction.
  await brain.save({
    ...ordinary,
    claims: [{ id: "session", relations: { "source:update": "context" } }],
    expectedRevision: 2,
  });
  expect(brain.reference(ref)).toMatchObject({ verified: true, revision: 3 });
  await brain.save({ ...ordinary, expectedRevision: 3 });
  expect(brain.reference(ref)).toMatchObject({ verified: true, revision: 3 });
});

it.each([
  "contextual-entailment-verifier-v5",
  "contextual-entailment-verifier-v5-unique",
  "contextual-entailment-verifier-v6",
])("rechecks multi-source %s claims without aging alternatives or context links", async (old) => {
  db.exec("INSERT INTO documents VALUES('place','At the observatory.','v1')");
  for (const kind of ["joint", "either", "context"] as const) {
    const item: KnowledgeProposal = {
      ...page(kind, "wiki", "source:record source:place"),
      inputVersions: { "source:record": "v1", "source:place": "v1" },
      claims: [
        {
          id: "trial",
          supportLogic: kind === "either" ? "any" : "all",
          relations: { "source:place": kind === "context" ? "context" : "supports" },
        },
      ],
    };
    await brain.save(item);
  }
  db.prepare("UPDATE knowledge_claims SET verifier=?").run(old);
  expect(due()).toEqual(["joint"]);
  for (const id of ["joint", "either", "context"])
    expect(brain.reference("wiki:" + id + "#claim:trial").verified).toBe(id !== "joint");
});
