// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLabTable, setLabFlag } from "../../lab/store.js";
import { COGNITION_AUTHORED_SOURCES } from "../cognition-authored.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { ledgerScans, queryPlan, recordStatements } from "./test-utils.js";
import { reconsiderPublishedRetrieval } from "./retrieval-reconsideration.js";
import { completeOrganizationBatch } from "./organization-writer.js";
import { recordKnowledgeSourceDeletion, advanceKnowledgeCascade } from "./storage-invalidation.js";
import { createKnowledgeTables, getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { knowledgeCueTicket, prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import {
  KNOWLEDGE_DISCOVERY_POLICY,
  recordKnowledgeCoverage,
  assertCandidateGrounded,
} from "./discovery.js";
import {
  selectOrganizationCohort,
  createOrganizationCohort,
  completeOrganizationCohort,
  completeOrganizationCohortResult,
  getOrganizationCohortForBatch,
  abandonOrganizationCohort,
  isOrganizationCohortCurrent,
  narrowOrganizationSelection,
  newSubjectCohortTally,
  readOrganizationCohortSummary,
  gateOrganizationSources,
} from "./organization-cohorts.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  createLabTable(db);
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,content_hash TEXT,metadata TEXT)",
  );
  db.exec("CREATE TABLE removed_sources(id TEXT PRIMARY KEY)");
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
});
function evidence(id: string, policy = KNOWLEDGE_DISCOVERY_POLICY) {
  db.prepare("INSERT INTO documents(id,source_id,content_hash,metadata) VALUES(?,?,?,'{}')").run(
    id,
    `source-${id}`,
    "v1",
  );
  recordKnowledgeCoverage(
    db,
    {
      subjectId: id,
      inputRevision: "v1",
      phase: "organization",
      policyVersion: policy,
      status: "considered",
    },
    1,
  );
}
function select(now = 100) {
  return selectOrganizationCohort(db, { now, intervalMs: 100, retryMs: 500 });
}
function admit(now = 100, id = "cohort", selection = select(now)!) {
  db.prepare(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,?,'routine','pending',?,?)",
  ).run(`batch-${id}`, `run-${id}`, "fingerprint", now, now);
  expect(
    createOrganizationCohort(
      db,
      { ...selection, id, batchId: `batch-${id}`, intervalMs: 100, retryMs: 500 },
      now,
    ),
  ).toBe(true);
  return getOrganizationCohortForBatch(db, `batch-${id}`)!;
}
function finish(now = 110) {
  const cohort = getOrganizationCohortForBatch(db, "batch-cohort")!;
  const completed = completeOrganizationCohort(
    db,
    {
      id: cohort.id,
      batchId: cohort.batchId,
      inputFingerprint: cohort.inputFingerprint,
      outcome: "no_page",
      reasonCode: "insufficient_shared_context",
      retryAt: 1000,
    },
    now,
  );
  if (completed)
    db.prepare("UPDATE knowledge_batches SET status='completed' WHERE id=?").run(cohort.batchId);
  return completed;
}
describe("withdrawing low-worth evidence from organization", () => {
  it("keeps members eligible if Tasks changed since the lookup", () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", false);
    evidence("a");
    const lookup = {
      sourceVersions: { a: "v1" },
      cueTicket: knowledgeCueTicket(db)!,
      tasksEnabled: false,
    };
    setLabFlag(db, "tasks", true);
    expect(gateOrganizationSources(db, lookup, 50)).toBeNull();
    expect(
      db.prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='a'").get(),
    ).toEqual({ status: "considered" });
    expect(gateOrganizationSources(db, { ...lookup, tasksEnabled: true }, 51)).toBe(1);
  });

  it("cannot withdraw evidence after a page was added, even after its cues finished publishing", () => {
    evidence("a");
    const old = {
      sourceVersions: { a: "v1" },
      cueTicket: knowledgeCueTicket(db)!,
      tasksEnabled: false,
    };
    saveKnowledgeNode(
      db,
      {
        id: "workshop",
        kind: "wiki",
        title: "Workshop",
        markdown: '<claim id="plan" refs="">Is the workshop confirmed?</claim>',
        expectedRevision: 0,
        inputVersions: {},
        claims: [{ id: "plan", modality: "question", epistemicStatus: "unsupported" }],
      },
      42,
    );
    expect(knowledgeCueTicket(db)).toBeNull();
    expect(gateOrganizationSources(db, old, 50)).toBeNull();
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    expect(gateOrganizationSources(db, old, 51)).toBeNull();
    expect(gateOrganizationSources(db, { ...old, cueTicket: knowledgeCueTicket(db)! }, 52)).toBe(1);
  });

  it("gates only the organization coverage of the named revisions, so no cohort selects them", () => {
    for (const id of ["a", "b", "c"]) evidence(id);
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "a",
        inputRevision: "v1",
        phase: "interpretation",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      1,
    );
    const cueTicket = knowledgeCueTicket(db)!;
    expect(
      gateOrganizationSources(
        db,
        { sourceVersions: { a: "v1", b: "older" }, cueTicket, tasksEnabled: false },
        50,
      ),
    ).toBe(1);
    const coverage = db
      .prepare(
        "SELECT subject_id AS id,phase,status FROM knowledge_discovery_coverage ORDER BY subject_id,phase",
      )
      .all();
    expect(coverage).toEqual([
      { id: "a", phase: "interpretation", status: "considered" },
      { id: "a", phase: "organization", status: "gated" },
      { id: "b", phase: "organization", status: "considered" },
      { id: "c", phase: "organization", status: "considered" },
    ]);
    expect(Object.keys(select()!.sourceVersions).sort()).toEqual(["b", "c"]);
    // Gating again changes nothing.
    expect(
      gateOrganizationSources(
        db,
        { sourceVersions: { a: "v1" }, cueTicket, tasksEnabled: false },
        60,
      ),
    ).toBe(0);
  });
});

describe("bounded joint organization cohorts", () => {
  it("requires two current previously considered readable inputs and caps membership", () => {
    evidence("only");
    expect(select()).toBeNull();
    evidence("old-policy", "older-policy");
    evidence("private");
    db.prepare("INSERT INTO removed_sources VALUES(?)").run("source-private");
    expect(select()).toBeNull();
    for (let i = 0; i < 12; i++) evidence(`evidence-${i}`);
    const selection = select()!;
    expect(Object.keys(selection.sourceVersions)).toHaveLength(8);
    expect(selection.sourceVersions).not.toHaveProperty("private");
    expect(selection.sourceVersions).not.toHaveProperty("old-policy");
    expect(select()).toEqual(selection);
  });
  it("settles a no-page decision and lets one new input reuse prior context after cadence", () => {
    evidence("a");
    evidence("b");
    admit();
    expect(select(300)).toBeNull();
    expect(finish()).toBe(true);
    expect(select(300)).toBeNull();
    evidence("c");
    expect(select(199)).toBeNull();
    const next = select(200)!;
    expect(next.sourceVersions).toHaveProperty("c", "v1");
    expect(Object.keys(next.sourceVersions)).toHaveLength(2);
    expect(select(1000)?.sourceVersions).toEqual({ a: "v1", b: "v1", c: "v1" });
  });
  it("keeps active work exclusive but treats a prior policy's completed cohort as fresh", () => {
    evidence("a");
    evidence("b");
    const first = admit();
    expect(select(101)).toBeNull();
    expect(finish()).toBe(true);
    db.exec("UPDATE knowledge_organization_cohorts SET policy_version='older-policy'");
    const next = select(112)!;
    expect(next.sourceVersions).toEqual(first.sourceVersions);
    admit(112, "current", next);
  });
  it("checks first-pass membership once before opening a document, even for due repeats", () => {
    evidence("a");
    evidence("b");
    const first = admit();
    expect(finish()).toBe(true);
    // Let the retry become due before the repeat cadence opens.
    db.exec("UPDATE knowledge_organization_cohorts SET retry_at=150");
    const { statements, stop } = recordStatements(db);
    expect(select(199)).toBeNull();
    stop();
    const reads = [...statements].filter(([sql]) =>
      sql.includes("FROM knowledge_discovery_coverage"),
    );
    expect(reads).toHaveLength(1);
    const [sql, args] = reads[0]!;
    expect(sql).not.toContain("knowledge_batches");
    const plan = queryPlan(db, sql, args);
    const probes = plan.filter((step) => step.includes("knowledge_organization_member_version"));
    expect(probes).toHaveLength(1);
    expect(plan.findIndex((step) => step.startsWith("SEARCH d "))).toBeGreaterThan(
      plan.indexOf(probes[0]!),
    );
    expect(select(200)?.sourceVersions).toEqual(first.sourceVersions);
  });
  it("drains more than eight first-pass inputs without the repeat cadence gap", () => {
    for (let i = 0; i < 10; i++) evidence(`fresh-${i}`);
    const first = admit();
    expect(Object.keys(first.sourceVersions)).toHaveLength(8);
    expect(select(101)).toBeNull();
    expect(finish()).toBe(true);
    const second = admit(111, "second");
    expect(Object.keys(second.sourceVersions)).toHaveLength(2);
    expect(Object.keys(second.sourceVersions).every((id) => !(id in first.sourceVersions))).toBe(
      true,
    );
    expect(select(120)).toBeNull();
  });
  it("rechecks global ownership and initial eligibility after selection", () => {
    evidence("c");
    evidence("d");
    const disjointSelection = select()!;
    evidence("a");
    evidence("b");
    const selectedBeforeAdmission = selectOrganizationCohort(db, {
      now: 100,
      intervalMs: 100,
      retryMs: 500,
      limit: 2,
    })!;
    expect(selectedBeforeAdmission.sourceVersions).toEqual({ a: "v1", b: "v1" });
    admit(100, "cohort", selectedBeforeAdmission);
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('raced-batch','raced-run','fp','routine','pending',1,1)",
    );
    const raced = { id: "raced", batchId: "raced-batch", intervalMs: 100, retryMs: 500 };
    // Even a disjoint fresh selection cannot overlap another active cohort.
    expect(select(101)).toBeNull();
    expect(createOrganizationCohort(db, { ...raced, ...disjointSelection }, 101)).toBe(false);
    expect(finish()).toBe(true);
    // A stale selection is no longer initial after a competing admission.
    expect(createOrganizationCohort(db, { ...raced, ...selectedBeforeAdmission }, 111)).toBe(false);
    expect(createOrganizationCohort(db, { ...raced, ...disjointSelection }, 111)).toBe(true);
  });
  it("excludes sources whose maintenance work is already pending", () => {
    evidence("a");
    evidence("b");
    db.exec(
      "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status) VALUES('work','a','source','review','v1',1,'routine',1,1,1,'pending')",
    );
    expect(select()).toBeNull();
  });
  it("rejects maintenance ownership acquired after selection", () => {
    evidence("a");
    evidence("b");
    const selection = select()!;
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('new-batch','new-run','fp','routine','pending',1,1)",
    );
    db.exec(
      "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status) VALUES('work','a','source','review','v1',1,'routine',1,1,1,'pending')",
    );
    expect(
      createOrganizationCohort(
        db,
        { ...selection, id: "raced", batchId: "new-batch", intervalMs: 100, retryMs: 500 },
        100,
      ),
    ).toBe(false);
    expect(getOrganizationCohortForBatch(db, "new-batch")).toBeNull();
  });
  it.each(["changed", "deleted", "private"])(
    "rejects %s evidence at admission and at completion",
    (change) => {
      evidence("a");
      evidence("b");
      const selection = select()!;
      const cohort = admit();
      if (change === "changed") db.exec("UPDATE documents SET content_hash='v2' WHERE id='a'");
      if (change === "deleted") db.exec("DELETE FROM documents WHERE id='a'");
      if (change === "private") db.exec("INSERT INTO removed_sources VALUES('source-a')");
      expect(isOrganizationCohortCurrent(db, cohort)).toBe(false);
      expect(finish()).toBe(false);
      expect(
        createOrganizationCohort(
          db,
          { ...selection, id: "other", batchId: "other", intervalMs: 0, retryMs: 500 },
          200,
        ),
      ).toBe(false);
      expect(getOrganizationCohortForBatch(db, cohort.batchId)?.status).toBe("pending");
      expect(abandonOrganizationCohort(db, cohort.batchId, 200)).toBe(true);
      expect(getOrganizationCohortForBatch(db, cohort.batchId)?.status).toBe("abandoned");
    },
  );
  it("abandonment advances no review ledger but retains admission cadence", () => {
    evidence("a");
    evidence("b");
    const cohort = admit();
    abandonOrganizationCohort(db, cohort.batchId, 110);
    expect(select(199)).toBeNull();
    expect(select(200)).not.toBeNull();
  });
  it("erases cohort reasons and membership through bounded source privacy cleanup", () => {
    evidence("a");
    evidence("b");
    admit();
    expect(finish()).toBe(true);
    expect(
      db.prepare("SELECT outcome_json FROM knowledge_organization_cohorts").get(),
    ).toBeTruthy();
    recordKnowledgeSourceDeletion(db, "a", 200);
    expect(db.prepare("SELECT * FROM knowledge_organization_cohorts").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM knowledge_organization_members").all()).toEqual([]);
    expect(getOrganizationCohortForBatch(db, "batch-cohort")).toBeNull();
    expect(advanceKnowledgeCascade(db, 10, 201).pending).toBe(false);
  });
  it("only accepts organized pages at the read revision with relevant current support", () => {
    evidence("a");
    evidence("b");
    const cohort = admit();
    const save = (id: string, sourceId: string, relation: "supports" | "context" = "supports") =>
      saveKnowledgeNode(
        db,
        {
          id,
          kind: "wiki",
          title: "Workshop reference",
          markdown: `<claim id="fact" refs="source:${sourceId}">The workshop is planned.</claim>`,
          expectedRevision: 0,
          inputVersions: { [`source:${sourceId}`]: "v1" },
          claims: [{ id: "fact", relations: { [`source:${sourceId}`]: relation } }],
        },
        101,
      );
    evidence("unrelated");
    save("unrelated-wiki", "unrelated");
    save("context-wiki", "a", "context");
    save("relevant-wiki", "a");
    const complete = (id: string, versions?: Record<string, number>) =>
      completeOrganizationCohort(
        db,
        {
          id: cohort.id,
          batchId: cohort.batchId,
          inputFingerprint: cohort.inputFingerprint,
          outcome: "organized",
          reasonCode: "already_organized",
          targetIds: [id],
          targetVersions: versions,
          retryAt: 1000,
        },
        110,
      );
    const sharedBudget = { remaining: 3 };
    assertCandidateGrounded(db, "relevant-wiki", ["a"], sharedBudget);
    expect(sharedBudget.remaining).toBe(1);
    expect(() => assertCandidateGrounded(db, "relevant-wiki", ["a"], sharedBudget)).toThrow(
      "bounded traversal budget",
    );
    expect(complete("unrelated-wiki", { "unrelated-wiki": 1 })).toBe(false);
    expect(complete("context-wiki", { "context-wiki": 1 })).toBe(false);
    expect(complete("relevant-wiki")).toBe(false);
    expect(complete("relevant-wiki", { "relevant-wiki": 2 })).toBe(false);
    expect(complete("relevant-wiki", { "relevant-wiki": 1, extra: 1 })).toBe(false);
    expect(complete("relevant-wiki", { "relevant-wiki": 1 })).toBe(true);
  });
  it.each(["changed", "deleted"])(
    "rejects a target whose other evidence was %s even when cohort evidence stayed current",
    (state) => {
      evidence("a");
      evidence("b");
      const cohort = admit();
      evidence("additional");
      saveKnowledgeNode(
        db,
        {
          id: "wiki",
          kind: "wiki",
          title: "Workshop",
          expectedRevision: 0,
          markdown:
            '<claim id="fact" refs="source:a source:additional">The workshop is planned.</claim>',
          inputVersions: { "source:a": "v1", "source:additional": "v1" },
          claims: [
            { id: "fact", relations: { "source:a": "supports", "source:additional": "supports" } },
          ],
        },
        101,
      );
      if (state === "changed")
        db.exec("UPDATE documents SET content_hash='v2' WHERE id='additional'");
      else recordKnowledgeSourceDeletion(db, "additional", 102);
      expect(isOrganizationCohortCurrent(db, cohort)).toBe(true);
      expect(
        completeOrganizationCohort(
          db,
          {
            id: cohort.id,
            batchId: cohort.batchId,
            inputFingerprint: cohort.inputFingerprint,
            outcome: "organized",
            reasonCode: "already_organized",
            targetIds: ["wiki"],
            targetVersions: { wiki: 1 },
            retryAt: 1000,
          },
          110,
        ),
      ).toBe(false);
    },
  );
  it("keeps an organized reason when a target's evidence outside the cohort is deleted", () => {
    evidence("a");
    evidence("b");
    const cohort = admit();
    evidence("additional");
    saveKnowledgeNode(
      db,
      {
        id: "wiki",
        kind: "wiki",
        title: "Workshop",
        expectedRevision: 0,
        markdown:
          '<claim id="fact" refs="source:a source:additional">The workshop is planned.</claim>',
        inputVersions: { "source:a": "v1", "source:additional": "v1" },
        claims: [
          { id: "fact", relations: { "source:a": "supports", "source:additional": "supports" } },
        ],
      },
      101,
    );
    expect(
      completeOrganizationCohort(
        db,
        {
          id: cohort.id,
          batchId: cohort.batchId,
          inputFingerprint: cohort.inputFingerprint,
          outcome: "organized",
          reasonCode: "new_context_published",
          targetIds: ["wiki"],
          targetVersions: { wiki: 1 },
          retryAt: 1000,
        },
        110,
      ),
    ).toBe(true);
    expect(db.prepare("SELECT node_id FROM knowledge_organization_targets").all()).toEqual([
      { node_id: "wiki" },
    ]);
    recordKnowledgeSourceDeletion(db, "additional", 200);
    // The target page survives as stale, so the cohort that placed it does too.
    expect(getKnowledgeNode(db, "wiki")?.validity).toBe("stale");
    expect(getOrganizationCohortForBatch(db, cohort.batchId)).not.toBeNull();
    expect(db.prepare("SELECT node_id FROM knowledge_organization_targets").all()).toEqual([
      { node_id: "wiki" },
    ]);
  });
  it("checks cohort identity, disposition and retry before accepting completion", () => {
    evidence("a");
    evidence("b");
    const cohort = admit();
    const input = {
      id: cohort.id,
      batchId: cohort.batchId,
      inputFingerprint: cohort.inputFingerprint,
      outcome: "no_page" as const,
      reasonCode: "insufficient_evidence" as const,
      retryAt: 1000,
    };
    expect(completeOrganizationCohort(db, { ...input, inputFingerprint: "wrong" }, 110)).toBe(
      false,
    );
    expect(completeOrganizationCohort(db, { ...input, reasonCode: "already_organized" }, 110)).toBe(
      false,
    );
    expect(completeOrganizationCohort(db, { ...input, targetIds: ["wiki"] }, 110)).toBe(false);
    expect(
      completeOrganizationCohort(
        db,
        { ...input, outcome: "deferred", targetVersions: { wiki: 1 } },
        110,
      ),
    ).toBe(false);
    expect(completeOrganizationCohort(db, { ...input, retryAt: 100 }, 110)).toBe(false);
    expect(
      completeOrganizationCohort(
        db,
        { ...input, outcome: "organized", targetIds: ["missing"] },
        110,
      ),
    ).toBe(false);
    expect(
      completeOrganizationCohort(db, { ...input, outcome: "deferred", retryAt: 500 }, 110),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed' WHERE id=?").run(cohort.batchId);
    expect(select(499)).toBeNull();
    expect(select(500)).not.toBeNull();
  });
});

it("reports missing cohort grounding separately from current target or source revisions", () => {
  evidence("cohort-a");
  evidence("cohort-b");
  const cohort = admit();
  evidence("outside-context");
  const page = saveKnowledgeNode(
    db,
    {
      id: "archive-index",
      kind: "wiki",
      title: "Archive cabinet reference",
      expectedRevision: 0,
      markdown:
        '<claim id="location" refs="source:outside-context">The archive cabinet is on the upper floor.</claim>',
      inputVersions: { "source:outside-context": "v1" },
    },
    101,
  );
  const input = {
    id: cohort.id,
    batchId: cohort.batchId,
    inputFingerprint: cohort.inputFingerprint,
    outcome: "organized" as const,
    reasonCode: "existing_context_updated" as const,
    targetIds: [page.node.id],
    targetVersions: { [page.node.id]: page.node.revision },
    retryAt: 1000,
  };
  expect(completeOrganizationCohortResult(db, input, 110)).toEqual({
    accepted: false,
    reason: "grounding",
  });
  expect(getOrganizationCohortForBatch(db, cohort.batchId)?.status).toBe("pending");
  expect(
    completeOrganizationCohortResult(db, { ...input, targetVersions: { [page.node.id]: 99 } }, 110),
  ).toEqual({ accepted: false, reason: "target" });
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='cohort-a'").run();
  expect(completeOrganizationCohortResult(db, input, 110)).toEqual({
    accepted: false,
    reason: "snapshot",
  });
});

it("gives a grounded refusal actionable no-page recovery without weakening the writer fence", () => {
  evidence("cohort-a");
  evidence("cohort-b");
  const cohort = admit();
  evidence("outside-context");
  saveKnowledgeNode(
    db,
    {
      id: "archive-index",
      kind: "wiki",
      title: "Archive cabinet reference",
      expectedRevision: 0,
      markdown:
        '<claim id="location" refs="source:outside-context">The archive cabinet is on the upper floor.</claim>',
      inputVersions: { "source:outside-context": "v1" },
    },
    101,
  );
  const input = {
    id: cohort.id,
    batchId: cohort.batchId,
    runId: "run-cohort",
    inputFingerprint: cohort.inputFingerprint,
    outcome: "organized" as const,
    reasonCode: "existing_context_updated" as const,
    targetIds: ["archive-index"],
    targetVersions: { "archive-index": 1 },
    retryAt: 1000,
  };
  let refusal: unknown;
  try {
    completeOrganizationBatch(db, input, 110);
  } catch (error) {
    refusal = error;
  }
  expect(refusal).toMatchObject({
    code: "claim_invalid",
    message: expect.stringContaining("lack actual claim supports"),
  });
  expect((refusal as Error).message).toContain(
    "Do not pad support references or guess targetVersions",
  );
  expect(
    completeOrganizationBatch(
      db,
      {
        ...input,
        outcome: "no_page",
        reasonCode: "insufficient_shared_context",
        targetIds: [],
        targetVersions: {},
      },
      110,
    ),
  ).toBe(true);
  expect(getOrganizationCohortForBatch(db, cohort.batchId)?.status).toBe("completed");
  expect(
    db
      .prepare("SELECT COUNT(*) AS count FROM knowledge_organization_targets WHERE cohort_id=?")
      .get(cohort.id),
  ).toEqual({ count: 0 });
});

describe("publication-backed joint reconsideration", () => {
  const boundary = "2027-03-02T10:00:00.000Z";
  function incompletePair() {
    evidence("a");
    evidence("b");
    db.prepare("UPDATE knowledge_discovery_coverage SET retrieval_boundary=?").run(boundary);
    admit();
    expect(finish()).toBe(true);
  }
  it("reopens the joint decision before ordinary cadence and consumes that retry once", () => {
    incompletePair();
    expect(select(120)).toBeNull();
    expect(
      reconsiderPublishedRetrieval(
        db,
        { publishedThrough: "2027-03-02T09:00:00.000Z", limit: 8 },
        120,
      ),
    ).toBe(0);
    expect(select(120)).toBeNull();
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 121)).toBe(3);
    // The source debt has been consumed; the joint debt is independently durable.
    expect(
      db
        .prepare(
          "SELECT retrieval_boundary,retrieval_reconsider_at FROM knowledge_organization_cohorts WHERE id='cohort'",
        )
        .get(),
    ).toEqual({ retrieval_boundary: boundary, retrieval_reconsider_at: 121 });
    const retry = select(121)!;
    expect(retry.sourceVersions).toEqual({ a: "v1", b: "v1" });
    const replacement = admit(121, "published-retry", retry);
    expect(
      db
        .prepare(
          "SELECT retrieval_reconsider_at FROM knowledge_organization_cohorts WHERE id='cohort'",
        )
        .get(),
    ).toEqual({ retrieval_reconsider_at: null });
    expect(
      completeOrganizationCohort(
        db,
        {
          retrievalBoundary: "2027-03-02T12:00:00.000Z",
          id: replacement.id,
          batchId: replacement.batchId,
          inputFingerprint: replacement.inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: 1000,
        },
        122,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    createKnowledgeWorkTables(db);
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 123)).toBe(0);
    expect(
      reconsiderPublishedRetrieval(
        db,
        { publishedThrough: "2027-03-02T12:00:00.000Z", limit: 8 },
        124,
      ),
    ).toBe(0);
    expect(select(300)).toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_organization_cohorts").get()).toEqual({
      n: 2,
    });
  });
  it("captures a run search gap after individual source completion", () => {
    evidence("a");
    evidence("b");
    const cohort = admit();
    expect(
      completeOrganizationCohort(
        db,
        {
          id: cohort.id,
          batchId: cohort.batchId,
          inputFingerprint: cohort.inputFingerprint,
          outcome: "deferred",
          reasonCode: "awaiting_more_evidence",
          retryAt: 1000,
          retrievalBoundary: boundary,
        },
        110,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 120)).toBe(1);
    expect(select(120)?.sourceVersions).toEqual({ a: "v1", b: "v1" });
  });
  it.each(["changed", "deleted", "removed"])("does not revive a %s member revision", (change) => {
    incompletePair();
    if (change === "changed") db.exec("UPDATE documents SET content_hash='v2' WHERE id='a'");
    if (change === "deleted") db.exec("DELETE FROM documents WHERE id='a'");
    if (change === "removed") db.exec("INSERT INTO removed_sources VALUES('source-a')");
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 120);
    expect(select(120)).toBeNull();
    expect(
      db.prepare("SELECT retrieval_reconsider_at FROM knowledge_organization_cohorts").get(),
    ).toEqual({ retrieval_reconsider_at: null });
  });
  it("does not reset an unrelated cohort that did not search an incomplete view", () => {
    incompletePair();
    evidence("c");
    evidence("d");
    const unrelated = admit(120, "unrelated", select(120)!);
    expect(
      completeOrganizationCohort(
        db,
        {
          id: unrelated.id,
          batchId: unrelated.batchId,
          inputFingerprint: unrelated.inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: 1000,
        },
        125,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed' WHERE id=?").run(unrelated.batchId);
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 130)).toBe(3);
    expect(
      db
        .prepare(
          "SELECT id FROM knowledge_organization_cohorts WHERE retrieval_reconsider_at IS NOT NULL",
        )
        .all(),
    ).toEqual([{ id: "cohort" }]);
    expect(select(130)?.sourceVersions).toEqual({ a: "v1", b: "v1" });
  });

  it("coalesces duplicate historical fingerprints within bounded releases", () => {
    incompletePair();
    const repeat = admit(1001, "historical-repeat", select(1001)!);
    expect(
      completeOrganizationCohort(
        db,
        {
          id: repeat.id,
          batchId: repeat.batchId,
          inputFingerprint: repeat.inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: 5000,
        },
        1002,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 1 }, 1003);
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 1 }, 1004);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM knowledge_organization_cohorts WHERE retrieval_reconsider_at IS NOT NULL",
        )
        .get(),
    ).toEqual({ n: 1 });
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 1 }, 1005)).toBe(
      0,
    );
  });
  it("allows changed source versions a fresh fingerprint and publication retry", () => {
    incompletePair();
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 120);
    db.exec("UPDATE documents SET content_hash='v2' WHERE id='a'");
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "a",
        inputRevision: "v2",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
        retrievalBoundary: "2027-03-02T12:00:00.000Z",
      },
      130,
    );
    const revised = admit(300, "revised", select(300)!);
    expect(revised.sourceVersions).toEqual({ a: "v2", b: "v1" });
    expect(
      completeOrganizationCohort(
        db,
        {
          id: revised.id,
          batchId: revised.batchId,
          inputFingerprint: revised.inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: 5000,
        },
        310,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    expect(
      reconsiderPublishedRetrieval(
        db,
        { publishedThrough: "2027-03-02T12:00:00.000Z", limit: 8 },
        320,
      ),
    ).toBe(2);
    expect(select(320)?.inputFingerprint).toBe(revised.inputFingerprint);
  });

  it("retains exact-group debt when the configured selection limit shrinks", () => {
    evidence("a");
    evidence("b");
    evidence("c");
    db.prepare("UPDATE knowledge_discovery_coverage SET retrieval_boundary=?").run(boundary);
    admit();
    expect(finish()).toBe(true);
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 120);
    expect(
      selectOrganizationCohort(db, { now: 120, limit: 2, intervalMs: 100, retryMs: 500 }),
    ).toBeNull();
    expect(
      db
        .prepare(
          "SELECT retrieval_reconsider_at FROM knowledge_organization_cohorts WHERE id='cohort'",
        )
        .get(),
    ).toEqual({ retrieval_reconsider_at: 120 });
    expect(
      Object.keys(
        selectOrganizationCohort(db, { now: 120, limit: 3, intervalMs: 100, retryMs: 500 })!
          .sourceVersions,
      ),
    ).toEqual(["a", "b", "c"]);
  });

  it("backfills legacy joint debt from current members without recreating released debt on restart", () => {
    incompletePair();
    db.exec(`DROP INDEX knowledge_organization_retrieval_pending;
      DROP INDEX knowledge_organization_retrieval_due;
      DROP INDEX knowledge_organization_retrieval_identity;
      ALTER TABLE knowledge_organization_cohorts DROP COLUMN retrieval_boundary;
      ALTER TABLE knowledge_organization_cohorts DROP COLUMN retrieval_reconsidered;
      ALTER TABLE knowledge_organization_cohorts DROP COLUMN retrieval_reconsider_at;`);
    createKnowledgeWorkTables(db);
    expect(
      db.prepare("SELECT retrieval_boundary FROM knowledge_organization_cohorts").get(),
    ).toEqual({ retrieval_boundary: boundary });
    reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 120);
    createKnowledgeWorkTables(db);
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: boundary, limit: 8 }, 121)).toBe(0);
  });
});

describe("excluded sources", () => {
  it("never selects a document from a source excluded from the Brain", () => {
    for (const id of ["a", "b", "c"]) evidence(id);
    expect(Object.keys(select()!.sourceVersions).sort()).toEqual(["a", "b", "c"]);
    const selection = selectOrganizationCohort(db, {
      now: 100,
      intervalMs: 100,
      retryMs: 500,
      excludedSources: ["source-b"],
    })!;
    expect(Object.keys(selection.sourceVersions).sort()).toEqual(["a", "c"]);
  });
});

describe("subject cohorts for important outcomes without a page", () => {
  const DAY = 86_400_000;
  const NOW = 200 * DAY;
  beforeEach(() => {
    createBriefsStorageTables(db);
    db.exec("CREATE TABLE people(id TEXT PRIMARY KEY,is_self BOOLEAN DEFAULT FALSE)");
    db.prepare("INSERT INTO people VALUES('me',1)").run();
  });
  function outcome(
    id: string,
    importance: number,
    docs: string[],
    people: string[] = [],
    state = "open",
    lastUpdate = NOW - DAY,
  ) {
    db.prepare(
      `INSERT INTO open_loops(id,created_by_run,state,confidence,importance,title,created_at,last_update)
      VALUES(?,'fixture',?,0.9,?,?,?,?)`,
    ).run(id, state, importance, `Outcome ${id}`, lastUpdate, lastUpdate);
    for (const doc of docs) {
      if (!db.prepare("SELECT 1 FROM documents WHERE id=?").get(doc)) evidence(doc);
      db.prepare("INSERT INTO open_loop_docs VALUES(?,?)").run(id, doc);
    }
    for (const person of people)
      db.prepare("INSERT INTO open_loop_people VALUES(?,?,'involved')").run(id, person);
  }
  function selectSubject(now = NOW) {
    return selectOrganizationCohort(db, {
      now,
      intervalMs: 100 * DAY,
      retryMs: 30 * DAY,
      subjectIntervalMs: DAY,
    });
  }
  function admitSubject(now = NOW, id = "subject-cohort") {
    const selection = selectSubject(now)!;
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,?,'routine','pending',?,?)",
    ).run(`batch-${id}`, `run-${id}`, "fingerprint", now, now);
    expect(
      createOrganizationCohort(
        db,
        {
          ...selection,
          id,
          batchId: `batch-${id}`,
          intervalMs: 100 * DAY,
          retryMs: 30 * DAY,
          subjectIntervalMs: DAY,
        },
        now,
      ),
    ).toBe(true);
    return getOrganizationCohortForBatch(db, `batch-${id}`)!;
  }

  it("groups an important uncovered matter's outcomes by a specific person, anchored on the most important", () => {
    outcome("memorial", 0.85, ["vet-invoice", "memorial-proof"], ["sitter"]);
    outcome("thank-sitter", 0.6, ["sitter-message"], ["sitter", "me"]);
    outcome("minor", 0.3, ["newsletter"], ["sitter"]);
    const selection = selectSubject()!;
    expect(selection.subjectLoopId).toBe("memorial");
    expect(Object.keys(selection.sourceVersions).sort()).toEqual([
      "memorial-proof",
      "sitter-message",
      "vet-invoice",
    ]);
    const cohort = admitSubject();
    expect(cohort.subjectLoopId).toBe("memorial");
  });

  it("does not join matters through the owner or a person on many outcomes", () => {
    outcome("party", 0.9, ["party-rsvp", "party-venue"], ["partner"]);
    for (let i = 0; i < 6; i++) outcome(`errand-${i}`, 0.7, [`errand-doc-${i}`], ["partner", "me"]);
    const selection = selectSubject()!;
    expect(selection.subjectLoopId).toBe("party");
    expect(Object.keys(selection.sourceVersions).sort()).toEqual(["party-rsvp", "party-venue"]);
  });

  it("seeks links of eligible outcomes only but counts a contact's distinct outcomes across the full history", () => {
    for (let i = 0; i < 65; i++)
      outcome(
        `archived-${i}`,
        0.8,
        [`old-${i}`],
        ["frequent", ...(i < 4 ? ["rare"] : [])],
        "dismissed",
      );
    outcome("north", 0.95, ["a"], ["frequent", "rare"]);
    outcome("south", 0.85, ["b"], ["rare"]);
    outcome("west", 0.9, ["c"], ["frequent"]);
    // Two roles on one outcome must still count once toward the six-outcome ceiling.
    db.exec("INSERT INTO open_loop_people VALUES('north','rare','actor')");
    const { statements, stop } = recordStatements(db);
    try {
      expect(selectSubject()?.sourceVersions).toEqual({ a: "v1", b: "v1" });
    } finally {
      stop();
    }
    expect(ledgerScans(db, statements, ["open_loop_people", "open_loop_docs"])).toEqual([]);
    const [sql, args] = [...statements].find(([statement]) =>
      statement.includes("'person:'||p.person_id"),
    )!;
    expect(JSON.parse(String(args[0]))).toHaveLength(3);
    const plan = queryPlan(db, sql, args);
    expect(plan).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/SEARCH d .*\(loop_id=\?\)/),
        expect.stringMatching(/SEARCH p .*\(loop_id=\?\)/),
        expect.stringMatching(/SEARCH q .*\(person_id=\?\)/),
      ]),
    );
  });

  it("skips outcomes a wiki already cites, unimportant or stale ones, and ranks larger matters first", () => {
    // Each excluded matter has two outcomes, so it would outrank the threads if selected.
    outcome("covered", 0.95, ["covered-a", "covered-b"], ["covered-person"]);
    outcome("covered-2", 0.95, ["covered-c"], ["covered-person"]);
    saveKnowledgeNode(
      db,
      {
        id: "covering-page",
        kind: "wiki",
        title: "Covered matter",
        markdown: '<claim id="c" refs="source:covered-a">The matter is covered.</claim>',
        expectedRevision: 0,
        inputVersions: { "source:covered-a": "v1" },
      },
      NOW,
    );
    outcome("covered-3", 0.95, ["covered-d"], ["covered-person"]);
    db.prepare("INSERT INTO open_loop_docs VALUES('covered-3','covered-a')").run();
    outcome("stale", 0.95, ["stale-a", "stale-b"], ["stale-person"], "open", NOW - 200 * DAY);
    outcome("stale-2", 0.95, ["stale-c"], ["stale-person"], "open", NOW - 200 * DAY);
    outcome("dismissed", 0.95, ["dismissed-a"], ["dismissed-person"], "dismissed");
    outcome("dismissed-2", 0.95, ["dismissed-b"], ["dismissed-person"], "dismissed");
    outcome("minor", 0.5, ["minor-a"], ["minor-person"]);
    outcome("minor-2", 0.5, ["minor-b"], ["minor-person"]);
    outcome("minor-3", 0.5, ["minor-c"], ["minor-person"]);
    outcome("single", 0.9, ["single-a", "single-b"]);
    outcome("thread-1", 0.75, ["thread-a", "shared-doc"]);
    outcome("thread-2", 0.75, ["shared-doc", "thread-b"]);
    expect(selectSubject()!.subjectLoopId).toMatch(/^thread-/);
  });

  it("preserves an important subject's review interval on deferral", () => {
    outcome("first", 0.9, ["first-a", "first-b"]);
    const group = admitSubject();
    expect(
      completeOrganizationCohort(
        db,
        {
          id: group.id,
          batchId: group.batchId,
          inputFingerprint: group.inputFingerprint,
          outcome: "deferred",
          reasonCode: "awaiting_more_evidence",
          retryAt: NOW + DAY / 4,
        },
        NOW + 100,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed' WHERE id=?").run(group.batchId);
    expect(selectSubject(NOW + DAY)?.subjectLoopId).toBeUndefined();
    expect(selectSubject(NOW + 30 * DAY - 1)?.subjectLoopId).toBeUndefined();
    expect(selectSubject(NOW + 30 * DAY)?.subjectLoopId).toBe("first");
  });

  it("paces subject cohorts and does not regroup a subject before its retry interval", () => {
    outcome("first", 0.9, ["first-a", "first-b"]);
    outcome("second", 0.8, ["second-a", "second-b"]);
    admitSubject();
    db.prepare("UPDATE knowledge_organization_cohorts SET status='completed'").run();
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    // Within the subject interval no subject is offered; chronological cohorts still are.
    expect(selectSubject(NOW + DAY - 1)?.subjectLoopId).toBeUndefined();
    const next = selectSubject(NOW + DAY)!;
    expect(next.subjectLoopId).toBe("second");
    admitSubject(NOW + DAY, "second-cohort");
    db.prepare("UPDATE knowledge_organization_cohorts SET status='completed'").run();
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    expect(selectSubject(NOW + 2 * DAY)?.subjectLoopId).toBeUndefined();
    expect(selectSubject(NOW + 31 * DAY)?.subjectLoopId).toBe("first");
  });

  it("admits a subject cohort over evidence chronological cohorts already reviewed", () => {
    outcome("matter", 0.9, ["matter-a", "matter-b"]);
    admit(
      NOW,
      "chronological",
      selectOrganizationCohort(db, { now: NOW, intervalMs: 100, retryMs: 30 * DAY })!,
    );
    db.prepare("UPDATE knowledge_organization_cohorts SET status='completed'").run();
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    expect(selectSubject(NOW + 1)?.subjectLoopId).toBe("matter");
    expect(admitSubject(NOW + 1).sourceVersions).toEqual({ "matter-a": "v1", "matter-b": "v1" });
  });
  it("judges every subject, so ones lacking evidence or waiting never hide a lower-ranked one", () => {
    // Thirty higher-ranked matters whose documents were never considered for organization.
    for (let i = 0; i < 30; i++) {
      const loop = `unread-${String(i).padStart(2, "0")}`;
      outcome(loop, 0.95, []);
      for (const doc of [`${loop}-a`, `${loop}-b`]) {
        db.prepare(
          "INSERT INTO documents(id,source_id,content_hash,metadata) VALUES(?,?,?,'{}')",
        ).run(doc, `source-${doc}`, "v1");
        db.prepare("INSERT INTO open_loop_docs VALUES(?,?)").run(loop, doc);
      }
    }
    outcome("waiting", 0.9, ["waiting-a", "waiting-b"]);
    admitSubject();
    db.prepare("UPDATE knowledge_organization_cohorts SET status='completed'").run();
    db.prepare("UPDATE knowledge_batches SET status='completed'").run();
    outcome("readable", 0.7, ["readable-a", "readable-b"]);
    outcome("next", 0.65, ["next-a", "next-b"]);
    const tally = newSubjectCohortTally();
    const selection = selectOrganizationCohort(db, {
      now: NOW + DAY,
      intervalMs: 100 * DAY,
      retryMs: 30 * DAY,
      subjectIntervalMs: DAY,
      subjectTally: tally,
    })!;
    expect(selection.subjectLoopId).toBe("readable");
    expect(tally).toMatchObject({ evaluated: true, waiting: 1, skipped: 0, lackingEvidence: 30 });
    expect(tally).toMatchObject({ lackingDocuments: 60, lackingConsidered: 0 });

    // A subject the caller could not start is passed over for the next one.
    const passed = newSubjectCohortTally();
    expect(
      selectOrganizationCohort(db, {
        now: NOW + DAY,
        intervalMs: 100 * DAY,
        retryMs: 30 * DAY,
        subjectIntervalMs: DAY,
        skipSubjects: new Set(["readable"]),
        subjectTally: passed,
      })!.subjectLoopId,
    ).toBe("next");
    expect(passed.skipped).toBe(1);
  });

  it("counts why no subject started: none important, all covered, or evidence not yet considered", () => {
    const tallied = () => {
      const tally = newSubjectCohortTally();
      selectOrganizationCohort(db, {
        now: NOW,
        intervalMs: 100 * DAY,
        retryMs: 30 * DAY,
        subjectIntervalMs: DAY,
        subjectTally: tally,
      });
      return tally;
    };
    outcome("minor", 0.5, ["minor-a", "minor-b"]);
    expect(tallied()).toMatchObject({ evaluated: true, important: 0, uncovered: 0, subjects: 0 });
    outcome("covered", 0.9, ["covered-a", "covered-b"]);
    saveKnowledgeNode(
      db,
      {
        id: "covering-page",
        kind: "wiki",
        title: "Covered matter",
        markdown: '<claim id="c" refs="source:covered-a">The matter is covered.</claim>',
        expectedRevision: 0,
        inputVersions: { "source:covered-a": "v1" },
      },
      NOW,
    );
    expect(tallied()).toMatchObject({ important: 1, uncovered: 0, subjects: 0 });
    outcome("half-read", 0.9, ["read-a"]);
    db.prepare("INSERT INTO documents VALUES('unread-b','source-unread-b','v1','{}')").run();
    db.prepare("INSERT INTO open_loop_docs VALUES('half-read','unread-b')").run();
    expect(tallied()).toMatchObject({
      important: 2,
      uncovered: 1,
      subjects: 1,
      lackingEvidence: 1,
      lackingDocuments: 2,
      lackingConsidered: 1,
    });
  });

  it("narrows a selection to the sources that fit, keeping its subject and admission", () => {
    outcome("matter", 0.9, ["matter-a", "matter-b", "matter-c"]);
    const selection = selectSubject()!;
    const narrowed = narrowOrganizationSelection(selection, ["matter-a", "matter-b"]);
    expect(narrowed.subjectLoopId).toBe("matter");
    expect(narrowed.sourceVersions).toEqual({ "matter-a": "v1", "matter-b": "v1" });
    expect(narrowed.inputFingerprint).not.toBe(selection.inputFingerprint);
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch-narrow','run-narrow','fingerprint','routine','pending',?,?)",
    ).run(NOW, NOW);
    expect(
      createOrganizationCohort(
        db,
        {
          ...narrowed,
          id: "narrow",
          batchId: "batch-narrow",
          intervalMs: 100 * DAY,
          retryMs: 30 * DAY,
          subjectIntervalMs: DAY,
        },
        NOW,
      ),
    ).toBe(true);
    expect(readOrganizationCohortSummary(db)).toEqual([
      { kind: "subject", status: "pending", outcome: null, count: 1, lastCreatedAt: NOW },
    ]);
  });
});

describe("publication retries that cannot be admitted", () => {
  /** A completed cohort whose published search gap reopens it at `reconsiderAt`. */
  function reopened(id: string, docs: string[], reconsiderAt: number, createdAt = 50) {
    for (const doc of docs) evidence(doc);
    const { sourceVersions, inputFingerprint } = narrowOrganizationSelection(
      { sourceVersions: Object.fromEntries(docs.map((doc) => [doc, "v1"])), inputFingerprint: "" },
      docs,
    );
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,'fingerprint','routine','completed',?,?)",
    ).run(`batch-${id}`, `run-${id}`, createdAt, createdAt);
    db.prepare(
      `INSERT INTO knowledge_organization_cohorts(id,batch_id,input_fingerprint,policy_version,status,retry_at,created_at,updated_at,retrieval_reconsider_at)
      VALUES(?,?,?,?,'completed',10000,?,?,?)`,
    ).run(
      id,
      `batch-${id}`,
      inputFingerprint,
      KNOWLEDGE_DISCOVERY_POLICY,
      createdAt,
      createdAt,
      reconsiderAt,
    );
    for (const doc of docs)
      db.prepare("INSERT INTO knowledge_organization_members VALUES(?,?,'v1')").run(id, doc);
    return { sourceVersions, inputFingerprint };
  }

  it("never reopens a retry with a member parked at its revision", () => {
    reopened("stuck", ["parked-a", "parked-b"], 90);
    expect(select(100)?.publicationRetry).toBe(true);
    db.prepare(
      `INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,last_error)
      VALUES('parked','parked-a','source','review','v1',1,'routine',1,1,1,'deferred','parked')`,
    ).run();
    expect(select(100)?.publicationRetry).toBeUndefined();
  });

  it("admits the selected retry when an earlier one is passed over", () => {
    const first = reopened("first", ["first-a", "first-b"], 90);
    const second = reopened("second", ["second-a", "second-b"], 95, 99);
    const selection = selectOrganizationCohort(db, {
      now: 100,
      intervalMs: 100,
      retryMs: 500,
      skipFingerprints: new Set([first.inputFingerprint]),
    })!;
    expect(selection).toMatchObject({ ...second, publicationRetry: true });
    // Only the retry identity admits it: the cadence and review interval would refuse.
    admit(100, "second-retry", selection);
    const reopenedAt = db.prepare<[], { id: string; at: number | null }>(
      "SELECT id,retrieval_reconsider_at AS at FROM knowledge_organization_cohorts WHERE id IN ('first','second') ORDER BY id",
    );
    expect(reopenedAt.all()).toEqual([
      { id: "first", at: 90 },
      { id: "second", at: null },
    ]);
  });

  it("does not offer chronological inputs the caller passed over", () => {
    evidence("fresh-a");
    evidence("fresh-b");
    const selection = select()!;
    expect(
      selectOrganizationCohort(db, {
        now: 100,
        intervalMs: 100,
        retryMs: 500,
        skipFingerprints: new Set([selection.inputFingerprint]),
      }),
    ).toBeNull();
  });

  it("filters retries on cooldown before applying the release lookup limit", () => {
    const skipped = new Set<string>();
    for (let i = 0; i < 32; i++) {
      const blocked = reopened(`retry-${i}`, [`a-${i}`, `b-${i}`], 60 + i);
      skipped.add(blocked.inputFingerprint);
    }
    const next = reopened("available", ["available-a", "available-b"], 99);
    expect(
      selectOrganizationCohort(db, {
        now: 100,
        intervalMs: 100,
        retryMs: 500,
        skipFingerprints: skipped,
      }),
    ).toEqual({ ...next, publicationRetry: true });
  });

  it("can get past eight consecutive blocked windows without increasing cohort size", () => {
    for (let i = 0; i < 66; i++) evidence(`fresh-${String(i).padStart(2, "0")}`);
    const skipped = new Set<string>();
    const read = () =>
      selectOrganizationCohort(db, {
        now: 100,
        intervalMs: 100,
        retryMs: 500,
        skipFingerprints: skipped,
      });
    for (let i = 0; i < 8; i++) {
      const blocked = read()!;
      expect(Object.keys(blocked.sourceVersions)).toHaveLength(8);
      skipped.add(blocked.inputFingerprint);
    }
    expect(read()?.sourceVersions).toEqual({ "fresh-64": "v1", "fresh-65": "v1" });
  });

  it("tries later windows and a final fresh pair, with the same visibility and active-cohort rules", () => {
    for (const id of ["a", "b", "c", "d", "e", "excluded", "removed"]) evidence(id);
    db.prepare("INSERT INTO removed_sources VALUES(?)").run("source-removed");
    const skipped = new Set<string>();
    const read = () =>
      selectOrganizationCohort(db, {
        now: 100,
        intervalMs: 100,
        retryMs: 500,
        limit: 2,
        skipFingerprints: skipped,
        excludedSources: ["source-excluded"],
      });
    for (const [a, b] of [
      ["a", "b"],
      ["c", "d"],
      ["d", "e"],
    ] as const) {
      const next = read()!;
      expect(next.sourceVersions).toEqual({ [a]: "v1", [b]: "v1" });
      skipped.add(next.inputFingerprint);
    }
    expect(read()).toBeNull();
    skipped.clear();
    const first = read()!;
    skipped.add(first.inputFingerprint);
    const later = read()!;
    admit(100, "first", first);
    expect(read()).toBeNull();
    expect(
      createOrganizationCohort(
        db,
        { ...later, id: "other", batchId: "stale", intervalMs: 100, retryMs: 500 },
        101,
      ),
    ).toBe(false);
  });
});

describe("pairing one fresh original with recent inconclusive evidence", () => {
  const settings = { intervalMs: 100, retryMs: 500, now: 200 };
  function add(id: string, title: string, content: string) {
    evidence(id);
    db.prepare("UPDATE documents SET title=?, content=? WHERE id=?").run(title, content, id);
  }
  beforeEach(() => {
    db.exec(
      "ALTER TABLE documents ADD COLUMN title TEXT; ALTER TABLE documents ADD COLUMN content TEXT",
    );
    add("a", "Behind the scenes", "The theatre has a new light booth.");
    add("b", "sienna canopy | trial", "The linen prototype is in the dye bath.");
    add("z", "Inspection SX-0442", "Request an inspection before assembly.");
  });
  function prior(outcome: "no_page" | "deferred" = "no_page") {
    const cohort = admit();
    expect(
      completeOrganizationCohort(
        db,
        {
          id: cohort.id,
          batchId: cohort.batchId,
          inputFingerprint: cohort.inputFingerprint,
          outcome,
          reasonCode: "insufficient_evidence",
          retryAt: 1000,
        },
        110,
      ),
    ).toBe(true);
    db.exec("UPDATE knowledge_batches SET status='completed'");
  }
  function arrival() {
    add(
      "new",
      "Workshop findings",
      "SX0442 cleared. The sienna canopy linen will dry by Thursday.",
    );
  }
  it.each(["no_page", "deferred"] as const)(
    "uses an exact reference ahead of a phrase or an arbitrary neighbour after %s",
    (outcome) => {
      prior(outcome);
      arrival();
      expect(select(199)).toBeNull();
      const picked = select(200)!;
      expect(picked.sourceVersions).toEqual({ new: "v1", z: "v1" });
      expect(picked.publicationRetry).toBeUndefined();
      const skipped = new Set([picked.inputFingerprint]);
      const next = selectOrganizationCohort(db, { ...settings, skipFingerprints: skipped })!;
      expect(next.sourceVersions).toEqual({ new: "v1", b: "v1" });
      skipped.add(next.inputFingerprint);
      const fallback = selectOrganizationCohort(db, { ...settings, skipFingerprints: skipped })!;
      expect(fallback.sourceVersions).toEqual({ new: "v1", a: "v1" });
      const pair = admit(200, "joint", picked);
      expect(
        completeOrganizationCohort(
          db,
          {
            id: pair.id,
            batchId: pair.batchId,
            inputFingerprint: pair.inputFingerprint,
            outcome: "no_page",
            reasonCode: "insufficient_shared_context",
            retryAt: 1100,
          },
          210,
        ),
      ).toBe(true);
      db.exec("UPDATE knowledge_batches SET status='completed'");
      expect(select(300)).toBeNull();
      expect(db.prepare("SELECT COUNT(*) n FROM knowledge_nodes").get()).toEqual({ n: 0 });
    },
  );

  it("allows a distinctive title with corroborating detail, but not a signature, conflicting reference or common words", () => {
    prior();
    add("new", "Colour samples", "The sienna canopy linen will dry by Thursday.");
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", b: "v1" });
    for (const text of [
      "A linen order for another studio.\n\nsienna canopy",
      "The sienna canopy delivery is ready.",
      "Sienna linen is here. The canopy is still in transit.",
      "SX0443 cleared. The inspection was a success.",
      "SX0443 and SX0442 have different inspections.",
      "The inspection was for a different build.\n> SX0442 cleared.",
    ]) {
      db.prepare("UPDATE documents SET content=? WHERE id='new'").run(text);
      expect(select(200)?.sourceVersions, text).toEqual({ new: "v1", a: "v1" });
    }
  });

  it.each([
    ["replaced", "UPDATE documents SET content_hash='changed' WHERE id='z'"],
    [
      "new generation",
      "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('z','v1',0,1,2)",
    ],
    ["deleted", "DELETE FROM documents WHERE id='z'"],
    ["removed", "INSERT INTO removed_sources VALUES('source-z')"],
    ["worth gated", "UPDATE knowledge_discovery_coverage SET status='gated' WHERE subject_id='z'"],
    [
      "pending",
      "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status) VALUES('work','z','source','review','v1',1,'routine',1,1,1,'pending')",
    ],
    [
      "parked",
      "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,last_error) VALUES('work','z','source','change','v1',1,'routine',1,1,1,'deferred','parked')",
    ],
    ["already organized", "INSERT INTO knowledge_organization_targets VALUES('cohort','page')"],
    ["subject-owned", "UPDATE knowledge_organization_cohorts SET subject_loop_id='subject'"],
    [
      "published retry pending",
      "UPDATE knowledge_organization_cohorts SET retrieval_reconsider_at=220",
    ],
  ])("leaves %s evidence out of preference", (_label, change) => {
    prior();
    add("new", "Inspection", "SX0442 cleared.");
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", z: "v1" });
    db.exec(change);
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", a: "v1" });
  });

  it("checks opt-outs and rejects a newly gated candidate before admission", () => {
    prior();
    arrival();
    expect(
      selectOrganizationCohort(db, { ...settings, excludedSources: ["source-z"] })?.sourceVersions,
    ).toEqual({ new: "v1", b: "v1" });
    expect(
      selectOrganizationCohort(db, { ...settings, excludedSources: ["source-new"] }),
    ).toBeNull();
    const selection = select(200)!;
    db.exec("UPDATE knowledge_discovery_coverage SET status='gated' WHERE subject_id='z'");
    expect(
      createOrganizationCohort(db, { ...selection, ...settings, id: "raced", batchId: "foo" }, 201),
    ).toBe(false);
  });

  it("keeps removed originals out of both sides of a joint reading", () => {
    prior();
    arrival();
    add("peer", "Sailing", "Adjust the jib.");
    db.exec(`
      ALTER TABLE documents ADD COLUMN stream_id TEXT DEFAULT 'first';
      ALTER TABLE documents ADD COLUMN provider_id TEXT DEFAULT 'provider';
      ALTER TABLE documents ADD COLUMN external_id TEXT DEFAULT 'record';
      CREATE TABLE removed_documents(provider_id TEXT,source_id TEXT,external_id TEXT,stream_id TEXT,PRIMARY KEY(provider_id,source_id,external_id,stream_id));
      INSERT INTO removed_documents VALUES('provider','source-z','record','second')`);
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", peer: "v1", z: "v1" });
    db.exec("INSERT INTO removed_documents VALUES('provider','source-z','record','first')");
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", peer: "v1" });
    db.exec("INSERT INTO removed_documents VALUES('provider','source-new','record','first')");
    expect(select(120)).toBeNull();
  });

  it("prefers two fresh originals without waiting for cadence and never reopens ancient history", () => {
    prior();
    arrival();
    expect(select(601)?.sourceVersions).toEqual({ new: "v1", a: "v1" });
    add("peer", "Sailing", "Adjust the jib.");
    expect(select(120)?.sourceVersions).toEqual({ new: "v1", peer: "v1" });
    expect(select(200)?.sourceVersions).toEqual({ new: "v1", peer: "v1", z: "v1" });
  });

  it.each(["no_page", "deferred"] as const)(
    "keeps the one concrete link through a burst after %s without displacing fresh evidence",
    (outcome) => {
      prior(outcome);
      arrival();
      add("peer", "Sailing", "Adjust the jib.");
      const initial = select(120)!;
      expect(initial.sourceVersions).toEqual({ new: "v1", peer: "v1" });
      expect(selectOrganizationCohort(db, { ...settings, limit: 2 })).toEqual(initial);
      const linked = select(200)!;
      expect(linked.sourceVersions).toEqual({ new: "v1", peer: "v1", z: "v1" });
      expect(linked.companion).toEqual({ anchor: "new", context: "z" });
      expect(
        selectOrganizationCohort(db, {
          ...settings,
          skipFingerprints: new Set([initial.inputFingerprint]),
        }),
      ).toBeNull();
      expect(
        selectOrganizationCohort(db, {
          ...settings,
          skipFingerprints: new Set([linked.inputFingerprint]),
        }),
      ).toEqual(initial);
      expect(selectOrganizationCohort(db, { ...settings, excludedSources: ["source-z"] })).toEqual(
        initial,
      );
      expect(select(601)).toEqual(initial);
      db.prepare("UPDATE documents SET content_hash='v2' WHERE id='z'").run();
      expect(
        createOrganizationCohort(db, { ...settings, ...linked, id: "raced", batchId: "race" }, 201),
      ).toBe(false);
      expect(select(201)).toEqual(initial);
    },
  );

  it.each([
    [
      "another earlier match",
      "Inspection SX-0442",
      "Review the weather notes.",
      "zeta",
      "No other reference.",
    ],
    [
      "multiple earlier codes",
      "Inspection SX-0442 and PP-3612",
      "Review the weather notes.",
      "zeta",
      "No other reference.",
    ],
    [
      "the code on two arrivals",
      "Wind check",
      "Review the weather notes.",
      "zeta",
      "SX0442 update.",
    ],
    ["competing pairs", "Wind AX-6113", "Review the weather notes.", "zeta", "AX6113 update."],
    [
      "a second code on the same record",
      "Wind check",
      "Review the weather notes.",
      "same",
      "SX0442 and AX6113.",
    ],
    [
      "a quoted reference",
      "Wind check",
      "Review the weather notes.",
      "same",
      "No news.\n> SX-0442",
    ],
    ["a calendar year", "Wind AB-2026", "Review the weather notes.", "same", "AB2026."],
    [
      "a vague topic overlap",
      "Wind check",
      "Review the weather notes.",
      "same",
      "More news from the sienna canopy linen trial.",
    ],
  ])("leaves a fresh pair alone for %s", (_case, title, body, id, content) => {
    db.prepare("UPDATE documents SET title=?, content=? WHERE id='a'").run(title, body);
    prior();
    if (id === "same") add("new", "Workshop", content);
    else arrival();
    add("peer", "Forecast", id === "same" ? "Adjust the jib." : content);
    expect(select(200)).toEqual(select(120));
  });

  it("uses one spare slot even when the new link is last and never passes the eight-member cap", () => {
    prior();
    for (let i = 0; i < 6; i++) add("misc" + i, "Schedule", "No change.");
    arrival();
    expect(Object.keys(select(200)!.sourceVersions)).toEqual([
      "misc0",
      "misc1",
      "misc2",
      "misc3",
      "misc4",
      "misc5",
      "new",
      "z",
    ]);
    add("peer", "Forecast", "The wind has changed.");
    expect(select(200)).toEqual(select(120));
  });

  it("never matches a newly authored transcript at selection or admission", () => {
    prior();
    arrival();
    const selected = select(200)!;
    for (const source of COGNITION_AUTHORED_SOURCES) {
      db.prepare("UPDATE documents SET source_id=? WHERE id='z'").run(source.sourceId);
      expect(select(200)?.sourceVersions).toEqual({ new: "v1", b: "v1" });
      expect(
        createOrganizationCohort(
          db,
          { ...selected, ...settings, id: "raced", batchId: "unavailable" },
          201,
        ),
      ).toBe(false);
    }
  });

  it("does not search past eight newer cohorts or revive an older decision", () => {
    prior();
    arrival();
    for (let i = 0; i < 8; i++) {
      const key = "later-" + i;
      db.prepare(
        "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,?,'routine','completed',120,120)",
      ).run(key, key, key);
      db.prepare(
        "INSERT INTO knowledge_organization_cohorts(id,batch_id,input_fingerprint,policy_version,status,retry_at,created_at,updated_at) VALUES(?,?,?,?,'abandoned',1000,120,120)",
      ).run(key, key, key, KNOWLEDGE_DISCOVERY_POLICY);
    }
    expect(select(220)?.sourceVersions).toEqual({ new: "v1", a: "v1" });
    db.exec("DELETE FROM knowledge_organization_cohorts WHERE id='later-0'");
    expect(select(220)?.sourceVersions).toEqual({ new: "v1", z: "v1" });
    db.exec("INSERT INTO knowledge_organization_members VALUES('later-7','z','v1')");
    expect(select(220)?.sourceVersions).toEqual({ new: "v1", b: "v1" });
  });

  it("does not admit a member parked under a different obligation since selection", () => {
    prior();
    arrival();
    const selection = select(200)!;
    db.exec(
      "INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,last_error) VALUES('late','z','source','change','v1',1,'routine',1,1,1,'deferred','parked')",
    );
    expect(
      createOrganizationCohort(
        db,
        { ...selection, ...settings, id: "raced", batchId: "unavailable" },
        201,
      ),
    ).toBe(false);
    db.exec("UPDATE knowledge_work SET input_revision='previous'");
    admit(201, "valid", selection);
  });

  it("permits a new version to find recent evidence and blocks its earlier selection", () => {
    prior();
    arrival();
    const old = select(200)!;
    db.exec(
      "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('new','v1',0,10,2)",
    );
    expect(select(200)).toBeNull();
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "new",
        inputRevision: "v1:knowledge:2",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      201,
    );
    const next = select(201)!;
    expect(next.sourceVersions).toEqual({ new: "v1:knowledge:2", z: "v1" });
    expect(next.inputFingerprint).not.toBe(old.inputFingerprint);
    expect(
      createOrganizationCohort(
        db,
        { ...old, ...settings, id: "raced", batchId: "unavailable" },
        201,
      ),
    ).toBe(false);
    admit(201, "reopened", next);
  });

  it("uses indexed bounded lookups without reading decision JSON or matching on the writer", () => {
    prior();
    arrival();
    const { statements, stop } = recordStatements(db);
    const pair = select(200)!;
    stop();
    const reads = [...statements].filter(
      ([sql]) =>
        sql.includes("c.created_at BETWEEN") ||
        sql.includes("substr(d.content") ||
        sql.includes("SELECT source_id id,content_hash revision"),
    );
    expect(reads).toHaveLength(3);
    const plans = reads.flatMap(([sql, args]) => queryPlan(db, sql, args));
    expect(plans).toContainEqual(expect.stringContaining("knowledge_organization_created"));
    expect(plans.filter((step) => /SCAN |TEMP B-TREE/.test(step))).toEqual([]);
    expect(reads.some(([sql]) => /json_(?:each|extract)\([^)]*outcome_json/iu.test(sql))).toBe(
      false,
    );
    const writer = recordStatements(db);
    admit(200, "preferred", pair);
    writer.stop();
    expect(
      [...writer.statements.keys()].some(
        (sql) => sql.includes("substr(d.content") || sql.includes("c.created_at BETWEEN"),
      ),
    ).toBe(false);
  });
});

describe("inconclusive organization", () => {
  function postpone(
    now: number,
    reasonCode: "awaiting_more_evidence" | "insufficient_evidence" = "awaiting_more_evidence",
    retrievalBoundary?: string,
  ) {
    const row = admit(now, "wait-" + now);
    expect(
      completeOrganizationCohort(
        db,
        {
          id: row.id,
          batchId: row.batchId,
          inputFingerprint: row.inputFingerprint,
          outcome: "deferred",
          reasonCode,
          retryAt: now + 100,
          retrievalBoundary,
        },
        now,
      ),
    ).toBe(true);
    db.prepare("UPDATE knowledge_batches SET status='completed' WHERE id=?").run(row.batchId);
    return getOrganizationCohortForBatch(db, row.batchId)!.retryAt;
  }
  it("admits all 65 revisions under repeated deferral and bounds lookbacks on the writer", () => {
    for (let i = 0; i < 65; i++) evidence("card-" + String(i).padStart(2, "0"));
    // Eight initial groups and one leftover. With one routine opportunity
    // per tick, the final original should be considered on the ninth tick.
    for (let i = 1; i <= 9; i++) postpone(i * 100);
    expect(
      db.prepare("SELECT count(DISTINCT source_id) n FROM knowledge_organization_members").get(),
    ).toEqual({ n: 65 });
    const writes = recordStatements(db);
    postpone(1000);
    writes.stop();
    const attempts = [...writes.statements].filter(([sql]) => sql.includes("retry_at-created_at"));
    expect(attempts).toHaveLength(1);
    const plan = attempts.flatMap(([sql, args]) => queryPlan(db, sql, args));
    expect(plan).toContainEqual(
      expect.stringContaining("knowledge_organization_retrieval_identity"),
    );
    expect(plan.filter((step) => /SCAN |TEMP B-TREE/.test(step))).toEqual([]);
  });
  it("offers an edited original before the identical group would return", () => {
    evidence("a");
    evidence("b");
    postpone(100);
    postpone(200);
    db.prepare("UPDATE documents SET content_hash='v2' WHERE id='b'").run();
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "b",
        inputRevision: "v2",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      290,
    );
    expect(select(299)).toBeNull();
    expect(select(300)?.sourceVersions).toEqual({ a: "v1", b: "v2" });
    expect(postpone(300)).toBe(400);
  });
  it("paces the same unresolved decision up to the ordinary review interval", () => {
    evidence("a");
    evidence("b");
    expect(postpone(100)).toBe(200);
    expect(postpone(200)).toBe(400);
    expect(select(399)).toBeNull();
    expect(postpone(400)).toBe(800);
    expect(postpone(800)).toBe(1300);
    expect(postpone(1300)).toBe(1800);
    expect(postpone(1800, "insufficient_evidence")).toBe(1900);
  });
  it("starts a new group despite the longer wait, without importing its history", () => {
    evidence("a");
    evidence("b");
    postpone(100);
    postpone(200);
    postpone(400);
    evidence("c");
    evidence("d");
    expect(select(410)?.sourceVersions).toEqual({ c: "v1", d: "v1" });
    expect(postpone(410)).toBe(510);
    expect(select(510)?.sourceVersions).toEqual({ c: "v1", d: "v1" });
  });
  it("gives a lone previously ungrouped revision a place ahead of eight due repeats", () => {
    for (let i = 0; i < 9; i++) evidence("note-" + i);
    const first = select()!;
    expect(first.sourceVersions).not.toHaveProperty("note-8");
    postpone(100);
    expect(select(199)).toBeNull();
    const group = select(200)!;
    expect(group.sourceVersions).toHaveProperty("note-8", "v1");
    expect(Object.keys(group.sourceVersions)).toHaveLength(8);
    expect(postpone(200)).toBe(300);
  });
  it("does not delay the joint decision when missing search results are published", () => {
    const gap = "2026-09-01T12:00:00.000Z";
    evidence("a");
    evidence("b");
    postpone(100, "awaiting_more_evidence", gap);
    expect(postpone(200, "awaiting_more_evidence", gap)).toBe(300);
    expect(select(210)).toBeNull();
    expect(reconsiderPublishedRetrieval(db, { publishedThrough: gap, limit: 8 }, 210)).toBe(1);
    expect(select(210)?.publicationRetry).toBe(true);
    expect(postpone(210)).toBe(310);
  });
});
