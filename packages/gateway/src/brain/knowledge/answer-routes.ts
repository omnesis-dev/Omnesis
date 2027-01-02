// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeLookup } from "./read-lookups.js";
import { routedSourcesSql, unresolvedAnswerRoute } from "./cue-index.js";
import { routedStatementReplacedSql, type restoringRouteOutcomes } from "./route-outcomes.js";
import { pendingRouteReview } from "./route-pages.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import type { KnowledgeClaim, KnowledgeDependency } from "./types.js";
import type { ReconciliationMatch } from "./world-routing.js";
import type Database from "better-sqlite3";

export type AnswerChallenge = Exclude<ReconciliationMatch["reason"], "possible_reply">;

interface Lead {
  source_id: string;
  source_revision: string | null;
  revision: number | null;
  reason: AnswerChallenge | null;
}

/** One answer snapshot. Leads can require a source check but never confer authority.
 * Probing the exact live revision makes a reverted challenge visible again
 * without needing a mutable liveness flag or deleting any history. A
 * caller's narrower scope can only remove leads from consideration. */
export function answerRouteGuard(
  db: Database.Database,
  offlineProjection?: ReturnType<typeof restoringRouteOutcomes>,
  sourceInScope?: (id: string) => boolean | "unknown",
) {
  // Most observations have no unresolved leads. Probe the same partial
  // index in the same snapshot before preparing or running the recursive
  // walk. Never cache the result, even between siblings.
  const pending = knowledgeLookup<[string, string]>(
    db,
    `SELECT 1 FROM knowledge_routing_hints
         WHERE node_id=? AND claim_id=? AND ${unresolvedAnswerRoute} LIMIT 1`,
  );
  const prepareLeads = () =>
    knowledgeLookup<{ node: string; claim: string; revision: number; limit: number }, Lead>(
      db,
      `
    ${routedSourcesSql("answer")}
    SELECT s.id AS source_id,h.source_revision,h.reason,coalesce(h.result_revision,h.node_revision) revision
    FROM sources s
    LEFT JOIN documents d ON d.id=s.id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=s.id
    LEFT JOIN (SELECT * FROM knowledge_routing_hints WHERE ${unresolvedAnswerRoute}) h
      ON h.source_id=s.id AND h.source_revision=${joinedKnowledgeSourceRevisionSql()}
      AND h.node_id=@node AND h.claim_id=@claim AND coalesce(r.deleted,0)=0
      AND coalesce(h.result_revision,h.node_revision)<=@revision
    WHERE s.id IS NOT NULL`,
    );
  let leads: ReturnType<typeof prepareLeads> | undefined;
  // Bound aggregate work across nested proofs as well as each lookup.
  let sourcesRemaining = 128;
  let checksRemaining = 64;
  let historyRemaining = 8;
  return (
    claim: Pick<KnowledgeClaim, "id" | "nodeId" | "text" | "meaningRevision">,
    revision: number,
    supports: readonly Pick<KnowledgeDependency, "targetId" | "targetKind" | "inputVersion">[],
    onChallenge?: (reason: AnswerChallenge, sourceId: string) => void,
  ): boolean => {
    if (db.inTransaction && !pending.get(claim.nodeId, claim.id)) return true;
    leads ??= prepareLeads();
    const limit = Math.min(sourcesRemaining, 64);
    const rows = leads.all({ node: claim.nodeId, claim: claim.id, revision, limit: limit + 1 });
    sourcesRemaining = Math.max(0, sourcesRemaining - rows.length);
    if (rows.length > limit) return false;
    let live = 0;
    for (const row of rows) {
      if (row.source_revision === null || row.revision === null || row.reason === null) continue;
      const scope = sourceInScope?.(row.source_id);
      // An inspector unable to read a large header cannot dismiss a live
      // lead as out of scope. Withhold the proof and its explanation.
      if (scope === "unknown") return false;
      if (scope === false) continue;
      if (++live > 16) return false;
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
      if (!isKnowledgeEvidenceReadable(db, row.source_id)) continue;
      // A spent budget or unknown rewrite must withhold a proof without
      // telling the caller a later record actually challenges this statement.
      if (claim.meaningRevision <= row.revision) {
        onChallenge?.(row.reason, row.source_id);
        return false;
      }
      if (--historyRemaining < 0) return false;
      // A maintenance rewrite may still need to attribute this lead to its
      // new statement. Do not grant the independent-rewrite exception yet.
      // An offline copy already has the exact projection, so avoid making
      // this temporary block permanent for an unrelated rewrite.
      if (
        offlineProjection
          ? offlineProjection({
              sourceId: row.source_id,
              sourceRevision: row.source_revision,
              claimId: claim.id,
            })
          : pendingRouteReview(db, claim.nodeId)
      )
        return false;

      // A manual rewrite can replace an assertion under the same id. A
      // contextual change (even a rename) also advances meaningRevision.
      // Compare only the routed statement, at the reviewed result for a
      // deferral. Never return history or the lead to the caller.
      const prior = db
        .prepare<[string, string, string, number], { changed: number | null }>(
          `SELECT ${routedStatementReplacedSql("bound")} AS changed`,
        )
        .get(claim.text, claim.id, claim.nodeId, row.revision);
      if (prior?.changed === 0) onChallenge?.(row.reason, row.source_id);
      if (!prior?.changed) return false;
    }
    return true;
  };
}
