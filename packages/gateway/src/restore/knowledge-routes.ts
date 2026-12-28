// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { answerRouteGuard } from "../brain/knowledge/answer-routes.js";
import { unresolvedAnswerRoute } from "../brain/knowledge/cue-index.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import {
  getKnowledgeDependencies,
  readStoredKnowledgeClaims,
} from "../brain/knowledge/storage-read.js";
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
    [string, string, number],
    { source_id: string; source_revision: string }
  >(
    `SELECT source_id,source_revision FROM ${routes} WHERE ${unresolvedAnswerRoute}
      AND node_id=? AND claim_id=? AND coalesce(result_revision,node_revision)<=?`,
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
    let changed = false;
    for (const claim of readStoredKnowledgeClaims(output, id, deps)) {
      const supports = deps.filter(
        (d) =>
          d.claimId === claim.id &&
          d.relation === "supports" &&
          (claim.supportLogic !== "any" || claim.witnessRefs.includes(d.ref)),
      );
      const safe = !legacy && answerRouteGuard(input)(claim, page.revision, supports);
      let blocked = !legacy && !safe;
      for (const lead of leads.iterate(id, claim.id, page.revision)) {
        if (readKnowledgeSourceRevision(output, lead.source_id) !== lead.source_revision) continue;
        const witnessed = supports.some(
          (d) =>
            d.targetKind === "source" &&
            d.targetId === lead.source_id &&
            d.inputVersion === lead.source_revision,
        );
        if (safe && !witnessed) continue;
        if (!witnessed) blocked = true;
        // Use the destination revision, never a copied ordinal, basis,
        // verdict or reason. No route can manufacture a missing target.
        if (!pending.run(page.revision, claim.id, lead.source_id, lead.source_revision, id).changes)
          throw Error("A challenged claim is missing its discovery target");
        // Preserve a currently witnessed check without restarting work.
        // Removing that witness later must still revoke direct use.
        if (witnessed) continue;
        replay.run(lead.source_id, lead.source_revision, id);
        renew.run(page.updated_at, lead.source_id, lead.source_revision, id);
      }
      if (blocked) {
        invalidate.run(id, claim.id);
        changed = true;
      }
    }
    if (changed) review.run(id);
  }
}
