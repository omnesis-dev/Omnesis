// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { labFeatureEnabled } from "../../lab/store.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { hasSourceInventoryTables } from "../../data/repositories/SourceInventoryRepository.js";
import { assertCandidateReservation } from "./candidate-affinity.js";
import { pendingCandidateDecisions } from "./candidate-decision.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { getKnowledgeNode } from "./storage-read.js";
import { associateKnowledgeUrgency } from "./decision-debug.js";
import { snapshotClaimMaintenance, settleClaimMaintenance } from "./claim-maintenance.js";
import { assertKnowledgeRunFence } from "./run-fence.js";
import {
  recentInventoryDocumentSql,
  recordKnowledgeCoverage,
  type KnowledgeCoverageInput,
} from "./discovery.js";
import {
  dueOrganizationReview,
  publishedRetrievalFingerprint,
  sourceHasDiscoveryObligation,
} from "./discovery-gate.js";
import { knowledgeCueTicket } from "./cue-index.js";
import { replyTicketsCurrent, type ReplyTicket } from "./reply-links.js";
import { assertKnowledgeDiscoveryComplete } from "./discovery-completion.js";
import { KnowledgeStorageError } from "./types.js";
import { KNOWLEDGE_OFFER_BACKOFF, KNOWLEDGE_WORK_PARKED } from "./work-retry.js";
import type Database from "better-sqlite3";
import type { MaintenanceTier } from "./planner.js";

export type KnowledgeWorkReason = "change" | "discovery" | "review" | "root" | "upgrade";
export interface EnqueueKnowledgeWork {
  id: string;
  subjectId: string;
  subjectKind: "source" | "node";
  reason: KnowledgeWorkReason;
  inputRevision: string;
  tier: MaintenanceTier;
  dueAt: number;
  urgencyDecision?: { id: string; anchorAt: number };
  /**
   * Why pending work waits on something besides its deadline. `awaiting_urgency`
   * marks routine work scheduled without a usable urgency verdict; the planner
   * judges it again while it waits and runs it as routine if no verdict comes.
   */
  readinessReason?:
    | "pending_content"
    | "derivation"
    | typeof KNOWLEDGE_AWAITING_URGENCY
    | typeof KNOWLEDGE_OFFER_BACKOFF;
}
/** `last_error` of pending source work scheduled without an urgency verdict. */
export const KNOWLEDGE_AWAITING_URGENCY = "awaiting_urgency";
export interface KnowledgeWork extends EnqueueKnowledgeWork {
  inputChangedAt: number;
  generation: number;
  createdAt: number;
  updatedAt: number;
  status: "pending" | "batched" | "completed" | "deferred";
  batchId: string | null;
  attempts: number;
  /** Failed batch attempts charged at this input revision; see work-retry.ts. */
  failures: number;
  lastError?: string | null;
}

const projection = `id, subject_id AS subjectId, subject_kind AS subjectKind, reason,
  input_revision AS inputRevision, input_changed_at AS inputChangedAt,generation, tier, due_at AS dueAt, created_at AS createdAt,
  updated_at AS updatedAt, status, batch_id AS batchId, attempts,failures,last_error AS lastError`;
const ranks: Record<MaintenanceTier, number> = { immediate: 0, soon: 1, routine: 2 };

/** Uncharged preparation cooldowns must also hold inside shared regions. */
export function waitingForKnowledgeRetry(work: KnowledgeWork, now: number) {
  return work.lastError === KNOWLEDGE_OFFER_BACKOFF && work.dueAt > now;
}

export function getKnowledgeWork(db: Database.Database, id: string): KnowledgeWork | null {
  return (
    db
      .prepare<[string], KnowledgeWork>(`SELECT ${projection} FROM knowledge_work WHERE id=?`)
      .get(id) ?? null
  );
}

/** Never let delayed event delivery fold an obsolete version over current work. */
function assertCurrentWorkRevision(db: Database.Database, input: EnqueueKnowledgeWork): void {
  if (input.subjectKind === "source") {
    const live = db
      .prepare<[string], { content_hash: string }>(
        `SELECT ${knowledgeSourceRevisionSql()} AS content_hash FROM documents d WHERE id=?`,
      )
      .get(input.subjectId);
    const tombstone = db
      .prepare<[string], { deleted: number }>(
        "SELECT deleted FROM knowledge_source_revisions WHERE document_id=?",
      )
      .get(input.subjectId);
    if (!live && !tombstone?.deleted)
      throw new KnowledgeStorageError("reference_invalid", "Work source does not exist");
    const current = live?.content_hash ?? "deleted";
    if (current !== input.inputRevision)
      throw new KnowledgeStorageError("revision_conflict", "Source work revision is obsolete");
  } else {
    const node = db
      .prepare<[string], { revision: number }>("SELECT revision FROM knowledge_nodes WHERE id=?")
      .get(input.subjectId);
    if (!node) throw new KnowledgeStorageError("reference_invalid", "Work node does not exist");
    if (String(node.revision) !== input.inputRevision)
      throw new KnowledgeStorageError("revision_conflict", "Node work revision is obsolete");
  }
}

/** Pending folds preserve the earliest deadline; already batched work receives a separate successor. */
export function enqueueKnowledgeWork(
  db: Database.Database,
  input: EnqueueKnowledgeWork,
  now: number,
  retryOf?: string,
): KnowledgeWork {
  return db.transaction(() => {
    assertCurrentWorkRevision(db, input);
    const finish = (work: KnowledgeWork): KnowledgeWork => {
      associateKnowledgeUrgency(db, input, work);
      if (retryOf) {
        if (work.id === retryOf || work.status !== "pending")
          throw new KnowledgeStorageError(
            "revision_conflict",
            "Historical retry requires pending successor work",
          );
        db.prepare(
          `INSERT OR IGNORE INTO knowledge_candidate_decision_work(candidate_id,generation,work_id)
         SELECT cw.candidate_id,cw.generation,? FROM knowledge_candidate_decision_work cw
         JOIN knowledge_candidates c ON c.id=cw.candidate_id
         WHERE cw.work_id=? AND cw.generation=c.decision_generation AND c.decision_pending=1`,
        ).run(work.id, retryOf);
        // Transfer the obligation, not the history: a deferred predecessor is not settled.
        db.prepare(
          `DELETE FROM knowledge_candidate_decision_work WHERE work_id=?
          AND EXISTS(SELECT 1 FROM knowledge_candidates c WHERE c.id=candidate_id
            AND c.decision_generation=generation AND c.decision_pending=1)`,
        ).run(retryOf);
      }
      return work;
    };
    if (retryOf) {
      const previous = getKnowledgeWork(db, retryOf);
      if (
        !previous ||
        previous.subjectId !== input.subjectId ||
        previous.subjectKind !== input.subjectKind ||
        previous.reason !== input.reason ||
        previous.status !== "deferred"
      )
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Historical retry does not name its deferred predecessor",
        );
    }
    // Parked work stays parked until its input revision changes; a new
    // revision is ordinary fresh work.
    if (!retryOf) {
      const parked = findParkedKnowledgeWork(db, input);
      if (parked) return parked;
    }
    const pending = db
      .prepare<[string, string, string], KnowledgeWork>(
        `SELECT ${projection} FROM knowledge_work WHERE subject_kind=? AND subject_id=? AND reason=? AND status='pending'`,
      )
      .get(input.subjectKind, input.subjectId, input.reason);
    if (pending) {
      const tier = ranks[input.tier] < ranks[pending.tier] ? input.tier : pending.tier;
      const same = pending.inputRevision === input.inputRevision;
      const generation = pending.generation + (same ? 0 : 1);
      const waiting = same && waitingForKnowledgeRetry(pending, now);
      const dueAt =
        input.readinessReason === KNOWLEDGE_OFFER_BACKOFF
          ? Math.max(input.dueAt, waiting ? pending.dueAt : 0)
          : waiting
            ? pending.dueAt
            : Math.min(pending.dueAt, input.dueAt);
      db.prepare(
        `UPDATE knowledge_work SET input_revision=?,input_changed_at=?,generation=?,tier=?,due_at=?,updated_at=?,last_error=?,failures=? WHERE id=?`,
      ).run(
        input.inputRevision,
        same ? pending.inputChangedAt : now,
        generation,
        tier,
        dueAt,
        now,
        waiting ? KNOWLEDGE_OFFER_BACKOFF : (input.readinessReason ?? null),
        same ? pending.failures : 0,
        pending.id,
      );
      return finish(getKnowledgeWork(db, pending.id)!);
    }
    const sameId = getKnowledgeWork(db, input.id);
    if (sameId) {
      if (
        sameId.subjectId !== input.subjectId ||
        sameId.subjectKind !== input.subjectKind ||
        sameId.inputRevision !== input.inputRevision ||
        sameId.reason !== input.reason
      ) {
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Work identity was reused for different inputs",
        );
      }
      return finish(sameId);
    }
    db.prepare(
      `INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,last_error)
      VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?)`,
    ).run(
      input.id,
      input.subjectId,
      input.subjectKind,
      input.reason,
      input.inputRevision,
      now,
      input.tier,
      input.dueAt,
      now,
      now,
      input.readinessReason ?? null,
    );
    if (
      !retryOf &&
      input.subjectKind === "source" &&
      ["discovery", "upgrade"].includes(input.reason)
    ) {
      db.prepare(
        "INSERT INTO knowledge_historical_admissions(day,count) VALUES(?,1) ON CONFLICT(day) DO UPDATE SET count=count+1",
      ).run(cognitionSpendDay(now));
    }
    return finish(getKnowledgeWork(db, input.id)!);
  })();
}

/** The parked row for this exact obligation and input revision, if any. */
export function findParkedKnowledgeWork(
  db: Database.Database,
  input: Pick<EnqueueKnowledgeWork, "subjectKind" | "subjectId" | "reason" | "inputRevision">,
): KnowledgeWork | null {
  return (
    db
      .prepare<[string, string, string, string, string], KnowledgeWork>(
        `SELECT ${projection} FROM knowledge_work WHERE status='deferred' AND last_error=?
        AND subject_kind=? AND subject_id=? AND reason=? AND input_revision=? ORDER BY updated_at DESC,id LIMIT 1`,
      )
      .get(
        KNOWLEDGE_WORK_PARKED,
        input.subjectKind,
        input.subjectId,
        input.reason,
        input.inputRevision,
      ) ?? null
  );
}

/**
 * Pending historical source work whose document is older than the history
 * horizon floor (`history-horizon.ts`). Read side of the retirement below, so
 * the steady state costs one indexed probe and no writer call.
 */
export function hasHistoricalKnowledgeWorkBeyond(db: Database.Database, floor: string): boolean {
  return !!db
    .prepare<[string], { one: number }>(
      `SELECT 1 AS one FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
      WHERE w.status='pending' AND w.subject_kind='source' AND w.reason IN ('discovery','upgrade')
        AND d.source_created_at<? LIMIT 1`,
    )
    .get(floor);
}

const RETIRE_BATCH = 500;

/**
 * Retire pending historical source work beyond the history horizon: work
 * admitted before the horizon was lowered, or whose document aged past the
 * floor while it waited. Nothing was bought for it yet, so the row is removed
 * rather than settled — no coverage is recorded, and the document reads as
 * outside the horizon. Batched work is left to finish: its run may already
 * have spent on it. The admission counters are not refunded, like every other
 * removal of historical work. Idempotent. Each call retires at most
 * RETIRE_BATCH rows, driven from the pending work rather than the corpus, so
 * one writer op stays short; the next pass's probe picks up any remainder.
 */
export function retireHistoricalKnowledgeWorkBeyond(db: Database.Database, floor: string): number {
  return db
    .prepare<[string]>(
      `DELETE FROM knowledge_work WHERE id IN (
        SELECT w.id FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
        WHERE w.status='pending' AND w.subject_kind='source' AND w.reason IN ('discovery','upgrade')
          AND d.source_created_at<? LIMIT ${RETIRE_BATCH})`,
    )
    .run(floor).changes;
}

/**
 * Pending source work whose document belongs to a source excluded from the
 * Brain (`brain.excludedSources`). Read side of the retirement below.
 */
export function hasKnowledgeWorkFromExcludedSources(
  db: Database.Database,
  excluded: readonly string[],
): boolean {
  if (excluded.length === 0) return false;
  const inclusion = brainSourceInclusionSql(excluded, "d.source_id");
  return !!db
    .prepare<unknown[], { one: number }>(
      `SELECT 1 AS one FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
      WHERE w.status='pending' AND w.subject_kind='source' AND NOT (${inclusion.sql}) LIMIT 1`,
    )
    .get(...inclusion.params);
}

/**
 * Retire pending source work whose document belongs to an excluded source,
 * whatever admitted it — a live change, recent inventory or historical review.
 * Nothing was bought for it, so the row is removed rather than settled and no
 * coverage is recorded, so historical review can admit the document once the
 * source is no longer excluded. Batched work is not touched here; the engine reads
 * an excluded source as absent, so its frontier item settles without a model
 * turn. Admission counters are not refunded. Idempotent, and bounded to
 * RETIRE_BATCH rows per call like the horizon retirement above.
 */
export function retireKnowledgeWorkFromExcludedSources(
  db: Database.Database,
  excluded: readonly string[],
): number {
  if (excluded.length === 0) return 0;
  const inclusion = brainSourceInclusionSql(excluded, "d.source_id");
  return db
    .prepare<unknown[]>(
      `DELETE FROM knowledge_work WHERE id IN (
        SELECT w.id FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
        WHERE w.status='pending' AND w.subject_kind='source' AND NOT (${inclusion.sql})
        LIMIT ${RETIRE_BATCH})`,
    )
    .run(...inclusion.params).changes;
}

/**
 * Rewritten unread history: a stored source document rewritten after it first
 * arrived, which the Brain has never read, and whose own dates — when it was
 * written or sent, and when its provider last changed it — both lie before
 * the recent window. Nothing the owner did recently changed it: a resync or a
 * migration rewrote the stored row, often together with thousands of others
 * in one day. Reading it belongs to historical admission (`bootstrap()`),
 * under the history horizon and the operator's caps, not to the reactive
 * change lane, which would otherwise queue one maintenance run per row.
 *
 * Everything else stays reactive. A first arrival is live whatever its date,
 * so late delivery of old mail is still read as it arrives. A document the
 * Brain has read — discovery coverage at any revision, work beyond a pending
 * row, or anything in the knowledge graph citing it — keeps its maintenance.
 * A document its provider says changed within the window is a live edit,
 * whatever its creation date. A document its source's recent initial
 * inventory still admits belongs to that lane. The rewrite mark is the source
 * revision generation, which only an update or a re-insertion advances.
 * Trusted SQL alias only; bound parameters: the cutoff twice, then (with
 * inventory tables) the recent window in days.
 */
function rewrittenHistorySql(alias: string, inventory: boolean): string {
  return `${alias}.source_created_at<? AND COALESCE(${alias}.source_updated_at,${alias}.source_created_at)<?
    AND EXISTS(SELECT 1 FROM knowledge_source_revisions r WHERE r.document_id=${alias}.id AND r.generation>0)
    AND NOT EXISTS(SELECT 1 FROM knowledge_discovery_coverage cov WHERE cov.subject_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM knowledge_work prior WHERE prior.subject_kind='source' AND prior.subject_id=${alias}.id AND prior.status!='pending')
    AND NOT EXISTS(SELECT 1 FROM knowledge_dependencies dep WHERE dep.target_kind='source' AND dep.target_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM knowledge_revision_dependencies dep WHERE dep.target_kind='source' AND dep.target_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM knowledge_evidence e WHERE e.document_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM knowledge_candidate_sources cs WHERE cs.document_id=${alias}.id)
    ${inventory ? `AND NOT ${recentInventoryDocumentSql(alias)}` : ""}`;
}

/** The recent window's lower bound and the parameters `rewrittenHistorySql` binds. */
function rewrittenHistoryParams(
  db: Database.Database,
  now: number,
  recentWindowMs: number,
): { inventory: boolean; params: (string | number)[] } {
  const cutoff = new Date(now - recentWindowMs).toISOString();
  const inventory = hasSourceInventoryTables(db);
  return {
    inventory,
    params: [cutoff, cutoff, ...(inventory ? [recentWindowMs / 86_400_000] : [])],
  };
}

/** Whether a changed source is rewritten unread history (`rewrittenHistorySql`); index seeks only. */
export function isRewrittenUnreadHistory(
  db: Database.Database,
  documentId: string,
  now: number,
  recentWindowMs: number,
): boolean {
  const { inventory, params } = rewrittenHistoryParams(db, now, recentWindowMs);
  return !!db
    .prepare<unknown[], { one: number }>(
      `SELECT 1 AS one FROM documents d WHERE d.id=? AND ${rewrittenHistorySql("d", inventory)}`,
    )
    .get(documentId, ...params);
}

/**
 * Pending reactive work for rewritten unread history — queued before intake
 * routed it to historical admission. Read side of the retirement below, driven from the
 * pending work rather than the corpus.
 */
export function hasRewrittenHistoryChangeWork(
  db: Database.Database,
  now: number,
  recentWindowMs: number,
): boolean {
  const { inventory, params } = rewrittenHistoryParams(db, now, recentWindowMs);
  return !!db
    .prepare<unknown[], { one: number }>(
      `SELECT 1 AS one FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
      WHERE w.status='pending' AND w.subject_kind='source' AND w.reason='change'
        AND NOT EXISTS(SELECT 1 FROM knowledge_candidate_decision_work cw WHERE cw.work_id=w.id)
        AND ${rewrittenHistorySql("d", inventory)} LIMIT 1`,
    )
    .get(...params);
}

/**
 * Retire pending reactive work for rewritten unread history. Nothing was bought for it,
 * so the row is removed rather than settled and no coverage is recorded:
 * historical admission reads the document if the operator's horizon and caps
 * reach it. Batched work is left to finish, and work carrying a candidate's
 * decision obligation is kept. Idempotent; at most RETIRE_BATCH rows per call.
 */
export function retireRewrittenHistoryChangeWork(
  db: Database.Database,
  now: number,
  recentWindowMs: number,
): number {
  const { inventory, params } = rewrittenHistoryParams(db, now, recentWindowMs);
  return db
    .prepare<unknown[]>(
      `DELETE FROM knowledge_work WHERE id IN (
        SELECT w.id FROM knowledge_work w JOIN documents d ON d.id=w.subject_id
        WHERE w.status='pending' AND w.subject_kind='source' AND w.reason='change'
          AND NOT EXISTS(SELECT 1 FROM knowledge_candidate_decision_work cw WHERE cw.work_id=w.id)
          AND ${rewrittenHistorySql("d", inventory)} LIMIT ${RETIRE_BATCH})`,
    )
    .run(...params).changes;
}

/** Identity-free counters survive corpus erasure; deleting evidence never refunds consent limits. */
export function historicalKnowledgeAdmissions(
  db: Database.Database,
  now: number,
): { total: number; today: number } {
  return db
    .prepare<[string], { total: number; today: number }>(
      "SELECT COALESCE(SUM(count),0) AS total,COALESCE(SUM(CASE WHEN day=? THEN count ELSE 0 END),0) AS today FROM knowledge_historical_admissions",
    )
    .get(cognitionSpendDay(now))!;
}

/** Includes future pending work so urgent overlap can be coalesced before claiming. */
export function listPendingKnowledgeWorkWindow(
  db: Database.Database,
  limit: number,
): { items: KnowledgeWork[]; hasMore: boolean } {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("Pending work limit must be positive");
  const rows = db
    .prepare<[number], KnowledgeWork>(
      `SELECT ${projection} FROM knowledge_work WHERE status='pending' ORDER BY due_at,created_at,id LIMIT ?`,
    )
    .all(limit + 1);
  return { items: rows.slice(0, limit), hasMore: rows.length > limit };
}

/**
 * Pending work whose subject has moved past the revision it was admitted at,
 * gone, or been withdrawn, oldest due first: the planner refreshes these before
 * it plans. Every pending source is compared with its document's current
 * revision, and on a document row that revision lies past the content, so on
 * a large backlog this read is heavy; the engine runs it on a read worker.
 */
export function listStaleKnowledgeWork(db: Database.Database, limit: number): string[] {
  return db
    .prepare<[number], { id: string }>(
      `SELECT w.id FROM knowledge_work w
      LEFT JOIN documents d ON w.subject_kind='source' AND d.id=w.subject_id
      LEFT JOIN knowledge_nodes n ON w.subject_kind='node' AND n.id=w.subject_id
      WHERE w.status='pending' AND (
        (w.subject_kind='source' AND (d.id IS NULL OR ${knowledgeSourceRevisionSql("d")}!=w.input_revision)) OR
        (w.subject_kind='node' AND (n.id IS NULL OR CAST(n.revision AS TEXT)!=w.input_revision OR json_extract(n.fields_json,'$.withdrawn')=1)))
      ORDER BY w.due_at,w.id LIMIT ?`,
    )
    .all(limit)
    .map((row) => row.id);
}

/** Reserve one planning slot for historical work, even during continuous live intake. */
export function listKnowledgePlanningWork(db: Database.Database, limit: number): KnowledgeWork[] {
  const ordinary = listPendingKnowledgeWork(db, limit);
  const historical = db
    .prepare<[], KnowledgeWork>(
      `SELECT ${projection} FROM knowledge_work WHERE status='pending'
     AND reason IN ('discovery','upgrade') ORDER BY due_at,created_at,id LIMIT 1`,
    )
    .get();
  if (!historical || ordinary.some((item) => item.id === historical.id)) return ordinary;
  return [...ordinary.slice(0, Math.max(0, limit - 1)), historical].sort(
    (a, b) => a.dueAt - b.dueAt || a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
}

/** Bounded admission window; use the window form when planning complete overlap regions. */
export function listPendingKnowledgeWork(db: Database.Database, limit: number): KnowledgeWork[] {
  return listPendingKnowledgeWorkWindow(db, limit).items;
}

export interface KnowledgeFrontierInput {
  /** Limit an unambiguous arrival to affected claims, or carry the unfinished part of a prior offer. */
  eligibleClaimIds?: readonly string[];
  nodeId: string;
  inputFingerprint: string;
  inputVersions: Record<string, string | number>;
  depth: number;
}
export interface KnowledgeFrontierItem extends KnowledgeFrontierInput {
  batchId: string;
  status: "pending" | "offered" | "skipped" | "unchanged" | "changed" | "deferred";
  resultRevision: number | null;
  attempts: number;
}
interface FrontierRow extends Omit<KnowledgeFrontierItem, "inputVersions"> {
  inputVersionsJson: string;
}

export function listKnowledgeFrontier(
  db: Database.Database,
  batchId: string,
): KnowledgeFrontierItem[] {
  return db
    .prepare<[string], FrontierRow>(
      `SELECT batch_id AS batchId,node_id AS nodeId,input_fingerprint AS inputFingerprint,
    input_versions_json AS inputVersionsJson,depth,status,result_revision AS resultRevision,attempts
    FROM knowledge_frontier WHERE batch_id=? ORDER BY depth,node_id,input_fingerprint`,
    )
    .all(batchId)
    .map(({ inputVersionsJson, ...row }) => ({
      ...row,
      inputVersions: JSON.parse(inputVersionsJson) as Record<string, string | number>,
    }));
}

export interface CreateKnowledgeBatch {
  id: string;
  runId: string;
  tier: MaintenanceTier;
  work: { id: string; generation: number; inputRevision: string }[];
  frontier: KnowledgeFrontierInput[];
  /** Complete potential region, excluding aggregate barriers such as the root wiki. */
  regionNodeIds: string[];
}

function batchFingerprint(input: CreateKnowledgeBatch): string {
  const stable = {
    runId: input.runId,
    tier: input.tier,
    regionNodeIds: [...new Set(input.regionNodeIds)].sort(),
    work: input.work
      .map((item) => ({
        id: item.id,
        generation: item.generation,
        inputRevision: item.inputRevision,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    frontier: input.frontier
      .map((item) => ({
        nodeId: item.nodeId,
        inputFingerprint: item.inputFingerprint,
        depth: item.depth,
        inputVersions: Object.fromEntries(
          Object.entries(item.inputVersions).sort(([a], [b]) => a.localeCompare(b)),
        ),
      }))
      .sort(
        (a, b) =>
          a.nodeId.localeCompare(b.nodeId) || a.inputFingerprint.localeCompare(b.inputFingerprint),
      ),
  };
  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

/** Call within the same writer transaction as cognition-run enqueueing. */
export function createKnowledgeBatch(
  db: Database.Database,
  input: CreateKnowledgeBatch,
  now: number,
): void {
  db.transaction(() => {
    const fingerprint = batchFingerprint(input);
    const existing = db
      .prepare<[string], { creation_fingerprint: string }>(
        "SELECT creation_fingerprint FROM knowledge_batches WHERE id=?",
      )
      .get(input.id);
    if (existing) {
      if (existing.creation_fingerprint !== fingerprint)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Batch identity was reused for different inputs",
        );
      return;
    }
    if (!input.work.length || new Set(input.work.map((item) => item.id)).size !== input.work.length)
      throw new KnowledgeStorageError("reference_invalid", "Batch requires distinct work seeds");
    for (const expected of input.work) {
      const work = getKnowledgeWork(db, expected.id);
      if (
        !work ||
        work.status !== "pending" ||
        waitingForKnowledgeRetry(work, now) ||
        work.generation !== expected.generation ||
        work.inputRevision !== expected.inputRevision
      ) {
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Maintenance inputs changed during batch planning",
        );
      }
      assertCurrentWorkRevision(db, work);
      const key = work.subjectKind === "source" ? `source:${work.subjectId}` : work.subjectId;
      if (
        !input.frontier.some(
          (item) =>
            item.nodeId === key &&
            item.depth === 0 &&
            (work.subjectKind !== "source" ||
              String(item.inputVersions[key]) === work.inputRevision),
        )
      )
        throw new KnowledgeStorageError(
          "reference_invalid",
          "Every work seed requires a matching initial frontier obligation",
        );
    }
    assertCandidateReservation(
      db,
      input.work.map((item) => item.id),
      input.id,
    );
    db.prepare(
      `INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)`,
    ).run(input.id, input.runId, fingerprint, input.tier, now, now);
    const mark = db.prepare(
      "UPDATE knowledge_work SET status='batched',batch_id=?,attempts=attempts+1,updated_at=? WHERE id=?",
    );
    for (const expected of input.work) mark.run(input.id, now, expected.id);
    reserveKnowledgeRegion(db, input.id, input.regionNodeIds);
    appendKnowledgeFrontier(db, input.id, input.frontier);
  })();
}

/** Called only inside a writer transaction. Deferred batches retain their reservation. */
export function reserveKnowledgeRegion(
  db: Database.Database,
  batchId: string,
  nodeIds: readonly string[],
): void {
  const conflict = db.prepare<
    [string, string],
    { batch_id: string }
  >(`SELECT r.batch_id FROM knowledge_batch_regions r
    JOIN knowledge_batches b ON b.id=r.batch_id WHERE r.node_id=? AND r.batch_id!=? AND b.status NOT IN ('completed','abandoned') LIMIT 1`);
  const insert = db.prepare(
    "INSERT OR IGNORE INTO knowledge_batch_regions(batch_id,node_id) VALUES(?,?)",
  );
  for (const nodeId of new Set(nodeIds)) {
    if (conflict.get(nodeId, batchId))
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Maintenance region overlaps an active batch",
      );
    insert.run(batchId, nodeId);
  }
}

export function appendKnowledgeFrontier(
  db: Database.Database,
  batchId: string,
  items: readonly KnowledgeFrontierInput[],
): void {
  db.transaction(() => {
    const batch = db
      .prepare<[string], { status: string }>("SELECT status FROM knowledge_batches WHERE id=?")
      .get(batchId);
    if (!batch || ["completed", "abandoned"].includes(batch.status))
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Cannot append to a missing or completed batch",
      );
    reserveKnowledgeRegion(
      db,
      batchId,
      items.map((item) => item.nodeId),
    );
    const insert =
      db.prepare(`INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status)
      VALUES(?,?,?,?,?,'pending') ON CONFLICT(batch_id,node_id,input_fingerprint)
      DO UPDATE SET status='pending',attempts=0
      WHERE knowledge_frontier.depth=0 AND excluded.depth=0
        AND knowledge_frontier.status='unchanged' AND knowledge_frontier.result_revision IS NULL
        AND EXISTS(SELECT 1 FROM knowledge_nodes WHERE id=knowledge_frontier.node_id AND kind='root')`);
    for (const item of items) {
      if (
        !Number.isSafeInteger(item.depth) ||
        item.depth < 0 ||
        !item.inputFingerprint ||
        !item.nodeId
      )
        throw new KnowledgeStorageError("reference_invalid", "Invalid frontier identity or depth");
      const serialized = JSON.stringify(
        Object.fromEntries(
          Object.entries(item.inputVersions).sort(([a], [b]) => a.localeCompare(b)),
        ),
      );
      const existing = db
        .prepare<[string, string, string], { input_versions_json: string }>(
          "SELECT input_versions_json FROM knowledge_frontier WHERE batch_id=? AND node_id=? AND input_fingerprint=?",
        )
        .get(batchId, item.nodeId, item.inputFingerprint);
      if (existing && existing.input_versions_json !== serialized)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Frontier fingerprint was reused for different inputs",
        );
      const identity = [batchId, item.nodeId, item.inputFingerprint] as const;
      const written = insert.run(...identity, serialized, item.depth);
      // Visibility can return to A after an unreviewed root seed A was
      // superseded by B. Restore its unfinished claims in the same commit.
      // A completed review has a result revision and remains terminal.
      if (existing && written.changes)
        db.prepare(
          `UPDATE knowledge_claim_outcomes SET status='pending'
           WHERE batch_id=? AND node_id=? AND input_fingerprint=? AND status='deferred'`,
        ).run(...identity);
      snapshotClaimMaintenance(
        db,
        { batchId, nodeId: item.nodeId, inputFingerprint: item.inputFingerprint },
        item.eligibleClaimIds,
      );
    }
  })();
}

export interface SetKnowledgeFrontierOutcome {
  batchId: string;
  /** Trusted caller ownership; omitted only by internal legacy/test leaves. */
  runId?: string;
  nodeId: string;
  inputFingerprint: string;
  status: KnowledgeFrontierItem["status"];
  /** The runtime may still shorten or withhold this offer. */
  preparing?: boolean;
  resultRevision?: number;
}

/** The service supplies outcomes only after gating or validating the accepted mutation. */
export function setKnowledgeFrontierOutcome(
  db: Database.Database,
  input: SetKnowledgeFrontierOutcome,
  now: number,
): void {
  db.transaction(() => {
    if (input.runId) assertKnowledgeRunFence(db, { batchId: input.batchId, runId: input.runId });
    const active = db
      .prepare(
        "SELECT 1 FROM knowledge_batches WHERE id=? AND status NOT IN ('completed','abandoned')",
      )
      .get(input.batchId);
    if (!active)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Maintenance batch is missing or completed",
      );
    settleClaimMaintenance(db, input);
    const result = db
      .prepare(
        `UPDATE knowledge_frontier SET status=?,result_revision=?,attempts=attempts+?
      WHERE batch_id=? AND node_id=? AND input_fingerprint=? AND status IN ('pending','offered','deferred')`,
      )
      .run(
        input.status,
        input.resultRevision ?? null,
        input.status === "offered" && input.preparing ? 0 : 1,
        input.batchId,
        input.nodeId,
        input.inputFingerprint,
      );
    if (result.changes !== 1)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Frontier input already settled or missing",
      );
    db.prepare(
      "UPDATE knowledge_batches SET status='running',revision=revision+1,updated_at=? WHERE id=?",
    ).run(now, input.batchId);
  })();
}

/** A screening pass can authorize the runtime to construct a frontier
 * without actually putting an item in a response. Record the first
 * inclusion of each exact entry in a fitted response. This is scheduling
 * metadata, never evidence delivery or progress on the batch. */
export function countKnowledgeOffers(
  db: Database.Database,
  input: {
    batchId: string;
    runId: string;
    items: readonly { id: string; inputFingerprint: string }[];
    tasksEnabled: boolean;
    erasureGeneration: number;
  },
): void {
  if (input.items.length > 256)
    throw new KnowledgeStorageError("claim_invalid", "Too many frontier items");
  db.transaction(() => {
    assertKnowledgeRunFence(db, input);
    if (
      input.tasksEnabled !== labFeatureEnabled(db, "tasks") ||
      input.erasureGeneration !== decisionPayloadErasureGeneration(db)
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Maintenance scope changed before presentation",
      );
    const count = db.prepare(
      "UPDATE knowledge_frontier SET attempts=MAX(attempts,1) WHERE batch_id=? AND node_id=? AND input_fingerprint=? AND status='offered'",
    );
    for (const item of input.items) {
      if (count.run(input.batchId, item.id, item.inputFingerprint).changes !== 1)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Frontier changed before presentation",
        );
    }
  })();
}

/** The writer can verify both the lookup generation and the persisted Tasks opt-in.
 * Source exclusions live in host configuration and are rechecked before dispatch. */
export interface KnowledgeDiscoveryGate {
  cueTicket: string;
  tasksEnabled: boolean;
  /** Parent links and any message declaration used in the comparison. */
  replyTickets?: ReadonlyMap<string, ReplyTicket>;
}

export function discoveryGateCurrent(
  db: Database.Database,
  gate: KnowledgeDiscoveryGate,
  sourceIds: readonly string[],
): boolean {
  return (
    gate.tasksEnabled === labFeatureEnabled(db, "tasks") &&
    gate.cueTicket === knowledgeCueTicket(db) &&
    replyTicketsCurrent(db, sourceIds, gate.replyTickets)
  );
}

export interface SettleKnowledgeFrontierInput {
  outcome: SetKnowledgeFrontierOutcome;
  append: readonly KnowledgeFrontierInput[];
  coverage?: readonly KnowledgeCoverageInput[];
  /** Trusted source-completion obligation; checked against coverage in this commit. */
  requiredDiscovery?: { subjectId: string; inputRevision: string; retryMs: number };
  /** Every source completion is bound to the last discovery lookup. */
  gate?: KnowledgeDiscoveryGate;
  regionNodeIds?: readonly string[];
  /** Trusted engine-only retirement observation, rechecked in the settlement commit. */
  historicalOwnerRevision?: number;
}

/** Settlement and expansion share one commit; completion can never observe the gap. */
export function settleKnowledgeFrontier(
  db: Database.Database,
  input: SettleKnowledgeFrontierInput,
  now: number,
): void | "reroute" {
  return db.transaction(() => {
    if (input.historicalOwnerRevision !== undefined) {
      const node = getKnowledgeNode(db, input.outcome.nodeId);
      if (
        !node ||
        node.revision !== input.historicalOwnerRevision ||
        input.outcome.status !== "skipped" ||
        !isHistoricalKnowledgeOwner(db, node, now)
      )
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Canonical owner lifecycle changed before historical settlement",
        );
    }
    if (
      (input.requiredDiscovery || input.coverage?.some((c) => c.status === "gated")) &&
      (!input.gate || !discoveryGateCurrent(db, input.gate, [input.outcome.nodeId.slice(7)]))
    )
      return "reroute" as const;
    if (input.requiredDiscovery && input.outcome.status === "changed") {
      const { subjectId, inputRevision } = input.requiredDiscovery;
      const published = publishedRetrievalFingerprint(db, subjectId, inputRevision);
      if (published && published !== input.outcome.inputFingerprint)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Search results changed before discovery completion. Request the next frontier again.",
        );
    }
    for (const coverage of input.coverage ?? []) {
      if (coverage.status !== "gated") continue;
      if (
        input.outcome.nodeId !== `source:${coverage.subjectId}` ||
        input.requiredDiscovery?.subjectId !== coverage.subjectId ||
        input.requiredDiscovery.inputRevision !== coverage.inputRevision
      )
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Gated coverage requires its exact source completion obligation",
        );
      // A review can come due while the gate is in flight. Rematch and
      // offer the original with its overdue phases instead of skipping it.
      if (
        dueOrganizationReview(
          db,
          coverage.subjectId,
          coverage.inputRevision,
          now,
          input.requiredDiscovery.retryMs,
        )
      )
        return "reroute" as const;
      const review = db
        .prepare(
          `SELECT 1 FROM knowledge_work WHERE batch_id=? AND subject_id=? AND reason='review' LIMIT 1`,
        )
        .get(input.outcome.batchId, coverage.subjectId);
      if (review || sourceHasDiscoveryObligation(db, coverage.subjectId))
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Source gained a reconciliation obligation before the gate settled; inspect the current frontier",
        );
    }
    reserveKnowledgeRegion(db, input.outcome.batchId, input.regionNodeIds ?? []);
    for (const coverage of input.coverage ?? []) recordKnowledgeCoverage(db, coverage, now);
    if (input.requiredDiscovery)
      assertKnowledgeDiscoveryComplete(
        db,
        input.requiredDiscovery.subjectId,
        input.requiredDiscovery.inputRevision,
        [],
        now,
        input.requiredDiscovery.retryMs,
      );
    setKnowledgeFrontierOutcome(db, input.outcome, now);
    appendKnowledgeFrontier(db, input.outcome.batchId, input.append);
    // A verified review is useful even when accepted meaning is unchanged.
    // This trusted timestamp records examination, not a new entailment proof.
    if (
      input.outcome.resultRevision !== undefined &&
      ["changed", "unchanged"].includes(input.outcome.status)
    ) {
      db.prepare(
        `UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.lastReviewedAt',?,
          '$.nextReviewAt',CASE WHEN json_extract(metadata_json,'$.nextReviewAt')<=? THEN NULL ELSE json_extract(metadata_json,'$.nextReviewAt') END)
        WHERE id=? AND revision=? AND validity='current'
        AND EXISTS(SELECT 1 FROM knowledge_claims c WHERE c.node_id=knowledge_nodes.id)
        AND NOT EXISTS(SELECT 1 FROM knowledge_claims c WHERE c.node_id=knowledge_nodes.id AND c.verification!='verified')
        AND EXISTS(SELECT 1 FROM knowledge_work w WHERE w.batch_id=? AND w.subject_kind='node'
          AND w.subject_id=knowledge_nodes.id AND w.reason='review' AND w.status='batched')`,
      ).run(now, now, input.outcome.nodeId, input.outcome.resultRevision, input.outcome.batchId);
    }
    return;
  })();
}

/** Completion is computed by the engine; a model cannot declare unprocessed work complete. */
export function finishKnowledgeBatch(
  db: Database.Database,
  batchId: string,
  now: number,
  runId?: string,
  excludedSources: readonly string[] = [],
): boolean {
  return db.transaction(() => {
    const pending = db
      .prepare(
        "SELECT 1 FROM knowledge_frontier WHERE batch_id=? AND status IN ('pending','offered','deferred') LIMIT 1",
      )
      .get(batchId);
    // Do not settle or delete hidden candidates. Their existing retry deadline
    // becomes eligible again when all supporting sources are readable.
    if (pending || pendingCandidateDecisions(db, batchId, excludedSources).length) return false;
    // Cohort metadata may have been erased by privacy cleanup while a frontier
    // call awaited another writer slice. A missing decision must never settle it.
    const required = db
      .prepare<[string], { id: string | null }>(
        `SELECT json_extract(r.payload_json,'$.organizationCohortId') AS id
      FROM knowledge_batches b JOIN cognition_runs r ON r.id=b.run_id WHERE b.id=?`,
      )
      .get(batchId);
    if (
      required?.id &&
      !db
        .prepare(
          "SELECT 1 FROM knowledge_organization_cohorts WHERE id=? AND batch_id=? AND status IN ('completed','deferred')",
        )
        .get(required.id, batchId)
    )
      return false;
    if (
      db
        .prepare(
          "SELECT 1 FROM knowledge_organization_cohorts WHERE batch_id=? AND status='pending'",
        )
        .get(batchId)
    )
      return false;
    const batch = db
      .prepare<[string], { status: string }>("SELECT status FROM knowledge_batches WHERE id=?")
      .get(batchId);
    if (!batch)
      throw new KnowledgeStorageError("reference_invalid", "Maintenance batch does not exist");
    if (runId) {
      const owner = db
        .prepare("SELECT 1 FROM knowledge_batches WHERE id=? AND run_id=?")
        .get(batchId, runId);
      if (!owner)
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Maintenance batch belongs to another run",
        );
    }
    if (batch.status === "completed") return true;
    if (batch.status === "abandoned")
      throw new KnowledgeStorageError("revision_conflict", "Batch was abandoned");
    if (!db.prepare("SELECT 1 FROM knowledge_frontier WHERE batch_id=? LIMIT 1").get(batchId))
      throw new KnowledgeStorageError(
        "reference_invalid",
        "Cannot complete a batch without seed obligations",
      );
    db.prepare(
      "UPDATE knowledge_batches SET status='completed',finished_at=?,updated_at=?,revision=revision+1 WHERE id=?",
    ).run(now, now, batchId);
    db.prepare(
      "UPDATE knowledge_work SET status='completed',updated_at=? WHERE batch_id=? AND status='batched'",
    ).run(now, batchId);
    return true;
  })();
}

/** Priority inheritance changes neither reservations nor a run's retry deadline. */
export function promoteBlockingKnowledgeBatches(
  db: Database.Database,
  input: { work: CreateKnowledgeBatch["work"][number]; regionNodeIds: string[] },
  now: number,
): number {
  return db.transaction(() => {
    // One real witness is sufficient; writer reads never scale with group size.
    const expected = input.work;
    const work = getKnowledgeWork(db, expected.id);
    if (
      !work ||
      work.status !== "pending" ||
      work.generation !== expected.generation ||
      work.inputRevision !== expected.inputRevision
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Blocking work changed before promotion",
      );
    assertCurrentWorkRevision(db, work);
    const tier = work.tier;
    if (
      tier === "routine" ||
      work.dueAt > now ||
      ["pending_content", "derivation"].includes(work.lastError ?? "")
    )
      return 0;
    return db
      .prepare(
        `UPDATE knowledge_batches SET tier=?,updated_at=?,revision=revision+1
      WHERE status IN ('pending','running','deferred')
        AND CASE tier WHEN 'immediate' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END > ?
        AND id IN (SELECT batch_id FROM knowledge_batch_regions
          WHERE node_id IN (SELECT value FROM json_each(?)))`,
      )
      .run(tier, now, ranks[tier], JSON.stringify(input.regionNodeIds)).changes;
  })();
}

/** Adopt newly queued overlapping evidence before the next BFS offer, under the same locks. */
export function appendKnowledgeBatchWork(
  db: Database.Database,
  input: {
    batchId: string;
    work: CreateKnowledgeBatch["work"];
    frontier: KnowledgeFrontierInput[];
    regionNodeIds: string[];
  },
  now: number,
): void {
  db.transaction(() => {
    let tier: MaintenanceTier = "routine";
    for (const expected of input.work) {
      const work = getKnowledgeWork(db, expected.id);
      if (
        !work ||
        work.status !== "pending" ||
        waitingForKnowledgeRetry(work, now) ||
        work.generation !== expected.generation ||
        work.inputRevision !== expected.inputRevision
      )
        throw new KnowledgeStorageError(
          "revision_conflict",
          "Overlapping work changed before adoption",
        );
      assertCurrentWorkRevision(db, work);
      if (ranks[work.tier] < ranks[tier]) tier = work.tier;
      const key = work.subjectKind === "source" ? `source:${work.subjectId}` : work.subjectId;
      if (
        !input.frontier.some(
          (item) =>
            item.nodeId === key &&
            (work.subjectKind !== "source" ||
              String(item.inputVersions[key]) === work.inputRevision),
        )
      )
        throw new KnowledgeStorageError(
          "reference_invalid",
          "Adopted work requires its own frontier obligation",
        );
    }
    db.prepare(
      `UPDATE knowledge_batches SET tier=?,updated_at=?,revision=revision+1
      WHERE id=? AND status IN ('pending','running','deferred')
        AND CASE tier WHEN 'immediate' THEN 0 WHEN 'soon' THEN 1 ELSE 2 END > ?`,
    ).run(tier, now, input.batchId, ranks[tier]);
    assertCandidateReservation(
      db,
      input.work.map((item) => item.id),
      input.batchId,
    );
    reserveKnowledgeRegion(db, input.batchId, input.regionNodeIds);
    appendKnowledgeFrontier(db, input.batchId, input.frontier);
    for (const expected of input.work)
      db.prepare(
        "UPDATE knowledge_work SET status='batched',batch_id=?,attempts=attempts+1,updated_at=? WHERE id=?",
      ).run(input.batchId, now, expected.id);
  })();
}
