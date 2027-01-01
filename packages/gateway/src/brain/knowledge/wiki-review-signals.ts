// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { unresolvedAnswerRoute } from "./cue-index.js";
import { EDITABLE_METADATA_KEYS } from "./node-view.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { pendingRemovalClause } from "./storage-source-fence.js";
import type Database from "better-sqlite3";
import type { KnowledgeClaim, KnowledgeNode, SaveKnowledgeNodeInput } from "./types.js";

// Two observations before the first expansion. Bound both the counter
// and the multiplier independently of the operator's duration settings.
const MAX_QUIET_REVIEWS = 4;
// Nomination rechecks every original before granting extra time. Leave
// large pages on the existing cadence instead of making each tick costly.
const MAX_QUIET_REFERENCES = 32;

// A page save precedes settlement. The exact unchanged result and its
// completed review seed must both survive before learning from that save.
function completedReviewSql(node: string, revision: string): string {
  return `EXISTS(SELECT 1 FROM knowledge_frontier f INDEXED BY knowledge_frontier_result
    CROSS JOIN knowledge_work w ON w.batch_id=f.batch_id AND w.reason='review'
    WHERE f.node_id=${node} AND f.result_revision=${revision} AND f.status='unchanged'
      AND w.status='completed' AND w.subject_kind='node' AND w.subject_id=f.node_id
      AND w.input_revision=CAST(f.result_revision-1 AS TEXT))`;
}

/** Called only for retained, timeless, direct proofs.
 * A repair, a partial review or an intervening edit must start over. */
export function nextQuietReviewCount(
  db: Database.Database,
  before: KnowledgeNode,
  input: Pick<
    SaveKnowledgeNodeInput,
    "markdown" | "title" | "expectedRevision" | "metadata" | "maintenance"
  >,
  claims: ReadonlyMap<string, KnowledgeClaim>,
): KnowledgeNode["metadata"]["quietReviews"] {
  const prior = before.metadata;
  const reviewed = input.maintenance?.reviewedClaimIds;
  if (
    before.kind !== "wiki" ||
    before.validity !== "current" ||
    before.revision !== input.expectedRevision ||
    before.markdown !== input.markdown ||
    before.title !== input.title ||
    !claims.size ||
    !reviewed ||
    input.maintenance?.curationDeferral ||
    input.maintenance?.placementAssessment?.status === "deferred" ||
    input.maintenance?.routeReads?.length ||
    prior.reviewDecision !== "now" ||
    (prior.reviewReason !== "decision_review" && prior.reviewReason !== "decision_unavailable") ||
    prior.reviewDecidedAt == null ||
    prior.reviewDecidedAt <= (prior.lastReviewedAt ?? before.createdAt) ||
    prior.nextReviewAt !== prior.reviewDecidedAt ||
    (prior.importance ?? 0) < 0.7 ||
    (prior.volatility ?? 0) >= 0.7 ||
    (prior.uncertainty ?? 0) >= 0.7
  )
    return;
  for (const key of EDITABLE_METADATA_KEYS)
    if (input.metadata?.[key] !== undefined && prior[key] !== input.metadata[key]) return;
  const ids = new Set(reviewed);
  let references = 0;
  for (const claim of claims.values()) {
    references += claim.refs.length;
    if (!ids.has(claim.id) || references > MAX_QUIET_REFERENCES) return;
  }
  const streak = prior.quietReviews;
  let count = 1;
  if (
    streak?.revision === before.revision &&
    db.prepare(`SELECT 1 WHERE ${completedReviewSql("?", "?")}`).get(before.id, before.revision)
  )
    count = Math.min(MAX_QUIET_REVIEWS, streak.count + 1);
  return { revision: before.revision + 1, count };
}

/** Only the ordinary importance-based timer can stretch. Recheck the
 * evidence while a source change may still be waiting for its cascade.
 * The routing index includes even a conditional source-cited disposition.
 * Pages can also have unpaired discovery targets. Check at most one
 * bounded page of those targets and decline spacing on overflow. */
export function importantReviewDelaySql(
  db: Database.Database,
  soon: number,
  routine: number,
  last: string,
): string {
  if (routine <= soon) return String(soon);
  const count = "json_extract(n.metadata_json,'$.quietReviews.count')";
  return `CASE WHEN n.kind='wiki' AND n.validity='current'
    AND n.revision=json_extract(n.metadata_json,'$.quietReviews.revision')
    AND ${count} BETWEEN 2 AND ${MAX_QUIET_REVIEWS}
    AND ${last}+${soon}<=@now
    AND ${completedReviewSql("n.id", "n.revision")}
    AND COALESCE(json_extract(n.metadata_json,'$.uncertainty'),0)<0.7
    AND NOT EXISTS(SELECT 1 FROM knowledge_cue_pending WHERE node_id=n.id)
    AND (SELECT count(*)<=${MAX_QUIET_REFERENCES} AND coalesce(max(created_at)<n.updated_at,1)
      FROM (SELECT created_at FROM knowledge_discovery_targets
        WHERE node_id=n.id LIMIT ${MAX_QUIET_REFERENCES + 1}))
    AND NOT EXISTS(SELECT 1 FROM knowledge_routing_hints INDEXED BY knowledge_answer_routes
      WHERE node_id=n.id AND ${unresolvedAnswerRoute})
    AND NOT EXISTS(SELECT 1 FROM knowledge_claims c WHERE c.node_id=n.id AND
      (c.verification!='verified' OR c.epistemic_status!='asserted' OR c.modality!='observation'
       OR c.valid_from IS NOT NULL OR c.valid_until IS NOT NULL))
    AND NOT EXISTS(SELECT 1 FROM knowledge_dependencies dep
      LEFT JOIN documents d ON d.id=dep.target_id${pendingRemovalClause(db)}
      LEFT JOIN knowledge_source_revisions r ON r.document_id=dep.target_id
      WHERE dep.node_id=n.id AND (dep.target_kind!='source' OR d.id IS NULL OR r.deleted=1 OR
        json_extract(dep.input_version_json,'$') IS NOT ${joinedKnowledgeSourceRevisionSql()}))
    THEN MIN(${routine},${soon}*(1<<(${count}-1))) ELSE ${soon} END`;
}

/** Numeric editorial context only; historical prose is never added to the decision request. */
export function wikiEditorialSignals(db: Database.Database, node: KnowledgeNode) {
  if (node.kind !== "wiki" || node.metadata.lastReviewedAt == null) return null;
  const baseline = db
    .prepare<
      [string, number],
      {
        revision: number;
        claims: number;
        characters: number;
        changedClaims: number;
        titleChanged: number;
      }
    >(
      `SELECT revision,json_array_length(claims_json) AS claims,length(plain_text) AS characters,
    COALESCE(json_array_length(diff_json,'$.changedClaimIds'),0) AS changedClaims,
    COALESCE(json_extract(diff_json,'$.titleChanged'),0) AS titleChanged
    FROM knowledge_revisions WHERE node_id=? AND created_at<=?
    ORDER BY revision DESC LIMIT 1`,
    )
    .get(node.id, node.metadata.lastReviewedAt);
  if (!baseline) return null;
  const current = db
    .prepare<[string], { claims: number; characters: number }>(
      `
    SELECT (SELECT COUNT(*) FROM knowledge_claims WHERE node_id=n.id) AS claims,
    length(n.plain_text) AS characters FROM knowledge_nodes n WHERE n.id=?`,
    )
    .get(node.id);
  if (!current) return null;
  return {
    baselineRevision: baseline.revision,
    reviewedClaims: baseline.claims,
    reviewedCharacters: baseline.characters,
    currentClaims: current.claims,
    currentCharacters: current.characters,
    reviewedRevisionChangedClaims: baseline.changedClaims,
    reviewedRevisionChangedTitle: !!baseline.titleChanged,
    substantialGrowth:
      (baseline.claims > 0 && current.claims >= baseline.claims * 2) ||
      (baseline.characters > 0 && current.characters >= baseline.characters * 2),
  };
}

/** Same relative growth predicate for bounded nomination before the gate is called. */
export const WIKI_EDITORIAL_GROWTH_SQL = `(n.kind='wiki' AND json_extract(n.metadata_json,'$.lastReviewedAt') IS NOT NULL AND EXISTS(
  SELECT 1 FROM knowledge_revisions r WHERE r.node_id=n.id
  AND r.revision=(SELECT revision FROM knowledge_revisions WHERE node_id=n.id
    AND created_at<=json_extract(n.metadata_json,'$.lastReviewedAt') ORDER BY revision DESC LIMIT 1)
  AND ((json_array_length(r.claims_json)>0 AND
    (SELECT COUNT(*) FROM knowledge_claims c WHERE c.node_id=n.id)>=2*json_array_length(r.claims_json))
    OR (length(r.plain_text)>0 AND length(n.plain_text)>=2*length(r.plain_text)))))`;
