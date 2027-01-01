// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { listTemporalAnnotationsAwaitingRefile } from "../../enrichment/temporal-annotations/storage.js";
import { KNOWLEDGE_DISCOVERY_POLICY, ORGANIZATION_RETRY_SQL } from "./discovery-policy.js";
import { KnowledgeGraph } from "./engine-graph.js";
import { knowledgeHash } from "./storage-validation.js";
import type Database from "better-sqlite3";

/** Publication changes what an offer can review without changing the
 * document revision. Keep the new fingerprint even after the review. */
export function publishedRetrievalFingerprint(db: Database.Database, id: string, revision: string) {
  const published = db
    .prepare(
      `SELECT 1 FROM knowledge_discovery_coverage
      WHERE subject_id=? AND input_revision=? AND phase='organization'
        AND policy_version=? AND retrieval_reconsidered=1`,
    )
    .get(id, revision, KNOWLEDGE_DISCOVERY_POLICY);
  return published ? knowledgeHash(["published-retrieval", id, revision]) : undefined;
}

/** An existing change can become responsible for a review after admission. */
export function dueOrganizationReview(
  db: Database.Database,
  id: string,
  revision: string,
  now: number,
  retryMs: number,
) {
  return !!db
    .prepare(
      `SELECT 1 FROM knowledge_discovery_coverage c
    WHERE c.subject_id=? AND c.input_revision=? AND c.policy_version=?
      AND ${ORGANIZATION_RETRY_SQL} AND COALESCE(c.reconsider_at,c.reviewed_at+?)<=?`,
    )
    .get(id, revision, KNOWLEDGE_DISCOVERY_POLICY, retryMs, now);
}

/** A cheap relevance judgement cannot discharge an existing reconciliation obligation. */
export function sourceHasDiscoveryObligation(db: Database.Database, id: string): boolean {
  if (new KnowledgeGraph(db, () => 1).page(`source:${id}`, "", 1).length) return true;
  if (
    db
      .prepare(
        "SELECT 1 FROM knowledge_dependencies WHERE target_kind='source' AND target_id=? LIMIT 1",
      )
      .get(id)
  )
    return true;
  // The reverse index bounds work to this source; a saturated page fails open.
  const candidates = db
    .prepare<[string], { status: string }>(
      `SELECT c.status FROM knowledge_candidate_sources s JOIN knowledge_candidates c ON c.id=s.candidate_id
     WHERE s.document_id=? LIMIT 129`,
    )
    .all(id);
  if (
    candidates.length > 128 ||
    candidates.some((candidate) => ["proposed", "deferred"].includes(candidate.status))
  )
    return true;
  return (
    !!db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='temporal_annotations'")
      .get() && listTemporalAnnotationsAwaitingRefile(db, id, 1).length > 0
  );
}
