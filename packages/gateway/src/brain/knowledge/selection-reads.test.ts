// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import { createBriefsStorageTables } from "../storage/schema.js";
import { BRAIN_DEFAULTS, resolveBrainSettings } from "../config.js";
import { outcomeRecordPolicyKey } from "../record-check/rubric.js";
import {
  COGNITION_RUN_STALE_MS,
  DEFAULT_COGNITION_RUN_MAX_ATTEMPTS,
} from "../storage/run-queue.js";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { lowWorthOrganizationSources } from "./organization-worth.js";
import { createKnowledgeDecisionTable } from "./decision-storage.js";
import { createKnowledgeTables, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { KnowledgeService } from "./service.js";
import { KnowledgeUpkeep } from "./engine-upkeep.js";
import { KnowledgeIntake } from "./engine-intake.js";
import { KnowledgeOrganization } from "./engine-organization.js";
import { markReplyProfileChange, pendingReplyProfile } from "./reply-profile-change.js";
import { newSubjectCohortTally } from "./organization-cohorts.js";
import { directKnowledgeGate } from "./writer.js";
import type { KnowledgeSelectionReads } from "./selection-reads.js";
import type { KnowledgeEngineDeps } from "./engine.js";

const now = Date.parse("2027-03-10T12:00:00Z");
const settings = resolveBrainSettings();
const cfg = settings.knowledge;
const log = createLogger("test:selection-reads");
let db: Database.Database;
let reads: {
  [K in keyof KnowledgeSelectionReads]: ReturnType<typeof vi.fn>;
};
let deps: KnowledgeEngineDeps;

beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT)");
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  // Due on the handle, so only the port decides whether it is reviewed.
  saveKnowledgeNode(
    db,
    {
      id: "page",
      kind: "wiki",
      title: "Workshop plan",
      markdown: "Room booking and the speaker list.",
      expectedRevision: 0,
      inputVersions: {},
      metadata: { nextReviewAt: now - 1 },
    },
    now - 1000,
  );
  reads = {
    knowledgeOrganizationAdmissions: vi.fn(() => Promise.resolve([])),
    knowledgeOrganizationCohort: vi.fn(() =>
      Promise.resolve({ selection: null, tally: newSubjectCohortTally() }),
    ),
    knowledgeDueReviews: vi.fn(() => Promise.resolve([])),
    knowledgeStaleWork: vi.fn(() => Promise.resolve([])),
    knowledgeHasExcludedWork: vi.fn(() => Promise.resolve(false)),
    knowledgeHasRewrittenHistoryWork: vi.fn(() => Promise.resolve(false)),
    knowledgeArcs: vi.fn(() => Promise.resolve([])),
    knowledgeDiscoveryBacklog: vi.fn(() => Promise.resolve([])),
    knowledgePrepareCues: vi.fn(async () => []),
    knowledgeFrontierComparison: vi.fn(async () => null),
    knowledgeReplyProfileReview: vi.fn(),
    knowledgeSupersededRoutes: vi.fn(async () => ({ keys: [], after: null })),
    knowledgeRoutePage: vi.fn(async () => null),
    knowledgeMatchChanges: vi.fn(async () => ({ matches: [], replyTicket: null })),
    knowledgePlanningWork: vi.fn(() => Promise.resolve([])),
    knowledgeLegacyOwnerPage: vi.fn(async () => ({ ids: [], next: "", empty: true })),
    knowledgeRecoverableBatches: vi.fn(() => Promise.resolve([])),
    knowledgeDecisionPayloadSubjects: vi.fn(() => Promise.resolve(null)),
  };
  const writeGate = directKnowledgeGate(db);
  const base = { db, writeGate, clock: () => now, log, getSettings: () => settings };
  deps = {
    ...base,
    service: new KnowledgeService({ ...base, tasksEnabled: () => true }),
    decisions: { getDecision: () => null, log, recordSpend: () => Promise.resolve() },
    selectionReads: reads as unknown as KnowledgeSelectionReads,
  } as unknown as KnowledgeEngineDeps;
});
afterEach(() => db.close());

const reviewWork = () =>
  db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all();

function routeIntake() {
  db.exec("DELETE FROM knowledge_changes");
  return new KnowledgeIntake({
    deps,
    id: () => "fixture",
    source: () => null,
    pageArcs: () => [],
    roots: () => new Set(),
  });
}

it("finishes the current route pass before revisiting an edit behind its cursor", async () => {
  const intake = routeIntake();
  const after = ["middle", "old", "page", "place"];
  reads.knowledgeSupersededRoutes.mockResolvedValueOnce({ keys: [], after });
  await intake.intake();
  db.exec(
    "INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES('source_changed','early','body:knowledge:2',1)",
  );
  await intake.intake();
  await intake.intake();
  await intake.intake();
  expect(reads.knowledgeSupersededRoutes.mock.calls).toEqual([[null], [after], [null, ["early"]]]);
});

it("keeps the active edits across slices and coalesces later edits into a separate pass", async () => {
  const intake = routeIntake();
  await intake.intake();
  const first = ["middle", "old", "page", "place"];
  const second = ["middle", "older", "page", "place"];
  const scan = reads.knowledgeSupersededRoutes;
  scan.mockResolvedValueOnce({ keys: [], after: first });
  scan.mockResolvedValueOnce({ keys: [], after: second });
  db.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES
    ('source_changed','middle','body:knowledge:1',1),
    ('source_evidence_changed','last','body:knowledge:3',1)`);
  await intake.intake();
  db.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES
    ('source_changed','early','body:knowledge:2',1),
    ('source_changed','middle','body:knowledge:2',1)`);
  await intake.intake();
  db.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES
    ('source_changed','early','body:knowledge:3',1)`);
  await intake.intake();
  await intake.intake();
  await intake.intake();
  const active = ["middle", "last"];
  expect(scan.mock.calls).toEqual([
    [null],
    [null, active],
    [first, active],
    [second, active],
    [null, ["early", "middle"]],
  ]);
});

it("requests one full route pass when edits exceed the in-memory bound", async () => {
  deps.getSettings = () => resolveBrainSettings({ knowledge: { discoveryBatchSize: 65 } });
  const intake = routeIntake();
  const scan = reads.knowledgeSupersededRoutes;
  const first = ["middle", "old", "page", "place"];
  const second = ["middle", "older", "page", "place"];
  scan.mockResolvedValueOnce({ keys: [], after: first });
  scan.mockResolvedValueOnce({ keys: [], after: second });
  await intake.intake();
  db.exec(`WITH RECURSIVE rows(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM rows WHERE n<129)
    INSERT INTO knowledge_changes(kind,entity_id,revision,at)
    SELECT 'source_changed','doc'||n,'body:knowledge:1',1 FROM rows`);
  for (let i = 0; i < 4; i++) await intake.intake();
  expect(scan.mock.calls).toEqual([[null], [first], [second], [null]]);
});

it("restarts with a full pass after the writer reports a disabled Brain mid-edit", async () => {
  const intake = routeIntake();
  await intake.intake();
  const scan = reads.knowledgeSupersededRoutes;
  const after = ["middle", "old", "page", "place"];
  scan.mockResolvedValueOnce({ keys: [], after });
  scan.mockResolvedValueOnce({ keys: [["middle", "older", "page", "place"]], after: null });
  vi.spyOn(deps.writeGate, "knowledge.discardSupersededRoutes").mockResolvedValueOnce(null);
  db.exec(`INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES
    ('source_changed','middle','body:knowledge:1',1)`);
  await intake.intake();
  await intake.intake();
  await intake.intake();
  await intake.intake();
  expect(scan.mock.calls).toEqual([[null], [null, ["middle"]], [after, ["middle"]], [null]]);
});

it("reviews only the nodes the selection port returns", async () => {
  let id = 0;
  const upkeep = new KnowledgeUpkeep(deps, () => `kw-${++id}`);
  await upkeep.reviews();
  expect(reads.knowledgeDueReviews).toHaveBeenCalledWith({
    now,
    limit: cfg.maxReviewsPerTick,
    soonDelayMs: cfg.soonDelayMs,
    routineDelayMs: cfg.routineDelayMs,
    maxReviewIntervalMs: cfg.maxReviewIntervalMs,
    checkpointLeadMs: cfg.checkpointLeadMs,
  });
  expect(reviewWork()).toEqual([]);

  reads.knowledgeDueReviews.mockResolvedValueOnce([
    { id: "page", policy_review: 0, proof_policy_review: 1 },
  ]);
  await upkeep.reviews();
  expect(reviewWork()).toEqual([{ subject_id: "page" }]);
});

it("admits organization work from the selection port", async () => {
  await new KnowledgeUpkeep(deps, () => "kw").organization();
  expect(reads.knowledgeReplyProfileReview).not.toHaveBeenCalled();
  expect(reads.knowledgeOrganizationAdmissions).toHaveBeenCalledWith({
    now,
    limit: cfg.maxReviewsPerTick,
    retryMs: cfg.maxReviewIntervalMs,
    initialDelayMs: cfg.soonDelayMs,
    excludedSources: settings.excludedSources,
  });
});

it("leaves a changed profile pending if the owner excludes sources during selection", async () => {
  db.prepare(
    `INSERT INTO knowledge_discovery_coverage(subject_id,input_revision,phase,policy_version,status,reviewed_at)
      VALUES('reply','current','organization',?,'gated',?)`,
  ).run(KNOWLEDGE_DISCOVERY_POLICY, now);
  markReplyProfileChange(
    db,
    "letters",
    undefined,
    { documentType: "letter", messageIdPath: "extra.key", inReplyToPath: "extra.reply" },
    now,
  );
  const change = pendingReplyProfile(db)!;
  const apply = vi.spyOn(deps.writeGate, "knowledge.reconsiderReplyProfile");
  reads.knowledgeReplyProfileReview.mockImplementationOnce(async () => {
    deps.getSettings = () => ({ ...settings, excludedSources: ["letters"] });
    return { change, generation: decisionPayloadErasureGeneration(db), replies: [] };
  });
  await new KnowledgeUpkeep(deps, () => "kw").organization();
  expect(reads.knowledgeReplyProfileReview).toHaveBeenCalledWith(change, []);
  expect(apply).not.toHaveBeenCalled();
  expect(pendingReplyProfile(db)).toEqual(change);
});

it("asks the selection port for a cohort, passing over keys as plain lists", async () => {
  const organization = new KnowledgeOrganization({
    deps,
    id: (prefix) => `${prefix}_1`,
    frontier: () => null,
    arcs: () => [],
    roots: () => new Set(),
    source: () => null,
  });
  expect(await organization.plan()).toBe(0);
  expect(reads.knowledgeOrganizationCohort).toHaveBeenCalledTimes(1);
  expect(reads.knowledgeOrganizationCohort.mock.calls[0]![0]).toMatchObject({
    now,
    skipSubjects: [],
    skipFingerprints: [],
  });
});

it("asks for outcome-policy revalidation only when record checks are enforced with a decision model", async () => {
  const enforced = resolveBrainSettings({ annotations: { recordCheck: "enforce" } });
  const decision = { modelId: "scripted", dispose() {}, decide: vi.fn() };
  const upkeep = new KnowledgeUpkeep(
    {
      ...deps,
      getSettings: () => enforced,
      decisions: { ...deps.decisions, getDecision: () => decision },
    } as unknown as KnowledgeEngineDeps,
    () => "kw",
  );
  await upkeep.reviews();
  expect(reads.knowledgeDueReviews.mock.calls[0]![0]).toMatchObject({
    outcomePolicy: outcomeRecordPolicyKey("enforce", "scripted", BRAIN_DEFAULTS.thresholds),
  });
});

it("recovers only the batches the selection port returns", async () => {
  const batch = (id: string) =>
    db
      .prepare(
        `INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,revision,created_at,updated_at)
         VALUES(?,?,'fixture','routine','pending',1,?,?)`,
      )
      .run(id, `run-${id}`, now - 2000, now - 2000);
  batch("orphan");
  const status = () =>
    db.prepare<[], { status: string }>("SELECT status FROM knowledge_batches").get()!.status;
  const upkeep = new KnowledgeUpkeep(deps, () => "kw");

  // The batch's run is missing, which the handle would recover; the port says nothing is.
  await upkeep.recover();
  expect(reads.knowledgeRecoverableBatches).toHaveBeenCalledWith({
    maxAttempts: DEFAULT_COGNITION_RUN_MAX_ATTEMPTS,
    claimedBefore: now - COGNITION_RUN_STALE_MS,
    limit: cfg.maxSeeds,
  });
  expect(status()).toBe("pending");

  reads.knowledgeRecoverableBatches.mockResolvedValueOnce([
    { id: "orphan", runId: "run-orphan", failed: 0, dead: 0 },
  ]);
  await upkeep.recover();
  expect(status()).toBe("abandoned");
});

/** A decision model that scores every question low, so a judged source is set aside. */
function scoringDeps(): KnowledgeEngineDeps {
  const decision = {
    modelId: "scripted",
    dispose() {},
    decide: vi.fn(async (request: { questions: Record<string, unknown> }) => ({
      model: "scripted",
      answers: Object.fromEntries(
        Object.keys(request.questions).map((key) => [key, { type: "score", score: 0.1 }]),
      ),
    })),
  };
  return {
    ...deps,
    decisions: { ...deps.decisions, getDecision: () => decision },
  } as unknown as KnowledgeEngineDeps;
}

it("captures a review decision's payload subjects through the selection port", async () => {
  reads.knowledgeDueReviews.mockResolvedValueOnce([
    { id: "page", policy_review: 0, proof_policy_review: 0 },
  ]);
  const revision = db
    .prepare<[], { revision: number }>("SELECT revision FROM knowledge_nodes WHERE id='page'")
    .get()!.revision;
  await new KnowledgeUpkeep(scoringDeps(), () => "kw").reviews();
  expect(reads.knowledgeDecisionPayloadSubjects).toHaveBeenCalledWith(
    { nodeIds: ["page"], nodeRevisions: { page: revision } },
    decisionPayloadErasureGeneration(db),
  );
});

it("captures an organization worth decision's payload subjects through the selection port", async () => {
  createKnowledgeDecisionTable(db);
  const low = await lowWorthOrganizationSources(scoringDeps(), { roster: "r1" }, () => ({
    title: "Field roster",
    content: "Six places on the observation team.",
    sourceRevision: "r1",
    sourceCreatedAt: null,
    sourceUpdatedAt: null,
  }));
  expect(low).toEqual({ roster: "r1" });
  expect(reads.knowledgeDecisionPayloadSubjects).toHaveBeenCalledWith(
    { sourceIds: ["roster"], nodeIds: [] },
    decisionPayloadErasureGeneration(db),
  );
});
