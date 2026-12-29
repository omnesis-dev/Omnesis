// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Self-memory resolution — the durable profile of the user, injected into an
 * agent run's context so it need not re-derive who the user is.
 *
 * The user is a person like any other: their roles, standing preferences, and
 * life-context are `person_annotations` on the self person, grounded and
 * lifecycled the same way. This resolves the injectable block from those
 * annotations, behind the feature gate. Shared by the background Brain
 * (gated on `annotations.enabled`) and authorized interactive agents in every
 * gateway mode, so both surfaces compute it identically.
 */

import { fetchSelfPersonId } from "../domain/InteractionScoreService.js";
import { authorizedDocumentInclusionSql } from "../access/document-inclusion.js";
import { systemClock } from "./storage/types.js";
import {
  listLivePersonAnnotationsForPerson,
  DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS,
} from "./storage/person-annotations.js";
import { brainSourceInclusionSql } from "./source-exclusion.js";
import { answerRouteGuard } from "./knowledge/answer-routes.js";
import { unresolvedAnswerRoute } from "./knowledge/cue-index.js";
import { withKnowledgeLookups } from "./knowledge/read-lookups.js";
import { getKnowledgeDependencies, readStoredKnowledgeClaims } from "./knowledge/storage-read.js";
import { originalVisibilityClause } from "./knowledge/storage-source-fence.js";
import { KNOWLEDGE_DOCUMENT_TYPE, KNOWLEDGE_SOURCE_ID } from "./knowledge/source-meta.js";
import { OPEN_LOOP_DOCUMENT_TYPE, OPEN_LOOP_SOURCE_ID } from "./open-loop-source/source-meta.js";
import { selectProfile, type ProfileContext } from "./profile-selection.js";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { FilterSql } from "../access/filter-sql.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

// The largest configurable active profile has 100 facts. Rank that whole
// window on a focused read, including on installs without a Brain cue index.
// A legacy or merged profile can exceed it, so retain a hard read bound.
const FOCUSED_PROFILE_LIMIT = 100;
const SECONDARY_LINK_INPUT_LIMIT = 128;

/** A correction on another document can leave every existing dependency
 * current. Only check routed facts, in the same snapshot and scope as their
 * evidence. A lead can withhold a whole line, never supply a replacement. */
function challengedFacts(db: Db, candidates: readonly { id: string }[], inclusion: FilterSql) {
  const withheld = new Set<string>();
  if (
    !candidates.length ||
    !db
      .prepare(
        "SELECT 1 FROM pragma_table_info('knowledge_routing_hints') WHERE name='disposition'",
      )
      .get()
  )
    return withheld;
  const routed = db
    .prepare<[string], { id: string; revision: number; overflow: number }>(
      `SELECT n.id,n.revision,
       EXISTS(SELECT 1 FROM knowledge_claims WHERE node_id=n.id LIMIT 1 OFFSET 16) overflow
     FROM json_each(?) a CROSS JOIN knowledge_nodes n ON n.id=a.value
     WHERE EXISTS(SELECT 1 FROM knowledge_routing_hints
       WHERE node_id=n.id AND ${unresolvedAnswerRoute})`,
    )
    .all(JSON.stringify(candidates.map((row) => row.id)));
  if (!routed.length) return withheld;
  const visible = db.prepare<unknown[]>(
    `SELECT 1 FROM documents d WHERE d.id=? AND ${inclusion.sql}`,
  );
  return withKnowledgeLookups(db, () => {
    const allowed = answerRouteGuard(db, undefined, (id) => !!visible.get(id, ...inclusion.params));
    for (const { id, revision, overflow } of routed) {
      // The profile renders an annotation as a single statement. Bound the
      // walk to 16 claims, including nested claims on converted owners.
      if (overflow) {
        withheld.add(id);
        continue;
      }
      const deps = getKnowledgeDependencies(db, id);
      for (const claim of readStoredKnowledgeClaims(db, id, deps)) {
        const witnesses = deps.filter(
          (dep) =>
            dep.claimId === claim.id &&
            dep.relation === "supports" &&
            (claim.supportLogic !== "any" || claim.witnessRefs.includes(dep.ref)),
        );
        if (!allowed(claim, revision, witnesses)) {
          withheld.add(id);
          break;
        }
      }
    }
    return withheld;
  });
}

// Probe only secondary links of already eligible annotations. A match
// changes rank, never the primary grounding pointer or the read set.
function secondaryEvidenceMatches(
  db: Db,
  candidates: readonly { id: string }[],
  documentIds?: readonly string[],
) {
  if (!candidates.length || !documentIds?.length) return undefined;
  const linked = db
    .prepare<[string, string], { id: string }>(
      `
    SELECT candidate.value AS id FROM json_each(?) candidate
    WHERE EXISTS (SELECT 1 FROM person_annotation_evidence e
      WHERE e.annotation_id=candidate.value AND e.position>0 AND e.broken_at IS NULL
        AND e.evidence_doc_id IN (SELECT value FROM json_each(?)))
  `,
    )
    .all(
      JSON.stringify(candidates.map((row) => row.id)),
      JSON.stringify(documentIds.slice(0, SECONDARY_LINK_INPUT_LIMIT)),
    );
  return new Set(linked.map((row) => row.id));
}

export interface ResolvedSelfMemory {
  /** The self person's id when identified + the feature is on, else null. */
  selfPersonId: string | null;
  /**
   * The rendered self-memory block (the self person's capped live annotations),
   * or "" when the feature is off, self is unidentified, or there are none.
   */
  selfMemory: string;
  /**
   * The ids of the person annotations the block renders — the consumption-
   * provenance seed (an injected self-memory fact counts as a prior every
   * run consumed). Empty whenever `selfMemory` is empty.
   */
  annotationIds: readonly string[];
  /** Complete grounding read-set for a filtered external prompt. */
  evidenceDocumentIds?: readonly string[];
}

/**
 * Resolve the injectable self-memory. Returns empty (no id, no block) when
 * `enabled` is false — so a caller behind a feature gate passes the gate here
 * and never touches the store when off. `selfPersonId` is surfaced so the
 * background agent can `annotate_person` durable user-facts onto it.
 */
export function resolveSelfMemory(
  db: Db,
  enabled: boolean,
  authorization?: CorpusAuthorization,
  context: ProfileContext = {},
): ResolvedSelfMemory {
  return db.transaction(() => {
    const selfPersonId = enabled ? fetchSelfPersonId(db) : null;
    const focused = context.documentIds?.length || context.query?.slice(0, 4096).trim();
    const predicates: FilterSql[] = [
      // Mirror knowledgeEvidenceAvailability for every live link, before
      // LIMIT. Legacy facts can predate the write-time projection check,
      // and a removal takes effect before its sweep deletes the documents.
      {
        sql: `d.source_id NOT IN (?,?)
          AND COALESCE(json_extract(d.metadata,'$.documentType'),'') NOT IN (?,?)
          ${selfPersonId ? originalVisibilityClause(db) : ""}
          AND NOT EXISTS(SELECT 1 FROM removed_sources r WHERE r.id=d.source_id)
          AND NOT EXISTS(SELECT 1 FROM knowledge_source_revisions r WHERE r.document_id=d.id AND r.deleted=1)`,
        params: [
          KNOWLEDGE_SOURCE_ID,
          OPEN_LOOP_SOURCE_ID,
          KNOWLEDGE_DOCUMENT_TYPE,
          OPEN_LOOP_DOCUMENT_TYPE,
        ],
      },
      brainSourceInclusionSql(context.excludedSources ?? [], "d.source_id"),
    ];
    if (authorization && selfPersonId)
      predicates.push(authorizedDocumentInclusionSql(db, authorization, { fewRecords: true }));
    const evidenceInclusion = {
      sql: predicates.map((p) => `(${p.sql})`).join(" AND "),
      params: predicates.flatMap((p) => p.params),
    };
    const current = selfPersonId
      ? listLivePersonAnnotationsForPerson(db, selfPersonId, {
          limit: focused ? FOCUSED_PROFILE_LIMIT : DEFAULT_SELF_MEMORY_MAX_ANNOTATIONS,
          profileAt: context.now ?? systemClock(),
          evidenceInclusion,
        })
      : [];
    const challenged = challengedFacts(db, current, evidenceInclusion);
    const candidates = current.filter((row) => !challenged.has(row.id));
    const secondaryMatches = secondaryEvidenceMatches(db, candidates, context.documentIds);
    const { annotations, selfMemory } = selectProfile(candidates, context, secondaryMatches);
    const evidenceDocumentIds = authorization?.scopePolicies.length
      ? db
          .prepare<[string, string], { evidence_doc_id: string }>(
            `
    SELECT evidence_doc_id FROM person_annotations WHERE id IN (SELECT value FROM json_each(?))
    UNION SELECT evidence_doc_id FROM person_annotation_evidence
    WHERE annotation_id IN (SELECT value FROM json_each(?)) AND broken_at IS NULL
  `,
          )
          .all(
            JSON.stringify(annotations.map((a) => a.id)),
            JSON.stringify(annotations.map((a) => a.id)),
          )
          .map((row) => row.evidence_doc_id)
      : undefined;
    return {
      selfPersonId,
      selfMemory,
      annotationIds: annotations.map((a) => a.id),
      ...(evidenceDocumentIds ? { evidenceDocumentIds } : {}),
    };
  })();
}
