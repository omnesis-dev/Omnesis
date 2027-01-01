// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { setLabFlag } from "../../lab/store.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { resolveBrainSettings } from "../config.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { recordKnowledgeCoverage } from "./discovery.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { advanceKnowledgeOwnerSync } from "./owner-sync.js";
import { readKnowledgeRecordInspection } from "./record-inspection.js";
import { reconsiderPublishedRetrieval } from "./retrieval-reconsideration.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { ledgerScans, recordStatements } from "./test-utils.js";
import { createKnowledgeBatch, enqueueKnowledgeWork } from "./work.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";

let db: ReturnType<typeof createFreshTestMemoryDatabase>;
const now = 100;
function original(id: string, source: string, title: string) {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES(?,'fixture',?,?,?,'Hidden original text','secret-version','{}',
        '2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  ).run(id, source, id, title);
}

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = createFreshTestMemoryDatabase();
  original("request", "plans:one", "Workshop registration");
  original("reply", "updates:one", "Revised workshop time");
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function inspect(id = "reply", excludedSources: string[] = [], tasksEnabled = false) {
  return readKnowledgeRecordInspection(db, id, now, {
    settings: { ...resolveBrainSettings(), excludedSources },
    tasksEnabled,
  });
}

function page(expectedRevision = 0, title = "Glass workshop", statement = "Starts at noon.") {
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "glass",
      kind: "wiki",
      title,
      markdown: `<claim id="time" refs="source:request">${statement}</claim>`,
      inputVersions: { "source:request": readKnowledgeSourceRevision(db, "request")! },
      expectedRevision,
    },
    10 + expectedRevision * 10,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
}

function route() {
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "reply",
      sourceRevision: readKnowledgeSourceRevision(db, "reply")!,
      nodeIds: ["glass"],
      routes: [
        { nodeId: "glass", kind: "wiki", revision: 1, claimId: "time", reason: "linked_evidence" },
      ],
    },
    15,
  );
}

function batch(ids = ["reply"]) {
  const work = ids.map((subjectId) =>
    enqueueKnowledgeWork(
      db,
      {
        id: "job_" + subjectId,
        subjectKind: "source",
        subjectId,
        inputRevision: readKnowledgeSourceRevision(db, subjectId)!,
        reason: "discovery",
        tier: "routine",
        dueAt: 10,
      },
      10,
    ),
  );
  createKnowledgeBatch(
    db,
    {
      id: "batch",
      runId: "run",
      tier: "routine",
      work,
      regionNodeIds: [],
      frontier: work.map(({ subjectId, inputRevision }) => ({
        nodeId: "source:" + subjectId,
        inputFingerprint: "private-fingerprint",
        inputVersions: { ["source:" + subjectId]: inputRevision },
        depth: 0,
      })),
    },
    20,
  );
}

it("shows separate current receipts and follows a published search gap without replaying discovery", () => {
  const shared = {
    subjectId: "reply",
    inputRevision: readKnowledgeSourceRevision(db, "reply")!,
    policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
  };
  expect(inspect()).toEqual({
    id: "reply",
    title: "Revised workshop time",
    asOf: now,
    coverage: [],
    targets: [],
    work: [],
    truncated: false,
  });
  recordKnowledgeCoverage(db, { ...shared, phase: "organization", status: "gated" }, 10);
  recordKnowledgeCoverage(db, { ...shared, phase: "interpretation", status: "considered" }, 12);
  recordKnowledgeCoverage(
    db,
    {
      ...shared,
      phase: "organization",
      status: "failed",
      policyVersion: "older",
    },
    13,
  );
  expect(inspect()?.coverage).toEqual([
    {
      phase: "interpretation",
      status: "considered",
      reviewedAt: 12,
      reconsiderAt: null,
      retrieval: null,
    },
    {
      phase: "organization",
      status: "gated",
      reviewedAt: 10,
      reconsiderAt: 10 + resolveBrainSettings().knowledge.maxReviewIntervalMs,
      retrieval: null,
    },
  ]);
  recordKnowledgeCoverage(
    db,
    {
      ...shared,
      phase: "organization",
      status: "considered",
      retrievalBoundary: "private-boundary",
    },
    20,
  );
  expect(inspect()?.coverage[1]?.retrieval).toBe("awaiting_publication");
  expect(JSON.stringify(inspect())).not.toContain("private-boundary");
  reconsiderPublishedRetrieval(db, { publishedThrough: "private-boundary", limit: 1 }, 60);
  expect(inspect()?.coverage[1]).toMatchObject({
    retrieval: "reconsideration_due",
    reconsiderAt: 60,
  });
  recordKnowledgeCoverage(db, { ...shared, phase: "organization", status: "considered" }, 62);
  expect(inspect()?.coverage[1]?.retrieval).toBeNull();
});

it("seeks the exact generation, links the actual batch and tracks a deferred claim across a rename", () => {
  page();
  batch();
  route();
  page(1, "Glass studio");
  db.exec(`UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',
      result_revision=2 WHERE source_id='reply';
    UPDATE knowledge_work SET last_error='Hidden failure details' WHERE batch_id='batch';
    WITH RECURSIVE old(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM old WHERE n<200)
      INSERT INTO knowledge_discovery_targets SELECT 'reply','prior-'||n,'glass',n FROM old`);
  page(2, "Glass studio schedule");
  const recorder = recordStatements(db);
  const result = inspect();
  recorder.stop();
  expect(
    ledgerScans(db, recorder.statements, [
      "knowledge_discovery_coverage",
      "knowledge_discovery_targets",
      "knowledge_routing_hints",
      "knowledge_work",
      "knowledge_batches",
      "knowledge_revisions",
    ]),
  ).toEqual([]);
  expect(result?.targets).toEqual([
    {
      id: "glass",
      kind: "wiki",
      title: "Glass studio schedule",
      revision: 3,
      createdAt: 15,
      routes: [
        { claimId: "time", reason: "linked_evidence", disposition: "defer", resultRevision: 2 },
      ],
    },
  ]);
  expect(result?.work).toEqual([
    {
      status: "batched",
      reason: "discovery",
      batchId: "batch",
      updatedAt: 20,
      dueAt: null,
      parked: false,
    },
  ]);
  expect(JSON.stringify(result)).not.toMatch(
    /Starts at noon|Hidden|secret-version|private-fingerprint/,
  );
  page(3, "Glass studio schedule", "Starts at three.");
  expect(inspect()?.targets[0]?.routes).toEqual([]);
  db.exec("UPDATE documents SET title='New response' WHERE id='reply'");
  expect(inspect()).toMatchObject({ title: "New response", targets: [], work: [], coverage: [] });
});

it("reports a clipped route scan even when obsolete pairs fill the window", () => {
  page();
  route();
  const insert = db.prepare(`INSERT INTO knowledge_routing_hints(
      source_id,source_revision,node_id,node_revision,claim_id,reason)
    SELECT source_id,source_revision,node_id,node_revision,?,reason
      FROM knowledge_routing_hints WHERE claim_id='time'`);
  for (let i = 0; i < 5; i++) insert.run("earlier-" + i);
  expect(inspect()).toMatchObject({ truncated: true, targets: [{ id: "glass", routes: [] }] });
  db.exec("DELETE FROM knowledge_routing_hints WHERE claim_id='earlier-0'");
  expect(inspect()?.targets[0]?.routes).toMatchObject([{ claimId: "time" }]);
});

it("withholds a target and its batch while an indirect context input awaits removal", () => {
  page();
  const ref = "wiki:glass#claim:time";
  const reply = readKnowledgeSourceRevision(db, "reply")!;
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "planning",
      kind: "wiki",
      title: "Workshop planning",
      markdown: `<claim id="visit" refs="source:reply ${ref}">Bring the updated schedule.</claim>`,
      claims: [{ id: "visit", relations: { [ref]: "context" } }],
      inputVersions: { "source:reply": reply, [ref]: 1 },
      expectedRevision: 0,
    },
    15,
  );
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
  recordKnowledgeDiscoveryTargets(
    db,
    { sourceId: "reply", sourceRevision: reply, nodeIds: ["planning"] },
    16,
  );
  batch();
  db.exec(`INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
    VALUES('batch','planning','snapshot','{}',1,'offered')`);
  expect(inspect()).toMatchObject({ targets: [{ id: "planning" }], work: [{ batchId: "batch" }] });
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    VALUES('fixture','plans:one','request','',30)`);
  expect(inspect()).toMatchObject({ targets: [], work: [] });
});

it("counts distinct nested inputs against the target limit and withholds an incomplete walk", () => {
  page();
  const ref = "wiki:glass#claim:time";
  const sources = Array.from({ length: 63 }, (_, i) => {
    const id = "slot-" + i;
    original(id, "archive", "Workshop slot");
    return ["source:" + id, readKnowledgeSourceRevision(db, id)!] as const;
  });
  // The linked page and its original use two of the 64 slots.
  for (const count of [62, 63]) {
    const id = "plan-" + count;
    const inputVersions = { [ref]: 1, ...Object.fromEntries(sources.slice(0, count)) };
    const { node } = saveKnowledgeNode(
      db,
      {
        id,
        kind: "wiki",
        title: "Workshop slots",
        markdown: `<claim id="slots" refs="${Object.keys(inputVersions).join(" ")}">Check the new slot list.</claim>`,
        inputVersions,
        expectedRevision: 0,
      },
      15,
    );
    upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: "reply",
        sourceRevision: readKnowledgeSourceRevision(db, "reply")!,
        nodeIds: [id],
      },
      16,
    );
    expect(inspect()).toMatchObject({ targets: [{ id: "plan-62" }], truncated: count === 63 });
  }
});

it("withholds an excluded batch companion and hides a withdrawn, stale or excluded target", () => {
  page();
  batch(["reply", "request"]);
  route();
  expect(inspect()?.targets[0]?.id).toBe("glass");
  expect(inspect()?.work[0]?.batchId).toBe("batch");
  expect(inspect("reply", ["plans"])).toMatchObject({ targets: [], work: [] });
  expect(inspect("reply", ["brain-knowledge"])?.targets).toEqual([]);
  db.exec("UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='glass'");
  expect(inspect()?.targets).toEqual([]);
  db.exec("UPDATE knowledge_nodes SET fields_json='{}',validity='stale' WHERE id='glass'");
  expect(inspect()?.targets).toEqual([]);
});

it("does not expose a task target without both task permissions", () => {
  setLabFlag(db, "tasks", true);
  createOpenLoop(
    db,
    {
      id: "tools",
      title: "Bring tools",
      origin: "user",
      createdByRun: "run",
      docs: ["request"],
      confidence: 1,
      importance: 0.5,
    },
    1,
  );
  advanceKnowledgeOwnerSync(db, 10, 3);
  upsertDocuments(db, [buildKnowledgeDocumentInput(getKnowledgeNode(db, "tools")!)]);
  batch();
  db.exec(`INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
    VALUES('batch','tools','snapshot','{}',1,'offered')`);
  db.prepare("INSERT INTO knowledge_discovery_targets VALUES('reply',?,'tools',15)").run(
    readKnowledgeSourceRevision(db, "reply"),
  );
  expect(inspect()).toMatchObject({ targets: [], work: [] });
  expect(inspect("reply", [], true)?.targets[0]?.id).toBe("tools");
  expect(inspect("reply", [], true)?.work[0]?.batchId).toBe("batch");
  expect(inspect("reply", ["open-loops"], true)?.targets).toEqual([]);
  setLabFlag(db, "tasks", false);
  expect(inspect("reply", [], true)).toMatchObject({ targets: [], work: [] });
});

it("does not distinguish absent originals from exclusions, generated text, purges or item removals", () => {
  expect(inspect("missing")).toBeNull();
  expect(inspect("source:reply")).toBeNull();
  expect(inspect("reply", ["updates"])).toBeNull();
  expect(inspect("reply", ["updates:two"])).not.toBeNull();
  original("agent", "omnesis-chat", "Conversation");
  expect(inspect("agent")).toBeNull();
  original("derived", "other", "Mirror");
  db.exec(`UPDATE documents SET metadata='{"documentType":"knowledge"}' WHERE id='derived'`);
  expect(inspect("derived")).toBeNull();
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    VALUES('fixture','updates:one','reply','elsewhere',1)`);
  expect(inspect()).not.toBeNull();
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    VALUES('fixture','updates:one','reply','',2)`);
  expect(inspect()).toBeNull();
  db.exec(`INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at)
    VALUES('purge','source','request','deleted',3)`);
  expect(inspect("request")).toBeNull();
});

it("runs under query-only mode and withholds a removed source or a tombstoned generation", () => {
  page();
  route();
  db.pragma("query_only = ON");
  try {
    expect(inspect()?.targets).toHaveLength(1);
  } finally {
    db.pragma("query_only = OFF");
  }
  db.exec(`INSERT INTO removed_sources(id,removed_at) VALUES('plans:one',30);
    UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='reply'`);
  expect(inspect("request")).toBeNull();
  expect(inspect()).toBeNull();
});

it("bounds repeated retries and exposes only a categorical parked state", () => {
  db.exec(`WITH RECURSIVE attempts(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM attempts WHERE n<64)
    INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,
      tier,due_at,created_at,updated_at,status,last_error)
    SELECT 'work-'||n,'reply','source','discovery','secret-version',1,'routine',n,n,n,
      'deferred',CASE WHEN n=64 THEN 'parked' ELSE 'internal details' END FROM attempts`);
  const result = inspect();
  expect(result?.truncated).toBe(true);
  expect(result?.work).toHaveLength(8);
  expect(result?.work[0]).toMatchObject({ parked: true, updatedAt: 64, dueAt: null });
  expect(JSON.stringify(result)).not.toContain("internal details");
});
