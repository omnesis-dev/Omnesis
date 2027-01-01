// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { answerRouteGuard } from "../brain/knowledge/answer-routes.js";
import { unresolvedAnswerRoute } from "../brain/knowledge/cue-index.js";
import {
  restoringRouteOutcomes,
  routedStatementReplacedSql,
} from "../brain/knowledge/route-outcomes.js";
import { clearRouteReview } from "../brain/knowledge/route-pages.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import {
  getKnowledgeDependencies,
  readStoredKnowledgeClaims,
} from "../brain/knowledge/storage-read.js";
import { isKnowledgeEvidenceReadable } from "../brain/knowledge/storage-source-fence.js";
import type Database from "better-sqlite3";

/**
 * Run only during an offline copy, before enabling triggers. Discard routing decisions.
 * Reconstruct a pending check only for a current source with a copied
 * discovery edge to a specific challenged claim. Otherwise a later edit
 * to a sibling can grant old evidence fresh authority over the challenge.
 * Read one page at a time and leave the original revision history untouched.
 */
export function invalidateDiscardedRoutes(input: Database.Database, output: Database.Database) {
  const columns = input
    .prepare<[], { name: string }>("PRAGMA table_info(knowledge_routing_hints)")
    .all();
  // The original frontier may be absent from a clone. Project all of its
  // unfinished checks here before discarding the old writer cursor.
  clearRouteReview(output);
  if (!columns.length) return; // Pre-cue backup.
  const legacy = !columns.some(({ name }) => name === "disposition");
  // The original single-pair table predates dispositions and the answer guard.
  const routes = legacy
    ? "(SELECT *,NULL disposition,NULL basis,NULL result_revision FROM knowledge_routing_hints)"
    : "knowledge_routing_hints";
  const pages = input.prepare<[], { node_id: string }>(
    `SELECT DISTINCT node_id FROM ${routes} WHERE ${unresolvedAnswerRoute}`,
  );
  const leads = input.prepare<
    [string, number],
    { source_id: string; source_revision: string; claim_id: string; revision: number }
  >(
    `SELECT source_id,source_revision,claim_id,coalesce(result_revision,node_revision) revision
      FROM ${routes} WHERE ${unresolvedAnswerRoute}
      AND node_id=? AND coalesce(result_revision,node_revision)<=?`,
  );
  const replaced = output.prepare<[string, string, string, number], { changed: number | null }>(
    `SELECT ${routedStatementReplacedSql("bound")} AS changed`,
  );
  // An absent claim needs an identity in the copied history. This offline
  // check reads IDs even on a page too large for the live answer comparison.
  const historicalClaim = output.prepare<[string, number, string]>(
    `SELECT 1 FROM main.knowledge_revisions r CROSS JOIN json_each(r.claims_json) c
      WHERE r.node_id=? AND r.revision=? AND c.type='object' AND json_extract(c.value,'$.id')=? LIMIT 1`,
  );
  const node = output.prepare<[string], { revision: number; updated_at: number }>(
    "SELECT revision,updated_at FROM main.knowledge_nodes WHERE id=?",
  );
  const pending = output.prepare(`INSERT INTO main.knowledge_routing_hints
    (source_id,source_revision,node_id,node_revision,claim_id,reason)
    SELECT source_id, source_revision, node_id, ?, ?, 'subject_update'
    FROM main.knowledge_discovery_targets WHERE source_id=? AND source_revision=? AND node_id=?`);
  const invalidate = output.prepare(
    "UPDATE main.knowledge_claims SET verification='stale',verifier=NULL,witness_refs_json='[]' WHERE node_id=? AND id=?",
  );
  const review = output.prepare(
    "UPDATE main.knowledge_nodes SET validity='stale',metadata_json=json_set(metadata_json,'$.nextReviewAt',0) WHERE id=?",
  );
  // The normal frontier can include a considered discovery target when its
  // selection is at least as recent as the page. Renew only existing edges.
  const renew = output.prepare(
    "UPDATE main.knowledge_discovery_targets SET created_at=max(created_at,?) WHERE source_id=? AND source_revision=? AND node_id=?",
  );
  // A source interrupted before interpretation has no such coverage. Replay
  // its arrival once through normal intake, subject to the local opt-ins,
  // exclusions and admission limits. Never synthesize a positive decision.
  const replay = output.prepare(`
    INSERT INTO main.knowledge_changes(kind,entity_id,revision,at)
    SELECT 'source_changed',source_id,source_revision,created_at FROM main.knowledge_discovery_targets t
    WHERE source_id=? AND source_revision=? AND node_id=?
      AND NOT EXISTS (SELECT 1 FROM main.knowledge_discovery_coverage
        WHERE subject_id=t.source_id AND input_revision=t.source_revision AND phase='interpretation' AND status='considered')
      AND NOT EXISTS (SELECT 1 FROM main.knowledge_changes
        WHERE entity_id=t.source_id AND revision=t.source_revision AND kind='source_changed')`);
  for (const { node_id: id } of pages.iterate()) {
    const page = node.get(id);
    if (!page) continue;
    const deps = getKnowledgeDependencies(output, id);
    const project = restoringRouteOutcomes(input, id);
    const blocked = new Set<string>();
    const claims = new Map(
      readStoredKnowledgeClaims(output, id, deps).map((claim) => {
        const supports = deps.filter(
          (d) =>
            d.claimId === claim.id &&
            d.relation === "supports" &&
            (claim.supportLogic !== "any" || claim.witnessRefs.includes(d.ref)),
        );
        // Keep the aggregate guard's conservative result on overflow. Its
        // verdict does not say which individual leads to retain or replay.
        if (!legacy && !answerRouteGuard(input, project)(claim, page.revision, supports))
          blocked.add(claim.id);
        return [claim.id, { claim, supports }];
      }),
    );
    for (const lead of leads.iterate(id, page.revision)) {
      const { source_id: source, source_revision: version, claim_id: key } = lead;
      if (readKnowledgeSourceRevision(output, source) !== version) continue;
      const outcome = project?.({ sourceId: source, sourceRevision: version, claimId: key });
      if (outcome?.disposition === "retire" || outcome?.disposition === "conflict") continue;
      const revision = outcome?.result ?? outcome?.nodeRevision ?? lead.revision;
      const current = claims.get(key);
      // A rewrite can leave the same ID on a different statement or remove
      // it entirely. Bind to the copied statement (the result of a deferral)
      // so a later reversion reopens its check without challenging a sibling.
      if (!current && !historicalClaim.get(id, revision, key)) continue;
      if (!pending.run(revision, key, source, version, id).changes)
        throw Error("A challenged claim is missing its discovery target");
      // Unavailable sources and witnessed or replaced statements may return.
      // Keep only the negative check, with no imported verdict or new work.
      if (!current) continue;
      const witnessed = current.supports.some(
        (d) => d.targetKind === "source" && d.targetId === source && d.inputVersion === version,
      );
      if (witnessed || !isKnowledgeEvidenceReadable(output, source)) continue;
      if (
        current.claim.meaningRevision > revision &&
        replaced.get(current.claim.text, key, id, revision)?.changed
      )
        continue;
      blocked.add(key);
      replay.run(source, version, id);
      renew.run(page.updated_at, source, version, id);
    }
    for (const key of blocked) invalidate.run(id, key);
    if (blocked.size) review.run(id);
  }
}
