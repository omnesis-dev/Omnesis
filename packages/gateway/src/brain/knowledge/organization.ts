// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OPEN_LOOP_SOURCE_ID, OPEN_LOOP_DOCUMENT_TYPE } from "../open-loop-source/source-meta.js";
import { brainSourceInclusionSql, excludedDocumentIds } from "../source-exclusion.js";
import { getKnowledgeCandidate, type KnowledgeCandidate } from "./discovery.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { KNOWLEDGE_SOURCE_ID, KNOWLEDGE_DOCUMENT_TYPE } from "./source-meta.js";
import { enqueueKnowledgeWork } from "./work.js";
import { knowledgeSourceRevisionSql, readKnowledgeSourceRevision } from "./source-revision.js";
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
  const removed = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='removed_sources'")
    .get();
  const metadata = db
    .prepare<[], { name: string }>("PRAGMA table_info(documents)")
    .all()
    .some((column) => column.name === "metadata");
  const included = brainSourceInclusionSql(excluded, "oe.source_id");
  const readable = `EXISTS(SELECT 1 FROM documents oe LEFT JOIN knowledge_source_revisions r ON r.document_id=oe.id
    WHERE oe.id=e.value AND COALESCE(r.deleted,0)=0 AND oe.source_id NOT IN (?,?) AND ${included.sql}
    ${metadata ? "AND COALESCE(json_extract(oe.metadata,'$.documentType'),'') NOT IN (?,?)" : ""}
    ${removed ? "AND NOT EXISTS(SELECT 1 FROM removed_sources rs WHERE rs.id=oe.source_id)" : ""})`;
  const evidenceParams = [
    KNOWLEDGE_SOURCE_ID,
    OPEN_LOOP_SOURCE_ID,
    ...included.params,
    ...(metadata ? [KNOWLEDGE_DOCUMENT_TYPE, OPEN_LOOP_DOCUMENT_TYPE] : []),
  ];
  return { readable, evidenceParams };
}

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
      AND NOT EXISTS(SELECT 1 FROM knowledge_candidate_decision_work cw JOIN knowledge_work w ON w.id=cw.work_id
        WHERE cw.candidate_id=knowledge_candidates.id AND cw.generation=knowledge_candidates.decision_generation AND w.status IN ('pending','batched'))
      AND NOT EXISTS(SELECT 1 FROM json_each(evidence_ids_json) e JOIN knowledge_work w
        ON w.subject_kind='source' AND w.subject_id=e.value AND w.status='batched')
      AND NOT EXISTS(SELECT 1 FROM json_each(evidence_ids_json) e WHERE NOT (${readable}))
    UNION ALL
    SELECT 'coverage',c.subject_id,0,c.input_revision,c.reviewed_at,
      COALESCE(c.reconsider_at,c.reviewed_at+?) AS due FROM knowledge_discovery_coverage c
      JOIN documents d ON d.id=c.subject_id AND ${knowledgeSourceRevisionSql()}=c.input_revision
      WHERE c.phase='organization' AND c.policy_version=? AND (c.status IN ('gated','deferred','failed') OR (c.status='considered' AND c.retrieval_reconsidered=1 AND c.reconsider_at IS NOT NULL))
      AND EXISTS(SELECT 1 FROM json_each(json_array(c.subject_id)) e WHERE ${readable})
    ORDER BY due,id LIMIT ?`,
    )
    .all(
      options.initialDelayMs ?? options.retryMs,
      options.retryMs,
      ...evidenceParams,
      options.retryMs,
      KNOWLEDGE_DISCOVERY_POLICY,
      ...evidenceParams,
      limit,
    );
  return rows.flatMap((row): OrganizationAdmission[] => {
    // The due predicate belongs outside the union to share its computed deadline.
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

/** Bounded writer transaction binds reconsideration backoff to durable admission. */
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
    if (admission.kind === "candidate") {
      const candidate = getKnowledgeCandidate(db, admission.id);
      if (
        !candidate ||
        candidate.revision !== admission.revision ||
        !["proposed", "deferred"].includes(candidate.status)
      )
        return false;
      ids = candidate.evidenceIds;
    } else {
      const current = db
        .prepare(
          "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=? AND reviewed_at=? AND (status IN ('gated','deferred','failed') OR (status='considered' AND retrieval_reconsidered=1 AND reconsider_at IS NOT NULL)) AND (reconsider_at IS NULL OR reconsider_at<=?)",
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
    const generation =
      admission.kind === "candidate"
        ? db
            .prepare<[string], { generation: number }>(
              "SELECT decision_generation+CASE WHEN decision_pending=0 THEN 1 ELSE 0 END AS generation FROM knowledge_candidates WHERE id=?",
            )
            .get(admission.id)!.generation
        : 0;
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
    else
      db.prepare(
        "UPDATE knowledge_discovery_coverage SET reconsider_at=CASE WHEN status='considered' AND retrieval_reconsidered=1 THEN NULL ELSE ? END WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=?",
      ).run(input.retryAt, admission.id, admission.inputRevision, KNOWLEDGE_DISCOVERY_POLICY);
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
