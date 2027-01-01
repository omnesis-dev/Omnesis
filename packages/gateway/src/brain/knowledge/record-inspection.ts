// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { createBrainSourceFence, type BrainSourceFence } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY, ORGANIZATION_RETRY_SQL } from "./discovery-policy.js";
import { projectionId } from "./document-context.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { knowledgeLookup, withKnowledgeLookups } from "./read-lookups.js";
import { isClaimIdentifier } from "./references.js";
import { knowledgeDocumentsReadable } from "./retrieval-fence.js";
import { routedStatementReplacedSql } from "./route-outcomes.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { pendingRemovalClause } from "./storage-source-fence.js";
import { inspectionDependencies } from "./verification-visibility.js";
import { KNOWLEDGE_WORK_PARKED } from "./work-retry.js";
import type { KnowledgeCoverageInput } from "./discovery.js";
import type { IndexLead } from "./index-inspection-leads.js";
import type { ReviewInspectionOptions } from "./review-inspection.js";
import type { KnowledgeWork } from "./work.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const MAX_WORK = 8;
const MAX_TARGETS = 8;
const MAX_ROUTES = 4;
const MAX_OWNERS = 16;

export interface RecordCoverage {
  phase: "interpretation" | "organization";
  status: KnowledgeCoverageInput["status"];
  reviewedAt: number;
  reconsiderAt: number | null;
  retrieval: "awaiting_publication" | "reconsideration_due" | null;
}

export interface RecordWork extends Pick<
  KnowledgeWork,
  "reason" | "status" | "batchId" | "updatedAt"
> {
  dueAt: number | null;
  parked: boolean;
}

export type RecordRoute = Pick<IndexLead, "reason" | "disposition" | "resultRevision"> & {
  claimId: string;
};
export interface RecordTarget {
  id: string;
  kind: "wiki" | "loop" | "doc_annotation" | "person_annotation";
  title: string;
  revision: number;
  createdAt: number;
  routes: RecordRoute[];
}

export interface KnowledgeRecordInspection {
  id: string;
  title: string;
  asOf: number;
  coverage: RecordCoverage[];
  work: RecordWork[];
  targets: RecordTarget[];
  truncated: boolean;
}

/** Resolve the exact stream and current generation. Read no body, including
 * when checking another input before disclosing a shared batch link. */
function original(db: Db, id: string, fence: BrainSourceFence) {
  const row = knowledgeLookup<
    [string],
    { source: string; type: string | null; title: string; revision: string }
  >(
    db,
    `SELECT d.source_id source,json_extract(d.metadata,'$.documentType') type,
      coalesce(substr(d.title,1,180),'') title,${joinedKnowledgeSourceRevisionSql()} revision
      FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
      WHERE d.id=? AND d.provider_id!='' AND coalesce(r.deleted,0)=0
        AND ${boundedOriginalHeaderSql}${pendingRemovalClause(db)}
        AND NOT EXISTS (SELECT 1 FROM knowledge_cascade_jobs j
          WHERE j.kind='purge' AND j.target_kind='source' AND j.target_id=d.id)`,
  ).get(id);
  if (
    !row?.source ||
    fence.excludesSource(row.source) ||
    isCognitionAuthoredDocument(row.source, row.type)
  )
    return;
  return row;
}

/** A route can outlive a task, a projection or its evidence. Apply the
 * current page and owner gates before disclosing even a target ID. */
function targetReader(
  db: Db,
  fence: BrainSourceFence,
  tasks: boolean,
  now: number,
  limit: () => void,
) {
  type Header = Pick<RecordTarget, "kind" | "title" | "revision"> & { ownerId: string | null };
  const header = knowledgeLookup<[string], Header>(
    db,
    `SELECT kind,substr(title,1,180) title,revision,owner_id ownerId FROM knowledge_nodes
       WHERE id=? AND validity='current' AND kind IN ('wiki','loop','doc_annotation','person_annotation')`,
  );
  const visible = inspectionDependencies(
    db,
    fence,
    tasks,
    64,
    (id) => !!original(db, id, fence),
    limit,
  );
  // The projection may be correctly marked stale due to an ancestor while
  // the local node still says current. Withhold even the title in that case.
  const current = knowledgeLookup<[string]>(
    db,
    "SELECT 1 FROM documents WHERE id=? AND json_extract(metadata,'$.extra.knowledgeValidity')='current'",
  );
  function read(id: string) {
    if (!isClaimIdentifier(id) || fence.excludesSource(KNOWLEDGE_SOURCE_ID)) return;
    const node = header.get(id);
    if (!node || (node.kind === "loop" && !tasks)) return;
    const doc = projectionId(db, id, "nested");
    if (
      !doc ||
      !knowledgeDocumentsReadable(db, [{ documentId: doc }], "page-hint")[0] ||
      !current.get(doc)
    )
      return;
    if (isHistoricalKnowledgeOwner(db, { ...node, id, canonicalFields: {} }, now)) return;
    if (!visible(id)) return;
    return { id, kind: node.kind, title: node.title, revision: node.revision };
  }
  // One transaction-local allowance across all targets, work seeds and
  // later additions to their batches. Repeated appearances cost one walk.
  const seen = new Map<string, ReturnType<typeof read>>();
  return (id: string) => {
    if (!seen.has(id)) {
      if (seen.size >= MAX_OWNERS) {
        limit();
        return;
      }
      seen.set(id, read(id));
    }
    return seen.get(id);
  };
}

/** Limit the raw pairs before testing a statement against an older review.
 * Keep a null ID for an obsolete pair so it still counts toward the scan
 * limit. A rename alone can advance meaning_revision without replacing the claim. */
function routes(db: Db, id: string, revision: string, target: string, current: number) {
  type Pair = Omit<RecordRoute, "claimId"> & { claimId: string | null };
  return knowledgeLookup<[string, string, string, number, number], Pair>(
    db,
    `WITH pairs AS MATERIALIZED (
      SELECT * FROM knowledge_routing_hints WHERE source_id=? AND source_revision=? AND node_id=?
      ORDER BY claim_id LIMIT ?
    )
    SELECT c.id claimId,h.reason,h.disposition,h.result_revision resultRevision
    FROM pairs h LEFT JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
      AND h.reason IN ('linked_evidence','open_question','subject_update')
      AND c.verification!='stale' AND coalesce(h.result_revision,h.node_revision)<=?
      AND CASE WHEN c.meaning_revision<=coalesce(h.result_revision,h.node_revision) THEN 1
        ELSE ${routedStatementReplacedSql("current")}=0 END
    ORDER BY h.ordinal,h.claim_id`,
  ).all(id, revision, target, MAX_ROUTES + 1, current);
}

/** Current receipts only. A missing receipt cannot establish that the
 * document was never offered. No router replay or model decision is made. */
export function readKnowledgeRecordInspection(
  db: Db,
  id: string,
  now: number,
  options: ReviewInspectionOptions,
): KnowledgeRecordInspection | null {
  if (!isClaimIdentifier(id)) return null;
  return db.transaction(() => withKnowledgeLookups(db, inspect))();

  function inspect(): KnowledgeRecordInspection | null {
    const fence = createBrainSourceFence(db, () => options.settings.excludedSources);
    const record = original(db, id, fence);
    if (!record) return null;
    const { revision, title } = record;
    const tasks = options.tasksEnabled && labFeatureEnabled(db, "tasks");
    let truncated = false;
    const limit = () => {
      truncated = true;
    };
    const owner = targetReader(db, fence, tasks, now, limit);
    // One seek per phase, even when earlier policies left many receipts.
    const receipt = db.prepare<[number, string, string, string, string], RecordCoverage>(
      `SELECT phase,status,reviewed_at reviewedAt,
          CASE WHEN ${ORGANIZATION_RETRY_SQL} THEN coalesce(reconsider_at,reviewed_at+?)
            ELSE reconsider_at END reconsiderAt,
          CASE WHEN phase='organization' AND status='considered' THEN CASE
            WHEN retrieval_boundary IS NOT NULL AND retrieval_reconsidered=0 THEN 'awaiting_publication'
            WHEN retrieval_reconsidered=1 AND reconsider_at IS NOT NULL THEN 'reconsideration_due'
          END END retrieval
        FROM knowledge_discovery_coverage c WHERE subject_id=? AND input_revision=?
          AND phase=? AND policy_version=?`,
    );
    const coverage: RecordCoverage[] = [];
    for (const phase of ["interpretation", "organization"]) {
      const row = receipt.get(
        options.settings.knowledge.maxReviewIntervalMs,
        id,
        revision,
        phase,
        KNOWLEDGE_DISCOVERY_POLICY,
      );
      if (row) coverage.push(row);
    }
    const selected = db
      .prepare<[string, string, number], { id: string; createdAt: number }>(
        `SELECT node_id id,created_at createdAt FROM knowledge_discovery_targets
       WHERE source_id=? AND source_revision=? ORDER BY node_id LIMIT ?`,
      )
      .all(id, revision, MAX_TARGETS + 1);
    if (selected.length > MAX_TARGETS) truncated = true;
    const targets: RecordTarget[] = [];
    for (const row of selected.slice(0, MAX_TARGETS)) {
      const node = owner(row.id);
      if (!node) continue;
      const hints = routes(db, id, revision, row.id, node.revision);
      if (hints.length > MAX_ROUTES) truncated = true;
      targets.push({
        ...node,
        createdAt: row.createdAt,
        routes: hints
          .filter(
            (hint): hint is RecordRoute => hint.claimId !== null && isClaimIdentifier(hint.claimId),
          )
          .slice(0, MAX_ROUTES),
      });
    }
    // The subject index ends with rowid. Take a bounded window of the
    // most recently created attempts and never read their error text.
    const attempts = db
      .prepare<
        [string, string, string, number],
        Omit<RecordWork, "parked"> & {
          parked: number;
        }
      >(
        `SELECT reason,status,batch_id batchId,updated_at updatedAt,
        CASE WHEN status='pending' THEN due_at END dueAt,
        (status='deferred' AND last_error IS ?) parked
       FROM knowledge_work INDEXED BY knowledge_work_subject
       WHERE subject_kind='source' AND subject_id=? AND input_revision=? ORDER BY rowid DESC LIMIT ?`,
      )
      .all(KNOWLEDGE_WORK_PARKED, id, revision, MAX_WORK + 1);
    if (attempts.length > MAX_WORK) truncated = true;
    const work: RecordWork[] = [];
    for (const { parked, ...row } of attempts.slice(0, MAX_WORK)) {
      if (row.batchId && !visibleBatch(db, row.batchId, fence, owner, limit)) continue;
      work.push({ ...row, parked: !!parked });
    }
    return { id, title, asOf: now, coverage, work, targets, truncated };
  }
}

/** A link must not reveal an excluded joint decision, including a group
 * built around a task before the owner switched Tasks off. */
function visibleBatch(
  db: Db,
  batchId: string,
  fence: BrainSourceFence,
  owner: ReturnType<typeof targetReader>,
  limit: () => void,
): boolean {
  const batch = knowledgeLookup<[string], { subject: string | null }>(
    db,
    `SELECT c.subject_loop_id subject FROM knowledge_batches b
      LEFT JOIN knowledge_organization_cohorts c ON c.batch_id=b.id WHERE b.id=?`,
  ).get(batchId);
  if (!batch || (batch.subject && owner(batch.subject)?.kind !== "loop")) return false;
  const inputs = knowledgeLookup<[string], { kind: string; id: string; revision: string }>(
    db,
    `SELECT subject_kind kind,subject_id id,input_revision revision FROM knowledge_work
      WHERE batch_id=? LIMIT 17`,
  ).all(batchId);
  // A run can bring another page into review after it starts. The batch
  // reader exposes that page too, including any task added after admission.
  const frontier = knowledgeLookup<[string], { id: string }>(
    db,
    "SELECT node_id id FROM knowledge_frontier WHERE batch_id=? LIMIT 17",
  ).all(batchId);
  if (inputs.length > 16 || frontier.length > 16) {
    limit();
    return false;
  }
  for (const input of inputs) {
    if (input.kind === "source") {
      if (original(db, input.id, fence)?.revision !== input.revision) return false;
    } else if (!owner(input.id)) return false;
  }
  return frontier.every(({ id }) =>
    id.startsWith("source:") ? !!original(db, id.slice(7), fence) : !!owner(id),
  );
}
