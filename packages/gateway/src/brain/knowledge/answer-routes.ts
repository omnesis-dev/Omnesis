// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { unresolvedAnswerRoute } from "./cue-index.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import type { KnowledgeClaim, KnowledgeDependency } from "./types.js";
import type Database from "better-sqlite3";

interface Lead {
  source_id: string;
  source_revision: string;
  revision: number;
}

/** One answer snapshot. Leads can require a source check but never confer authority.
 * Limit before checking liveness so a long run of obsolete generations can't
 * turn a single proof into a scan. On overflow, fall back to source checks. */
export function answerRouteGuard(db: Database.Database) {
  const leads = db.prepare<[string, string, number], Lead>(`
    SELECT source_id,source_revision,coalesce(result_revision,node_revision) revision
    FROM knowledge_routing_hints
    WHERE node_id=? AND claim_id=? AND coalesce(result_revision,node_revision)<=?
      AND ${unresolvedAnswerRoute}
    ORDER BY coalesce(result_revision,node_revision) DESC LIMIT 17`);
  // Bound aggregate work across nested proofs as well as each lookup.
  let checksRemaining = 64;
  let historyRemaining = 8;
  return (claim: KnowledgeClaim, revision: number, supports: KnowledgeDependency[]): boolean => {
    const rows = leads.all(claim.nodeId, claim.id, revision);
    if (rows.length > 16) return false;
    for (const row of rows) {
      if (
        supports.some(
          (dep) =>
            dep.targetKind === "source" &&
            dep.targetId === row.source_id &&
            dep.inputVersion === row.source_revision,
        )
      )
        continue;
      if (--checksRemaining < 0) return false;
      if (
        readKnowledgeSourceRevision(db, row.source_id) !== row.source_revision ||
        !isKnowledgeEvidenceReadable(db, row.source_id)
      )
        continue;
      if (claim.meaningRevision <= row.revision || --historyRemaining < 0) return false;

      // A manual rewrite can replace an assertion under the same id. A
      // contextual change (even a rename) also advances meaningRevision.
      // Compare only the routed statement, at the reviewed result for a
      // deferral. Never return history or the lead to the caller.
      const prior = db
        .prepare<[string, string, string, number], { changed: number }>(
          `
        SELECT CASE WHEN length(CAST(claims_json AS BLOB)) <= 262144 THEN
          (SELECT json_extract(value,'$.text')<>? FROM json_each(claims_json)
            WHERE json_extract(value,'$.id')=? LIMIT 1)
          END changed FROM knowledge_revisions WHERE node_id=? AND revision=?`,
        )
        .get(claim.text, claim.id, claim.nodeId, row.revision);
      if (!prior?.changed) return false;
    }
    return true;
  };
}
