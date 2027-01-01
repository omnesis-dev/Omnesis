// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKnowledgeTables } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import {
  getKnowledgeCandidate,
  listKnowledgeDiscoveryBacklog,
  isInKnowledgeDiscoveryBacklog,
  proposeKnowledgeCandidate,
  recordKnowledgeCoverage,
  settleKnowledgeCandidate,
  KNOWLEDGE_DISCOVERY_POLICY,
} from "./discovery.js";
import {
  admitKnowledgeOrganization,
  listOrganizationAdmissions,
  organizationCandidatesForSource,
} from "./organization.js";

import { pendingCandidateDecisions } from "./candidate-decision.js";
import { abandonKnowledgeBatch } from "./work-lifecycle.js";
import { createKnowledgeBatch, enqueueKnowledgeWork, setKnowledgeFrontierOutcome } from "./work.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT,title TEXT,content TEXT,content_hash TEXT,source_created_at TEXT,source_updated_at TEXT)",
  );
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO documents VALUES('evidence','fictional-source','Workshop','The workshop is planned.','v1','2026-01-01','2026-01-01')",
  );
});
afterEach(() => db.close());
const pending = (now = 101) => listOrganizationAdmissions(db, { now, limit: 5, retryMs: 100 });
function candidate() {
  return proposeKnowledgeCandidate(
    db,
    {
      id: "candidate-workshop",
      identityKey: "project:workshop",
      title: "Workshop",
      scope: "Workshop planning",
      evidenceVersions: { evidence: "v1" },
    },
    1,
  );
}
function gated() {
  recordKnowledgeCoverage(
    db,
    {
      subjectId: "evidence",
      inputRevision: "v1",
      phase: "organization",
      policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
      status: "gated",
    },
    1,
  );
}
describe("bounded organization reconsideration", () => {
  it("revisits deferred candidates without repeatedly admitting the same revision", () => {
    const first = candidate();
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: first.revision, status: "deferred", reconsiderAt: 101 },
      2,
    );
    expect(pending(100)).toEqual([]);
    const admission = pending()[0]!;
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "work", retryAt: 201 }, 101),
    ).toBe(true);
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "duplicate", retryAt: 201 }, 101),
    ).toBe(false);
    expect(pending()).toEqual([]);
    expect(db.prepare("SELECT subject_id,reason FROM knowledge_work").all()).toEqual([
      { subject_id: "evidence", reason: "review" },
    ]);
    expect(organizationCandidatesForSource(db, "evidence")[0]?.status).toBe("deferred");
  });
  it("does not revive a candidate dismissed after the scheduler read it", () => {
    const first = candidate();
    const admission = pending()[0]!;
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: first.revision, status: "dismissed" },
      100,
    );
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "work", retryAt: 201 }, 101),
    ).toBe(false);
    expect(db.prepare("SELECT * FROM knowledge_work").all()).toEqual([]);
  });
  it("explores gated evidence on a bounded retry without pretending it was reviewed again", () => {
    gated();
    const admission = pending()[0]!;
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "work", retryAt: 201 }, 101),
    ).toBe(true);
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "duplicate", retryAt: 201 }, 101),
    ).toBe(false);
    expect(
      db.prepare("SELECT reviewed_at,reconsider_at,status FROM knowledge_discovery_coverage").get(),
    ).toEqual({ reviewed_at: 1, reconsider_at: 101, status: "gated" });
    expect(pending(200)).toEqual([]);
    expect(pending(201)).toEqual([]);
    // A withdrawn admission never claimed to have completed the work.
    db.exec("DELETE FROM knowledge_work");
    expect(pending(201)).toHaveLength(1);
  });
  it.each(["backoff", "batched", "parked"] as const)(
    "passes over %s work before limiting and rechecks a stale selection",
    (kind) => {
      gated();
      const admission = pending()[0]!;
      db.exec(
        "INSERT INTO documents SELECT 'z',source_id,title,content,content_hash,source_created_at,source_updated_at FROM documents WHERE id='evidence'",
      );
      recordKnowledgeCoverage(
        db,
        {
          subjectId: "z",
          inputRevision: "v1",
          phase: "organization",
          status: "gated",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          reconsiderAt: 101,
        },
        1,
      );
      enqueueKnowledgeWork(
        db,
        {
          id: "other",
          subjectKind: "source",
          subjectId: "evidence",
          reason: kind === "batched" ? "change" : "review",
          inputRevision: "v1",
          dueAt: 500,
          tier: "routine",
        },
        50,
      );
      if (kind === "batched") db.exec("UPDATE knowledge_work SET status='batched'");
      if (kind === "parked")
        db.exec("UPDATE knowledge_work SET status='deferred',last_error='parked'");
      expect(listOrganizationAdmissions(db, { now: 101, limit: 1, retryMs: 100 })).toEqual([
        expect.objectContaining({ id: "z" }),
      ]);
      expect(
        admitKnowledgeOrganization(db, { admission, workPrefix: "stale", retryAt: 201 }, 101),
      ).toBe(false);
      expect(db.prepare("SELECT id,due_at FROM knowledge_work").all()).toEqual([
        { id: "other", due_at: 500 },
      ]);
      expect(
        db
          .prepare(
            "SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='evidence'",
          )
          .get(),
      ).toEqual({ reconsider_at: null });
    },
  );
  it("does not scan unseen history or reinterpret coverage for an obsolete revision", () => {
    expect(pending()).toEqual([]);
    gated();
    const admission = pending()[0]!;
    db.exec("UPDATE documents SET content_hash='v2'");
    expect(pending()).toEqual([]);
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "work", retryAt: 201 }, 101),
    ).toBe(false);
  });
  it("keeps a matching sibling stream in both one-slot queues during removal", () => {
    candidate();
    db.exec(`INSERT INTO documents VALUES('next','fictional-source','New workshop','Next season.','v1','2025-12-27','2025-12-27');
      ALTER TABLE documents ADD COLUMN provider_id TEXT DEFAULT 'local';
      ALTER TABLE documents ADD COLUMN external_id TEXT DEFAULT 'card';
      ALTER TABLE documents ADD COLUMN stream_id TEXT DEFAULT 'east';
      UPDATE documents SET stream_id='west' WHERE id='next';
      CREATE TABLE removed_documents(provider_id TEXT,source_id TEXT,external_id TEXT,stream_id TEXT)`);
    proposeKnowledgeCandidate(
      db,
      {
        id: "next-card",
        identityKey: "project:next",
        title: "Next season",
        scope: "A second workshop",
        evidenceVersions: { next: "v1" },
      },
      2,
    );
    const options = { now: 103, limit: 1, retryMs: 100, phase: "organization" as const };
    const earlier = listKnowledgeDiscoveryBacklog(db, options)[0]!;
    expect(earlier.id).toBe("evidence");
    expect(listOrganizationAdmissions(db, options).map((v) => v.id)).toEqual([
      "candidate-workshop",
    ]);
    db.exec("INSERT INTO removed_documents VALUES('local','fictional-source','card','east')");
    expect(listKnowledgeDiscoveryBacklog(db, options).map((v) => v.id)).toEqual(["next"]);
    expect(isInKnowledgeDiscoveryBacklog(db, earlier, options)).toBe(false);
    expect(listOrganizationAdmissions(db, options).map((v) => v.id)).toEqual(["next-card"]);
    expect(organizationCandidatesForSource(db, "evidence")).toEqual([]);
  });
  it("does not let privacy-hidden candidates starve a bounded valid admission", () => {
    candidate();
    gated();
    db.exec(
      "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fictional-source')",
    );
    db.exec(
      "INSERT INTO documents VALUES('other','readable-source','Later workshop','Another workshop.','v1','2026-01-02','2026-01-02')",
    );
    proposeKnowledgeCandidate(
      db,
      {
        id: "visible",
        identityKey: "project:other",
        title: "Other workshop",
        scope: "Separate planning",
        evidenceVersions: { other: "v1" },
      },
      2,
    );
    expect(listOrganizationAdmissions(db, { now: 102, limit: 1, retryMs: 100 })).toEqual([
      { kind: "candidate", id: "visible", revision: 1 },
    ]);
  });
  it("looks up linked candidates without letting unreadable cross-source evidence exhaust the window", () => {
    db.exec(
      "INSERT INTO documents VALUES('side','reference:book','Hall','Other planning','v2','2026-01-01','2026-01-01')",
    );
    const insert = db.prepare(
      `INSERT INTO knowledge_candidates(id,identity_key,title,scope,evidence_ids_json,status,created_at,updated_at) VALUES(?,?,'Workshop','Organization',?,'proposed',1,?)`,
    );
    for (let i = 0; i < 21; i++) insert.run("c" + i, "key" + i, '["evidence","side"]', i);
    insert.run("final", "later", '["evidence"]', 22);
    expect(organizationCandidatesForSource(db, "evidence", ["reference"]).map((c) => c.id)).toEqual(
      ["final"],
    );
    expect(organizationCandidatesForSource(db, "evidence", ["reference:other"])).toHaveLength(20);
    expect(organizationCandidatesForSource(db, "side", ["reference:book"])).toEqual([]);
    db.exec(
      "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('reference:book')",
    );
    expect(organizationCandidatesForSource(db, "evidence").map((c) => c.id)).toEqual(["final"]);
    db.exec(`UPDATE knowledge_candidates SET evidence_ids_json='["side"]' WHERE id='final'`);
    expect(organizationCandidatesForSource(db, "evidence")).toEqual([]);
  });
  it("privacy-fences candidates and stale queued admissions before background cleanup", () => {
    candidate();
    gated();
    const admissions = pending();
    db.exec(
      "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fictional-source')",
    );
    expect(pending()).toEqual([]);
    expect(organizationCandidatesForSource(db, "evidence")).toEqual([]);
    for (const admission of admissions)
      expect(
        admitKnowledgeOrganization(db, { admission, workPrefix: "work", retryAt: 201 }, 101),
      ).toBe(false);
    expect(db.prepare("SELECT * FROM knowledge_work").all()).toEqual([]);
  });
});

describe("candidate decision debt", () => {
  it("requires a decision after the candidate's own review parked on an older revision", () => {
    const first = candidate();
    const offer = (id: string, inputRevision: string, now: number) => {
      const admission = pending(now)[0]!;
      expect(
        admitKnowledgeOrganization(db, { admission, workPrefix: id, retryAt: now + 100 }, now),
      ).toBe(true);
      const nodeId = "source:evidence";
      createKnowledgeBatch(
        db,
        {
          id,
          runId: `run-${id}`,
          tier: "routine",
          work: [{ id: `${id}_0`, generation: 1, inputRevision }],
          frontier: [
            {
              nodeId,
              inputFingerprint: inputRevision,
              inputVersions: { [nodeId]: inputRevision },
              depth: 0,
            },
          ],
          regionNodeIds: [],
        },
        now,
      );
      const item = { batchId: id, nodeId, inputFingerprint: inputRevision };
      setKnowledgeFrontierOutcome(db, { ...item, status: "offered" }, now);
      return item;
    };
    offer("first", "v1", 101);
    abandonKnowledgeBatch(
      db,
      {
        batchId: "first",
        notBefore: 102,
        failure: { backoffMs: 10, backoffCapMs: 100, maxFailedAttempts: 1 },
      },
      102,
    );
    expect(pending(201)).toEqual([]);
    db.exec("UPDATE documents SET content_hash='v2'");
    const next = offer("second", "v2", 201);
    expect(pendingCandidateDecisions(db, "second")).toEqual([]);
    setKnowledgeFrontierOutcome(db, { ...next, status: "changed" }, 202);
    expect(pendingCandidateDecisions(db, "second")).toEqual([
      { id: first.id, revision: getKnowledgeCandidate(db, first.id)!.revision },
    ]);
  });

  it.each(["backoff", "parked", "batched"] as const)(
    "will not turn %s work into an immediate candidate review",
    (kind) => {
      candidate();
      const admission = pending()[0]!;
      const other = enqueueKnowledgeWork(
        db,
        {
          id: "prior",
          subjectId: "evidence",
          subjectKind: "source",
          reason: "review",
          inputRevision: "v1",
          tier: "routine",
          dueAt: 401,
        },
        2,
      );
      if (kind === "backoff") db.exec("UPDATE knowledge_work SET failures=2");
      if (kind === "parked")
        db.exec("UPDATE knowledge_work SET status='deferred',last_error='parked'");
      if (kind === "batched") db.exec("UPDATE knowledge_work SET status='batched'");
      expect(pending()).toEqual([]);
      expect(
        admitKnowledgeOrganization(db, { admission, workPrefix: "late", retryAt: 201 }, 101),
      ).toBe(false);
      expect(db.prepare("SELECT id,due_at FROM knowledge_work").all()).toEqual([
        { id: other.id, due_at: 401 },
      ]);
      expect(db.prepare("SELECT work_id FROM knowledge_candidate_decision_work").all()).toEqual([]);
      expect(getKnowledgeCandidate(db, "candidate-workshop")?.revision).toBe(1);
      if (kind === "backoff") {
        expect(pending(400)).toEqual([]);
        expect(pending(401)).toEqual([admission]);
      } else if (kind === "parked") {
        db.exec("UPDATE documents SET content_hash='v2'");
        expect(pending()).toEqual([admission]);
      }
    },
  );
  it("folds an unrelated ordinary pending review and binds a candidate to that work", () => {
    candidate();
    enqueueKnowledgeWork(
      db,
      {
        id: "prior",
        subjectId: "evidence",
        subjectKind: "source",
        reason: "review",
        inputRevision: "v1",
        tier: "routine",
        dueAt: 401,
      },
      2,
    );
    const admission = pending()[0]!;
    expect(
      admitKnowledgeOrganization(db, { admission, workPrefix: "bind", retryAt: 201 }, 101),
    ).toBe(true);
    expect(db.prepare("SELECT work_id FROM knowledge_candidate_decision_work").all()).toEqual([
      { work_id: "prior" },
    ]);
    expect(db.prepare("SELECT id,due_at FROM knowledge_work").all()).toEqual([
      { id: "prior", due_at: 101 },
    ]);
  });
  it("offers unresolved curation soon, respects explicit deferral, and does not readmit active work", () => {
    const first = candidate();
    const options = { now: 11, limit: 5, retryMs: 1000, initialDelayMs: 10 };
    expect(listOrganizationAdmissions(db, { ...options, now: 10 })).toEqual([]);
    const [admission] = listOrganizationAdmissions(db, options);
    expect(admission).toEqual({ kind: "candidate", id: first.id, revision: 1 });
    expect(
      admitKnowledgeOrganization(
        db,
        { admission: admission!, workPrefix: "decision", retryAt: 1011 },
        11,
      ),
    ).toBe(true);
    createKnowledgeWorkTables(db); // Restart does not erase admitted decision debt.
    expect(listOrganizationAdmissions(db, { ...options, now: 2011 })).toEqual([]);
    const current = getKnowledgeCandidate(db, first.id)!;
    expect(
      admitKnowledgeOrganization(
        db,
        {
          admission: { kind: "candidate", id: first.id, revision: current.revision },
          workPrefix: "duplicate",
          retryAt: 3011,
        },
        2011,
      ),
    ).toBe(false);
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: current.revision, status: "deferred", reconsiderAt: 5011 },
      12,
    );
    expect(listOrganizationAdmissions(db, { ...options, now: 5010 })).toEqual([]);
    expect(listOrganizationAdmissions(db, { ...options, now: 5011 })).toHaveLength(1);
  });

  it("leaves a candidate to the running batch still working its evidence", () => {
    const first = candidate();
    const options = { now: 11, limit: 5, retryMs: 1000, initialDelayMs: 10 };
    enqueueKnowledgeWork(
      db,
      {
        id: "interpretation",
        subjectId: "evidence",
        subjectKind: "source",
        reason: "change",
        inputRevision: "v1",
        tier: "immediate",
        dueAt: 1,
      },
      1,
    );
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','test-fingerprint','immediate','running',1,1)",
    );
    db.exec(
      "UPDATE knowledge_work SET batch_id='batch',status='batched' WHERE id='interpretation'",
    );
    expect(listOrganizationAdmissions(db, options)).toEqual([]);
    db.exec("UPDATE knowledge_work SET status='completed' WHERE id='interpretation'");
    expect(listOrganizationAdmissions(db, options)).toEqual([
      { kind: "candidate", id: first.id, revision: 1 },
    ]);
  });

  it("binds only admitted work and carries that obligation through a retry", () => {
    const first = candidate();
    const admission = pending()[0]!;
    admitKnowledgeOrganization(db, { admission, workPrefix: "decision", retryAt: 201 }, 101);
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','test-fingerprint','routine','running',101,101)",
    );
    db.exec("UPDATE knowledge_work SET batch_id='batch',status='batched' WHERE id='decision_0'");
    db.exec(
      "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES('batch','source:evidence','v1','{}',0,'unchanged')",
    );
    const current = getKnowledgeCandidate(db, first.id)!;
    expect(pendingCandidateDecisions(db, "unrelated")).toEqual([]);
    expect(pendingCandidateDecisions(db, "batch")).toEqual([
      { id: first.id, revision: current.revision },
    ]);
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: current.revision, status: "proposed" },
      102,
    );
    expect(pendingCandidateDecisions(db, "batch")).toHaveLength(1);
    db.exec("UPDATE knowledge_work SET status='deferred' WHERE id='decision_0'");
    const retry = enqueueKnowledgeWork(
      db,
      {
        id: "retry",
        subjectId: "evidence",
        subjectKind: "source",
        reason: "review",
        inputRevision: "v1",
        tier: "routine",
        dueAt: 110,
      },
      103,
      "decision_0",
    );
    expect(
      db
        .prepare("SELECT candidate_id FROM knowledge_candidate_decision_work WHERE work_id=?")
        .get(retry.id),
    ).toEqual({ candidate_id: first.id });
    const reopened = getKnowledgeCandidate(db, first.id)!;
    expect(() =>
      settleKnowledgeCandidate(
        db,
        { id: first.id, expectedRevision: current.revision, status: "dismissed" },
        104,
      ),
    ).toThrow("Candidate changed");
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: reopened.revision, status: "proposed", reconsiderAt: 301 },
      104,
    );
    expect(pendingCandidateDecisions(db, "batch")).toEqual([]);
    const retained = getKnowledgeCandidate(db, first.id)!;
    settleKnowledgeCandidate(
      db,
      { id: first.id, expectedRevision: retained.revision, status: "proposed" },
      105,
    );
    // Explicit reopening creates new debt, without reviving the old batch obligation.
    expect(pendingCandidateDecisions(db, "batch")).toEqual([]);
    expect(
      listOrganizationAdmissions(db, { now: 115, limit: 5, retryMs: 1000, initialDelayMs: 10 }),
    ).toHaveLength(1);
  });
});

it("conservatively upgrades proposed decision state while retaining explicit deadlines", () => {
  const first = candidate();
  settleKnowledgeCandidate(
    db,
    { id: first.id, expectedRevision: 1, status: "proposed", reconsiderAt: 500 },
    2,
  );
  db.exec(
    "ALTER TABLE knowledge_candidates DROP COLUMN decision_pending; ALTER TABLE knowledge_candidates DROP COLUMN decision_generation",
  );
  createKnowledgeWorkTables(db);
  expect(
    db.prepare("SELECT decision_pending,reconsider_at FROM knowledge_candidates").get(),
  ).toEqual({ decision_pending: 1, reconsider_at: 500 });
  expect(
    listOrganizationAdmissions(db, { now: 499, limit: 5, retryMs: 1000, initialDelayMs: 10 }),
  ).toEqual([]);
  expect(
    listOrganizationAdmissions(db, { now: 500, limit: 5, retryMs: 1000, initialDelayMs: 10 }),
  ).toHaveLength(1);
});
