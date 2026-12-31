// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OPEN_LOOP_SOURCE_ID, OPEN_LOOP_DOCUMENT_TYPE } from "../open-loop-source/source-meta.js";
import { brainSourceInclusionSql, excludedDocumentIds } from "../source-exclusion.js";
import { getKnowledgeCandidate, type KnowledgeCandidate } from "./discovery.js";
import { KNOWLEDGE_DISCOVERY_POLICY, ORGANIZATION_RETRY_SQL } from "./discovery-policy.js";
import { knowledgeWorkParkedSql } from "./work-retry.js";
import { isKnowledgeEvidenceReadable, pendingRemovalClause } from "./storage-source-fence.js";
import { KNOWLEDGE_SOURCE_ID, KNOWLEDGE_DOCUMENT_TYPE } from "./source-meta.js";
import { enqueueKnowledgeWork } from "./work.js";
import {
  joinedKnowledgeSourceRevisionSql,
  knowledgeSourceRevisionSql,
  readKnowledgeSourceRevision,
} from "./source-revision.js";
import type Database from "better-sqlite3";

export type OrganizationAdmission =
  | { kind: "candidate"; id: string; revision: number }
  | { kind: "coverage"; id: string; inputRevision: string; reviewedAt: number };

export interface OrganizationAdmissionOptions {
  now: number;
  limit: number;
  retryMs: number;
  initialDelayMs?: number;
  /** Sources excluded from the Brain: evidence from them is never revisited. */
  excludedSources?: readonly string[];
}

function visibility(db: Database.Database, excluded: readonly string[]) {
  // Filter unreadable evidence before LIMIT. Privacy cleanup can be deferred;
  // hidden candidates must not occupy every bounded scheduling slot meanwhile.
  const metadata = db
    .prepare<[], { name: string }>("PRAGMA table_info(documents)")
    .all()
    .some((column) => column.name === "metadata");
  const included = brainSourceInclusionSql(excluded, "d.source_id");
  const readable = `EXISTS(SELECT 1 FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE d.id=e.value AND COALESCE(r.deleted,0)=0 AND d.source_id NOT IN (?,?) AND ${included.sql}
    ${metadata ? "AND COALESCE(json_extract(d.metadata,'$.documentType'),'') NOT IN (?,?)" : ""}
    ${pendingRemovalClause(db)})`;
  const evidenceParams = [
    KNOWLEDGE_SOURCE_ID,
    OPEN_LOOP_SOURCE_ID,
    ...included.params,
    ...(metadata ? [KNOWLEDGE_DOCUMENT_TYPE, OPEN_LOOP_DOCUMENT_TYPE] : []),
  ];
  return { readable, evidenceParams };
}

// Live work carries the same source completion requirements. A retry
// must not take a slot again, shorten backoff, or override a park.
// Apply before LIMIT on the reader and again under the writer lock.
const available = `NOT EXISTS(SELECT 1 FROM knowledge_work w
  WHERE w.subject_kind='source' AND w.subject_id=c.subject_id
    AND w.input_revision=c.input_revision AND w.status IN ('pending','batched'))
  AND NOT ${knowledgeWorkParkedSql("'source'", "c.subject_id", "c.input_revision")}`;

// Candidates may fold into ordinary pending work. Do not bind a new
// decision to a running batch, a parked revision or a failed source
// review whose retry delay has not elapsed.
const canBind = `NOT EXISTS(SELECT 1 FROM knowledge_candidate_decision_work cw JOIN knowledge_work w ON w.id=cw.work_id
  WHERE cw.candidate_id=knowledge_candidates.id AND cw.generation=knowledge_candidates.decision_generation AND w.status IN ('pending','batched'))
  AND NOT EXISTS(SELECT 1 FROM json_each(evidence_ids_json) e
  CROSS JOIN documents d ON d.id=e.value
  LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
  WHERE EXISTS(SELECT 1 FROM knowledge_work w WHERE w.subject_kind='source' AND w.subject_id=d.id
    AND w.status='batched')
    OR EXISTS(SELECT 1 FROM knowledge_work w WHERE w.subject_kind='source' AND w.subject_id=d.id
      AND w.reason='review' AND w.input_revision=${joinedKnowledgeSourceRevisionSql()}
      AND w.status='pending' AND w.failures>0 AND w.due_at>?)
    OR ${knowledgeWorkParkedSql("'source'", "d.id", joinedKnowledgeSourceRevisionSql(), "'review'")})`;

/** Revisit already authorized evidence; this does not expand historical consent. */
export function listOrganizationAdmissions(
  db: Database.Database,
  options: OrganizationAdmissionOptions,
): OrganizationAdmission[] {
  const limit = Math.max(1, Math.min(100, options.limit));
  const { readable, evidenceParams } = visibility(db, options.excludedSources ?? []);
  // A candidate whose evidence is still in a running batch is being decided by
  // that batch: readmitting it would bump its revision under the run's decision.
  const rows = db
    .prepare<
      unknown[],
      {
        kind: "candidate" | "coverage";
        id: string;
        revision: number;
        inputRevision: string;
        reviewedAt: number;
        due: number;
      }
    >(
      `SELECT 'candidate' AS kind,id,revision,'' AS inputRevision,0 AS reviewedAt,
      COALESCE(reconsider_at,updated_at+CASE WHEN decision_pending=1 THEN ? ELSE ? END) AS due FROM knowledge_candidates
      WHERE status IN ('proposed','deferred')
      AND ${canBind}
      AND NOT EXISTS(SELECT 1 FROM json_each(evidence_ids_json) e WHERE NOT (${readable}))
    UNION ALL
    SELECT 'coverage',c.subject_id,0,c.input_revision,c.reviewed_at,
      COALESCE(c.reconsider_at,c.reviewed_at+?) AS due FROM knowledge_discovery_coverage c
      JOIN documents d ON d.id=c.subject_id AND ${knowledgeSourceRevisionSql()}=c.input_revision
      WHERE c.policy_version=? AND ${ORGANIZATION_RETRY_SQL}
      AND COALESCE(c.reconsider_at,c.reviewed_at+?)<=? AND ${available}
      AND EXISTS(SELECT 1 FROM json_each(json_array(c.subject_id)) e WHERE ${readable})
    ORDER BY due,id LIMIT ?`,
    )
    .all(
      options.initialDelayMs ?? options.retryMs,
      options.retryMs,
      options.now,
      ...evidenceParams,
      options.retryMs,
      KNOWLEDGE_DISCOVERY_POLICY,
      options.retryMs,
      options.now,
      ...evidenceParams,
      limit,
    );
  return rows.flatMap((row): OrganizationAdmission[] => {
    // Candidate deadlines are computed by the first arm of the union.
    if (row.due > options.now) return [];
    if (row.kind === "candidate")
      return getKnowledgeCandidate(db, row.id)
        ? [{ kind: "candidate", id: row.id, revision: row.revision }]
        : [];
    return isKnowledgeEvidenceReadable(db, row.id)
      ? [
          {
            kind: "coverage",
            id: row.id,
            inputRevision: row.inputRevision,
            reviewedAt: row.reviewedAt,
          },
        ]
      : [];
  });
}

/** Bind a candidate generation or due source review to durable work. */
export function admitKnowledgeOrganization(
  db: Database.Database,
  input: {
    admission: OrganizationAdmission;
    workPrefix: string;
    retryAt: number;
    /** Sources excluded from the Brain when the admission was selected. */
    excludedSources?: readonly string[];
  },
  now: number,
): boolean {
  return db.transaction(() => {
    const admission = input.admission;
    let ids: string[];
    let generation = 0;
    if (admission.kind === "candidate") {
      const candidate = getKnowledgeCandidate(db, admission.id);
      if (
        !candidate ||
        candidate.revision !== admission.revision ||
        !["proposed", "deferred"].includes(candidate.status)
      )
        return false;
      // Retries transfer their bindings. A fresh admission after a park must
      // not wait for the deferred work on the old revision to finish.
      const next = db
        .prepare<[string, number], { generation: number }>(
          `SELECT decision_generation+1 AS generation FROM knowledge_candidates WHERE id=? AND ${canBind}`,
        )
        .get(admission.id, now);
      if (!next) return false;
      generation = next.generation;
      ids = candidate.evidenceIds;
    } else {
      const current = db
        .prepare(
          `SELECT 1 FROM knowledge_discovery_coverage c
          WHERE c.subject_id=? AND c.input_revision=? AND c.policy_version=? AND c.reviewed_at=?
          AND ${ORGANIZATION_RETRY_SQL} AND (c.reconsider_at IS NULL OR c.reconsider_at<=?) AND ${available}`,
        )
        .get(
          admission.id,
          admission.inputRevision,
          KNOWLEDGE_DISCOVERY_POLICY,
          admission.reviewedAt,
          now,
        );
      if (!current) return false;
      ids = [admission.id];
    }
    if (excludedDocumentIds(db, input.excludedSources ?? [], ids).size > 0) return false;
    const sources: Array<{ id: string; revision: string }> = [];
    for (const id of ids) {
      if (!isKnowledgeEvidenceReadable(db, id)) return false;
      const sourceRevision = readKnowledgeSourceRevision(db, id);
      if (!sourceRevision) return false;
      if (admission.kind === "coverage" && sourceRevision !== admission.inputRevision) return false;
      sources.push({ id, revision: sourceRevision });
    }
    for (const [index, source] of sources.entries()) {
      const work = enqueueKnowledgeWork(
        db,
        {
          id: `${input.workPrefix}_${index}`,
          subjectId: source.id,
          subjectKind: "source",
          reason: "review",
          inputRevision: source.revision,
          tier: "routine",
          dueAt: now,
        },
        now,
      );
      if (admission.kind === "candidate")
        db.prepare(
          "INSERT OR IGNORE INTO knowledge_candidate_decision_work(candidate_id,generation,work_id) VALUES(?,?,?)",
        ).run(admission.id, generation, work.id);
    }
    if (admission.kind === "candidate")
      db.prepare(
        "UPDATE knowledge_candidates SET reconsider_at=?,revision=revision+1,decision_pending=1,decision_generation=? WHERE id=? AND revision=?",
      ).run(input.retryAt, generation, admission.id, admission.revision);
    else {
      // Enqueue is not review. Preserve the due time until settlement
      // and materialize an implicit legacy deadline so it stays due.
      db.prepare(
        "UPDATE knowledge_discovery_coverage SET reconsider_at=? WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=? AND reconsider_at IS NULL",
      ).run(now, admission.id, admission.inputRevision, KNOWLEDGE_DISCOVERY_POLICY);
    }
    return true;
  })();
}

/** Candidate context is orientation, never evidence that a claim is true. */
export function organizationCandidatesForSource(
  db: Database.Database,
  sourceId: string,
  excludedSources: readonly string[] = [],
): KnowledgeCandidate[] {
  const { readable, evidenceParams } = visibility(db, excludedSources);
  // Frontier construction repeats this per source. Drive the join from its
  // indexed reverse links, then check every premise only for matching rows.
  const rows = db
    .prepare<unknown[], { id: string }>(
      `SELECT c.id FROM knowledge_candidate_sources s
       CROSS JOIN knowledge_candidates c ON c.id=s.candidate_id
       WHERE s.document_id=? AND c.status IN ('proposed','deferred')
         AND NOT EXISTS(SELECT 1 FROM json_each(c.evidence_ids_json) e WHERE NOT (${readable}))
       ORDER BY c.updated_at,c.id LIMIT 20`,
    )
    .all(sourceId, ...evidenceParams);
  return rows.flatMap(({ id }) => {
    const candidate = getKnowledgeCandidate(db, id);
    return candidate ? [candidate] : [];
  });
}
