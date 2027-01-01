// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { cognitionAuthoredSqlExclusion } from "../cognition-authored.js";
import { brainSourceInclusionSql, excludedDocumentIds } from "../source-exclusion.js";
import { enqueueKnowledgeWork, reserveKnowledgeRegion } from "./work.js";
import { knowledgeWorkParkedSql } from "./work-retry.js";
import {
  assertKnowledgeReconciliation,
  readKnowledgeCollectionRevision,
  type KnowledgeReconciliationReceipt,
} from "./reconciliation.js";
import { assertKnowledgeRunFence, type KnowledgeRunFence } from "./run-fence.js";
import { KnowledgeStorageError } from "./types.js";
import { knowledgeHash } from "./storage-validation.js";
import { parseClaimMarkup } from "./claims.js";
import { saveKnowledgeNode, getKnowledgeNode } from "./storage.js";
import { isKnowledgeEvidenceReadable, pendingRemovalClause } from "./storage-source-fence.js";
import { parseClaimReference } from "./references.js";

import {
  assertWikiPublicationReceipt,
  assertWikiSourceDiversity,
  type WikiPublicationReceipt,
} from "./wiki-publication.js";
import { KNOWLEDGE_DISCOVERY_POLICY, ORGANIZATION_RETRY_SQL } from "./discovery-policy.js";
import {
  joinedKnowledgeSourceRevisionSql,
  readKnowledgeSourceRevision,
} from "./source-revision.js";
import type Database from "better-sqlite3";
import type { SaveKnowledgeNodeInput } from "./types.js";
export { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
export type DiscoveryPhase = "interpretation" | "organization" | "conversion";
export interface KnowledgeCoverageInput {
  subjectId: string;
  inputRevision: string;
  phase: DiscoveryPhase;
  policyVersion: string;
  status: "considered" | "gated" | "deferred" | "failed";
  reconsiderAt?: number;
  /** Trusted run observation; never supplied by the synthesis model. */
  retrievalBoundary?: string;
}

/** A discovery judgement never advances another phase's coverage. */
export function recordKnowledgeCoverage(
  db: Database.Database,
  input: KnowledgeCoverageInput,
  now: number,
): void {
  const sourceRevision = readKnowledgeSourceRevision(db, input.subjectId);
  if (
    !sourceRevision ||
    !isKnowledgeEvidenceReadable(db, input.subjectId) ||
    sourceRevision !== input.inputRevision
  )
    throw new KnowledgeStorageError(
      "revision_conflict",
      "Discovery input changed before coverage commit",
    );
  db.prepare(
    `INSERT INTO knowledge_discovery_coverage(subject_id,input_revision,phase,policy_version,status,reviewed_at,reconsider_at,retrieval_boundary)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(subject_id,input_revision,phase,policy_version) DO UPDATE SET
    status=excluded.status,reviewed_at=excluded.reviewed_at,reconsider_at=excluded.reconsider_at,
    retrieval_boundary=CASE WHEN knowledge_discovery_coverage.retrieval_reconsidered=0 THEN
      COALESCE(MAX(knowledge_discovery_coverage.retrieval_boundary,excluded.retrieval_boundary),knowledge_discovery_coverage.retrieval_boundary,excluded.retrieval_boundary)
      ELSE NULL END`,
  ).run(
    input.subjectId,
    input.inputRevision,
    input.phase,
    input.policyVersion,
    input.status,
    now,
    input.reconsiderAt ?? null,
    input.phase === "organization" && input.status === "considered"
      ? (input.retrievalBoundary ?? null)
      : null,
  );
}

export interface DiscoveryDocument {
  id: string;
  contentHash: string;
  /** Includes metadata changes independently of the body/quote hash. */
  sourceRevision: string;
  title: string;
  sourceCreatedAt: string;
  sourceUpdatedAt: string;
}
export interface KnowledgeDiscoveryBacklogOptions {
  phase: DiscoveryPhase;
  limit: number;
  now: number;
  policyVersion?: string;
  /** Leave retries handled by listOrganizationAdmissions out of initial admission. */
  skipOrganizationReviews?: boolean;
  direction?: "recent-first" | "oldest-first";
  sourceId?: string;
  /** Explicit initial inventory only; cutoff is fixed to the inventory start. */
  recentInventoryWindowMs?: number;
  /** Recent inventory belongs to the live allowance, not historical admission caps. */
  excludeRecentInventoryWindowMs?: number;
  /**
   * Oldest `source_created_at` admitted (ISO instant); older documents are
   * beyond the history horizon. See `history-horizon.ts`.
   */
  notBefore?: string;
}

/**
 * Whether a document belongs, at its current content, to its source's recent
 * initial inventory: dated within the window before the inventory began. One
 * bound parameter, the window in days. Trusted SQL aliases only.
 */
export function recentInventoryDocumentSql(alias: string): string {
  return `EXISTS(SELECT 1 FROM source_inventory_documents si JOIN source_inventories inv ON inv.id=si.inventory_id WHERE si.document_id=${alias}.id AND si.input_revision=${alias}.content_hash AND julianday(${alias}.source_created_at)>=julianday(inv.first_received_at/1000.0,'unixepoch')-?)`;
}

/**
 * The backlog's conditions on the knowledge ledgers for one document at one
 * revision: not covered for the phase and policy, not already pending or
 * batched, and not parked. Binds the phase, the policy version and now.
 */
function backlogLedgerSql(id: string, revision: string, skipOrganizationReviews = false): string {
  // A due retry already has its own review path. Counting it as discovery
  // as well would consume a historical slot before unseen evidence can use it.
  const reviews = skipOrganizationReviews ? ` OR (${ORGANIZATION_RETRY_SQL})` : "";
  return `NOT EXISTS(SELECT 1 FROM knowledge_discovery_coverage c WHERE c.subject_id=${id}
        AND c.input_revision=${revision} AND c.phase=? AND c.policy_version=?
        AND (c.reconsider_at IS NULL OR c.reconsider_at>? OR (c.status='considered' AND c.retrieval_reconsidered=1)${reviews}))
      AND NOT EXISTS(SELECT 1 FROM knowledge_work w WHERE w.subject_kind='source' AND w.subject_id=${id}
        AND w.input_revision=${revision} AND w.status IN ('pending','batched'))
      AND NOT ${knowledgeWorkParkedSql("'source'", id, revision)}`;
}

/**
 * Recent-first admission, not a recency cutoff on understanding. Durable coverage
 * makes a restart or a newly connected source naturally eligible. A document's
 * occurrence date is independent of the time it first becomes available here.
 *
 * The read walks a source's documents in date order past every one already
 * covered or queued, and each one's revision lies past its content on the
 * document row, so on a large, mostly covered source it is heavy and costs
 * about the same for one match as for many. The engine runs it on a read
 * worker and asks for as many as it may admit.
 */
export function listKnowledgeDiscoveryBacklog(
  db: Database.Database,
  options: KnowledgeDiscoveryBacklogOptions,
): DiscoveryDocument[] {
  const exclusion = cognitionAuthoredSqlExclusion("d.source_id");
  return db
    .prepare<unknown[], DiscoveryDocument>(
      `SELECT d.id,d.content_hash AS contentHash,${joinedKnowledgeSourceRevisionSql()} AS sourceRevision,d.title,
    d.source_created_at AS sourceCreatedAt,d.source_updated_at AS sourceUpdatedAt FROM documents d
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE COALESCE(r.deleted,0)=0 AND ${exclusion.sql || "1"}${pendingRemovalClause(db)}
      ${options.sourceId === undefined ? "" : "AND d.source_id=?"}
      ${options.notBefore === undefined ? "" : "AND d.source_created_at>=?"}
      ${options.recentInventoryWindowMs === undefined ? "" : `AND ${recentInventoryDocumentSql("d")}`}
      ${options.excludeRecentInventoryWindowMs === undefined ? "" : `AND NOT ${recentInventoryDocumentSql("d")}`}
      AND ${backlogLedgerSql("d.id", joinedKnowledgeSourceRevisionSql(), options.skipOrganizationReviews)}
    ORDER BY d.source_created_at ${options.direction === "oldest-first" ? "ASC" : "DESC"},d.id LIMIT ?`,
    )
    .all(
      ...exclusion.params,
      ...(options.sourceId === undefined ? [] : [options.sourceId]),
      ...(options.notBefore === undefined ? [] : [options.notBefore]),
      ...(options.recentInventoryWindowMs === undefined
        ? []
        : [options.recentInventoryWindowMs / 86_400_000]),
      ...(options.excludeRecentInventoryWindowMs === undefined
        ? []
        : [options.excludeRecentInventoryWindowMs / 86_400_000]),
      options.phase,
      options.policyVersion ?? KNOWLEDGE_DISCOVERY_POLICY,
      options.now,
      Math.max(1, Math.min(500, options.limit)),
    );
}

/**
 * Whether a document the backlog returned is still current at the revision it
 * was returned at and still meets the backlog's ledger conditions: one
 * document's revision and an index seek per ledger. A caller admitting from an
 * earlier read checks each document with this first.
 */
export function isInKnowledgeDiscoveryBacklog(
  db: Database.Database,
  document: Pick<DiscoveryDocument, "id" | "sourceRevision">,
  options: Pick<
    KnowledgeDiscoveryBacklogOptions,
    "phase" | "now" | "policyVersion" | "skipOrganizationReviews"
  >,
): boolean {
  return !!db
    .prepare<[string, string, string, string, number], { one: number }>(
      `SELECT 1 AS one FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
        WHERE d.id=? AND ${joinedKnowledgeSourceRevisionSql()}=? AND COALESCE(r.deleted,0)=0${pendingRemovalClause(db)}
        AND ${backlogLedgerSql("d.id", joinedKnowledgeSourceRevisionSql(), options.skipOrganizationReviews)}`,
    )
    .get(
      document.id,
      document.sourceRevision,
      options.phase,
      options.policyVersion ?? KNOWLEDGE_DISCOVERY_POLICY,
      options.now,
    );
}

export interface KnowledgeCandidateInput {
  id: string;
  /** Trusted creation-inventory snapshot, supplied by the tool runtime only. */
  expectedInventoryRevision?: number;
  identityKey: string;
  title: string;
  scope: string;
  evidenceVersions: Record<string, string>;
}
export interface KnowledgeCandidate {
  id: string;
  identityKey: string;
  title: string;
  scope: string;
  evidenceIds: string[];
  revision: number;
  status: "proposed" | "deferred" | "published" | "merged" | "dismissed";
  nodeId: string | null;
}
export type KnowledgeCandidateWriteResult = KnowledgeCandidate & {
  creationInventoryRevision: number;
  /** Exact post-write generation, internal to the trusted maintenance runtime. */
  reconciliationReceipt?: KnowledgeReconciliationReceipt;
};
function candidateWriteResult(
  db: Database.Database,
  candidate: KnowledgeCandidate,
  fence?: KnowledgeRunFence,
): KnowledgeCandidateWriteResult {
  return {
    ...candidate,
    creationInventoryRevision: readKnowledgeCollectionRevision(db, "wiki_scope"),
    ...(fence?.reconciliation
      ? {
          reconciliationReceipt: {
            collection: "wiki" as const,
            revision: readKnowledgeCollectionRevision(db, "wiki"),
          },
        }
      : {}),
  };
}
interface CandidateRow extends Omit<KnowledgeCandidate, "evidenceIds"> {
  evidenceJson: string;
}
function candidateRow(db: Database.Database, row: CandidateRow): KnowledgeCandidate | null {
  const { evidenceJson, ...rest } = row;
  const evidenceIds = JSON.parse(evidenceJson) as string[];
  if (evidenceIds.some((id) => !isKnowledgeEvidenceReadable(db, id))) return null;
  return { ...rest, evidenceIds };
}

// A candidate's title and scope can repeat any of its sources. Omit the
// entire row before LIMIT so its id cannot become a background cursor. Walk
// the candidate's bounded evidence list, probing documents by primary key.
function candidateQuery(excludedSources: readonly string[]) {
  const allowed = brainSourceInclusionSql(excludedSources, "d.source_id");
  const filter = excludedSources.length
    ? `NOT EXISTS (SELECT 1 FROM json_each(c.evidence_ids_json) e
         CROSS JOIN documents d ON d.id=e.value WHERE NOT (${allowed.sql}))`
    : "1";
  return {
    sql: `SELECT c.id,c.identity_key AS identityKey,c.title,c.scope,c.evidence_ids_json AS evidenceJson,
      c.revision,c.status,c.node_id AS nodeId FROM knowledge_candidates c WHERE ${filter}`,
    params: allowed.params,
  };
}
export function getKnowledgeCandidate(
  db: Database.Database,
  id: string,
  excludedSources: readonly string[] = [],
): KnowledgeCandidate | null {
  const query = candidateQuery(excludedSources);
  const row = db
    .prepare<string[], CandidateRow>(`${query.sql} AND c.id=?`)
    .get(...query.params, id);
  return row ? candidateRow(db, row) : null;
}
/** Cursor advances over scanned identities too, so privacy filtering cannot strand pagination. */
export function listKnowledgeCandidates(
  db: Database.Database,
  options: { afterId?: string; limit?: number; status?: KnowledgeCandidate["status"] } = {},
  excludedSources: readonly string[] = [],
): { items: KnowledgeCandidate[]; nextCursor: string | null } {
  const limit = Math.max(1, Math.min(100, options.limit ?? 30));
  const query = candidateQuery(excludedSources);
  const rows = db
    .prepare<(string | number | null)[], CandidateRow>(
      `${query.sql} AND c.id>? AND (? IS NULL OR c.status=?) ORDER BY c.id LIMIT ?`,
    )
    .all(
      ...query.params,
      options.afterId ?? "",
      options.status ?? null,
      options.status ?? null,
      limit,
    );
  return {
    items: rows.flatMap((row) => {
      const value = candidateRow(db, row);
      return value ? [value] : [];
    }),
    nextCursor: rows.length === limit ? rows[rows.length - 1]!.id : null,
  };
}
/** Candidate inventory keys are document identities, not claim-reference syntax. */
export function assertKnowledgeCandidateEvidenceIds(ids: readonly string[]): void {
  if (ids.some((id) => id.startsWith("source:")))
    throw new KnowledgeStorageError(
      "reference_invalid",
      'evidenceVersions keys must be bare document IDs, not "source:<documentId>" references. Use the returned documentId as the key and its exact observed source revision as the value; do not change or guess the revision.',
    );
}

/** Stable identity is chosen only after retrieval-based reconciliation, never inferred from a title alone. */
export function proposeKnowledgeCandidate(
  db: Database.Database,
  input: KnowledgeCandidateInput,
  now: number,
  runFence?: KnowledgeRunFence,
  excludedSources: readonly string[] = [],
): KnowledgeCandidateWriteResult {
  if (
    !input.identityKey.trim() ||
    input.identityKey.length > 500 ||
    !input.title.trim() ||
    input.title.length > 1000 ||
    input.scope.length > 8000
  )
    throw new KnowledgeStorageError("claim_invalid", "Invalid page candidate scope");
  const ids = Object.keys(input.evidenceVersions);
  assertKnowledgeCandidateEvidenceIds(ids);
  if (!ids.length || ids.length > 64)
    throw new KnowledgeStorageError(
      "claim_invalid",
      "A page candidate needs between one and 64 evidence sources",
    );
  return db.transaction(() => {
    assertKnowledgeRunFence(db, runFence);
    if (input.expectedInventoryRevision !== undefined)
      assertKnowledgeReconciliation(db, {
        collection: "wiki_scope",
        revision: input.expectedInventoryRevision,
      });
    if (excludedDocumentIds(db, excludedSources, ids).size)
      throw new KnowledgeStorageError("reference_invalid", "Candidate evidence is unavailable");
    for (const id of ids) {
      const sourceRevision = readKnowledgeSourceRevision(db, id);
      if (
        !sourceRevision ||
        !isKnowledgeEvidenceReadable(db, id) ||
        sourceRevision !== input.evidenceVersions[id]
      )
        throw new KnowledgeStorageError("revision_conflict", "Candidate evidence changed");
    }
    const existing = db
      .prepare<[string], { id: string }>("SELECT id FROM knowledge_candidates WHERE identity_key=?")
      .get(input.identityKey);
    if (existing) {
      // A matching identity may have completely different evidence.
      const candidate = getKnowledgeCandidate(db, existing.id, excludedSources);
      if (!candidate)
        throw new KnowledgeStorageError("reference_invalid", "Candidate evidence is unavailable");
      return candidateWriteResult(db, candidate, runFence);
    }
    db.prepare(
      `INSERT INTO knowledge_candidates(id,identity_key,title,scope,evidence_ids_json,created_at,updated_at,status)
      VALUES(?,?,?,?,?,?,?,'proposed')`,
    ).run(input.id, input.identityKey, input.title, input.scope, JSON.stringify(ids), now, now);
    return candidateWriteResult(db, getKnowledgeCandidate(db, input.id)!, runFence);
  })();
}
export function settleKnowledgeCandidate(
  db: Database.Database,
  input: {
    id: string;
    expectedRevision: number;
    status: KnowledgeCandidate["status"];
    nodeId?: string;
    reconsiderAt?: number;
  },
  now: number,
  runFence?: KnowledgeRunFence,
  excludedSources: readonly string[] = [],
): KnowledgeCandidateWriteResult {
  return db.transaction(() => {
    assertKnowledgeRunFence(db, runFence);
    if (
      input.reconsiderAt !== undefined &&
      (!Number.isFinite(input.reconsiderAt) || input.reconsiderAt <= now)
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Candidate reconsiderAt must be a future timestamp in milliseconds",
      );
    const candidate = getKnowledgeCandidate(db, input.id, excludedSources);
    if (!candidate || candidate.revision !== input.expectedRevision)
      throw new KnowledgeStorageError("revision_conflict", "Candidate changed");
    if (
      (candidate.status === "published" || candidate.status === "merged") &&
      (input.status !== candidate.status || input.nodeId !== candidate.nodeId)
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Published identity must remain attached to its canonical page",
      );
    if (input.status === "published" || input.status === "merged") {
      const node = input.nodeId ? getKnowledgeNode(db, input.nodeId) : null;
      if (!node || node.kind !== "wiki")
        throw new KnowledgeStorageError(
          "reference_invalid",
          "Candidate publication requires a live wiki",
        );
      assertCandidateGrounded(db, node.id, candidate.evidenceIds);
    }
    db.prepare(
      "UPDATE knowledge_candidates SET status=?,node_id=?,reconsider_at=?,revision=revision+1,updated_at=?,decision_pending=?,decision_generation=decision_generation+CASE WHEN ?=1 AND decision_pending=1 THEN 0 ELSE 1 END WHERE id=?",
    ).run(
      input.status,
      input.nodeId ?? null,
      input.reconsiderAt ?? null,
      now,
      input.status === "proposed" && input.reconsiderAt === undefined ? 1 : 0,
      input.status === "proposed" && input.reconsiderAt === undefined ? 1 : 0,
      input.id,
    );
    return candidateWriteResult(db, getKnowledgeCandidate(db, input.id)!, runFence);
  })();
}
export function knowledgeDiscoveryIdentity(
  documentId: string,
  revision: string,
  phase: DiscoveryPhase,
): string {
  return `discovery_${knowledgeHash([documentId, revision, phase, KNOWLEDGE_DISCOVERY_POLICY])}`;
}

export function assertCandidateGrounded(
  db: Database.Database,
  nodeId: string,
  evidenceIds: string[],
  budget: { remaining: number } = { remaining: 8192 },
): void {
  const expected = new Set(evidenceIds);
  const visited = new Set<string>();
  const pending: Array<{ id: string; claimId: string | null }> = [{ id: nodeId, claimId: null }];
  const dependencies = db.prepare<
    [string, string | null, string | null, number],
    { kind: string; id: string; ref: string }
  >(
    "SELECT target_kind AS kind,target_id AS id,ref FROM knowledge_dependencies WHERE node_id=? AND (? IS NULL OR claim_id=?) AND relation='supports' LIMIT ?",
  );
  while (pending.length) {
    const { id, claimId } = pending.pop()!;
    const key = JSON.stringify([id, claimId]);
    if (visited.has(key)) continue;
    visited.add(key);
    const rows = dependencies.all(id, claimId, claimId, Math.max(1, budget.remaining + 1));
    budget.remaining -= rows.length + 1;
    if (budget.remaining < 0)
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Candidate grounding exceeds the bounded traversal budget",
      );
    for (const input of rows) {
      if (input.kind === "source" && expected.has(input.id)) return;
      if (input.kind === "node") {
        const ref = parseClaimReference(input.ref);
        if (ref.selector?.kind === "claim")
          pending.push({ id: input.id, claimId: ref.selector.id });
      }
    }
  }
  throw new KnowledgeStorageError(
    "claim_invalid",
    "Canonical page must connect to the candidate's declared evidence",
  );
}

/** Publication and identity ownership commit together: a racing proposal cannot leave an orphan wiki. */
export function publishKnowledgeCandidate(
  db: Database.Database,
  input: {
    candidateId: string;
    expectedCandidateRevision: number;
    node: SaveKnowledgeNodeInput;
    creationReceipt?: WikiPublicationReceipt;
  },
  now: number,
  excludedSources: readonly string[] = [],
): ReturnType<typeof saveKnowledgeNode> {
  return db.transaction(() => {
    const candidate = getKnowledgeCandidate(db, input.candidateId, excludedSources);
    if (
      !candidate ||
      candidate.revision !== input.expectedCandidateRevision ||
      candidate.status !== "proposed"
    )
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Page candidate changed before publication",
      );
    if (
      input.node.kind !== "wiki" ||
      input.node.expectedRevision !== 0 ||
      !parseClaimMarkup(input.node.markdown).claims.length
    )
      throw new KnowledgeStorageError(
        "claim_invalid",
        "A new page must contain grounded claim spans",
      );
    assertWikiPublicationReceipt(db, candidate.id, input.creationReceipt);
    const result = saveKnowledgeNode(db, input.node, now);
    assertCandidateGrounded(db, result.node.id, candidate.evidenceIds);
    assertWikiSourceDiversity(db, result.node.id);
    // A planner tick can start the due review before discovery settles even
    // its first source. Keep the page in the creating batch's region so it
    // can adopt the review, or leave it pending until release if already full.
    if (input.node.runFence)
      reserveKnowledgeRegion(db, input.node.runFence.batchId, [result.node.id]);
    // Publication must not depend on the creating turn remembering integration targets.
    // Review chooses placement; a standalone page remains a valid outcome.
    enqueueKnowledgeWork(
      db,
      {
        id: `kw_${randomUUID()}`,
        subjectId: result.node.id,
        subjectKind: "node",
        reason: "review",
        inputRevision: String(result.node.revision),
        tier: "soon",
        dueAt: now,
      },
      now,
    );
    settleKnowledgeCandidate(
      db,
      {
        id: candidate.id,
        expectedRevision: candidate.revision,
        status: "published",
        nodeId: result.node.id,
      },
      now,
    );
    return {
      ...result,
      ...(input.node.runFence?.reconciliation
        ? {
            reconciliationReceipt: {
              collection: "wiki" as const,
              revision: readKnowledgeCollectionRevision(db, "wiki"),
            },
          }
        : {}),
    };
  })();
}
