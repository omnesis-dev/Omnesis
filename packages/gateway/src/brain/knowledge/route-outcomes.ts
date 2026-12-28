// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { KnowledgeStorageError, type SaveKnowledgeNodeInput } from "./types.js";
import type Database from "better-sqlite3";

export const routeReasons = [
  "different_scope",
  "earlier_state",
  "already_reflected",
  "insufficient_evidence",
] as const;
export type RouteReason = (typeof routeReasons)[number];
export interface RouteExplanation {
  sourceId: string;
  claimId: string;
  reason: RouteReason;
}
export interface RouteRead extends RouteExplanation {
  sourceRevision: string;
}

interface Pair {
  sourceId: string;
  sourceRevision: string;
  claimId: string;
  disposition: "defer" | "preserve" | "revise" | null;
  status: "pending" | "unchanged" | "changed" | "skipped" | "deferred";
  present: number;
  disputed: number;
  cited: number;
}

const witnessed = `EXISTS(SELECT 1 FROM knowledge_dependencies d
        WHERE d.node_id=h.node_id AND d.claim_id=h.claim_id AND d.target_kind='source'
          AND d.target_id=h.source_id AND d.relation='supports'
          AND json_extract(d.input_version_json,'$')=h.source_revision
          AND (c.support_logic='all' OR EXISTS (
            SELECT 1 FROM json_each(c.witness_refs_json) w WHERE w.value=d.ref)))`;

/** A reference or context edit advances meaning_revision too. Compare
 * the statement itself on an explicit review, just as on the answer path.
 * Missing or oversized history leaves the challenge open. */
export function routedStatementReplacedSql(mode: "current" | "bound") {
  const incoming = mode === "current";
  return `(SELECT CASE WHEN octet_length(old.claims_json)<=262144 THEN
      (SELECT json_extract(value,'$.text')<>${incoming ? "c.text" : "?"} FROM json_each(old.claims_json)
       WHERE json_extract(value,'$.id')=${incoming ? "h.claim_id" : "?"} LIMIT 1) END
    FROM knowledge_revisions old WHERE old.node_id=${incoming ? "h.node_id" : "?"}
      AND old.revision=${incoming ? "coalesce(h.result_revision,h.node_revision)" : "?"})`;
}

const stillRelevant = `CASE
  WHEN coalesce(h.result_revision,h.node_revision)>=c.meaning_revision THEN 1
  ELSE ${routedStatementReplacedSql("current")} IS NOT 1 END`;

/** An explicit review can reopen the same statement after a change in
 * witnesses, including a dropped citation. The writer sees the post-edit
 * row. For previously settled or older assertions it accepts only an
 * explanation bound to an actual offer and a fresh read. A sibling edit
 * must not reopen or move another claim's historical challenge. */
export function reviewableRouteSql(at: "discovery" | "offer" | "commit"): string {
  const page = at === "discovery" ? "n.revision" : "?";
  const claim = at === "commit" ? "o.input_claim_revision" : "c.meaning_revision";
  const batch = at === "commit" ? "f.batch_id" : "?";
  const active =
    at === "commit"
      ? `((h.disposition='defer' AND h.result_revision>=o.input_claim_revision)
     OR EXISTS(SELECT 1 FROM json_each(?) note
        WHERE json_extract(note.value,'$.sourceId')=h.source_id
          AND json_extract(note.value,'$.claimId')=h.claim_id))`
      : `NOT ${witnessed} AND ${stillRelevant}`;
  return `coalesce(h.result_revision,h.node_revision)<=${page}
    AND ((h.disposition IS NULL AND h.node_revision>=${claim})
      OR ((h.disposition IS NULL OR h.disposition='defer' OR h.basis='source_cited')
         AND EXISTS(
        SELECT 1 FROM knowledge_work w WHERE w.batch_id=${batch} AND w.reason='review'
          AND w.status='batched' AND w.subject_kind='node' AND w.subject_id=h.node_id)
        AND ${active}))`;
}

/** Run under the existing writer transaction, after claim outcomes and
 * dependencies have been updated. Record the actual edit independently
 * of the model's explanation. A route is never a proof or a dependency. */
export function recordRouteOutcomes(
  db: Database.Database,
  input: SaveKnowledgeNodeInput,
  revision: number,
) {
  const maintenance = input.maintenance;
  if (!maintenance) return;
  const key = (s: string, c: string) => JSON.stringify([s, c]);
  const notes = new Map<string, RouteRead>();
  for (const note of maintenance.routeReads ?? []) {
    const id = key(note.sourceId, note.claimId);
    if (notes.size >= 16 || notes.has(id) || !routeReasons.includes(note.reason))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Use one explanation for each offered reconciliation pair",
      );
    notes.set(id, note);
  }
  // Drive lookups by this fingerprint's source keys. Each target has at
  // most four matched claims for a given source generation. Never visit
  // all earlier generations of a popular page. An alternative that was
  // never the selected witness does not settle a challenge on its own.
  // Use the pre-edit claim revision: a sibling edit can advance the
  // page between intake and this frontier without changing this claim.
  const rows = db
    .prepare<[string, string, string, number, string], Pair>(
      `
    SELECT h.source_id sourceId,h.source_revision sourceRevision,h.claim_id claimId,h.disposition,o.status,
      c.id IS NOT NULL present,c.epistemic_status='disputed' disputed,
      ${witnessed} cited
    FROM knowledge_frontier f
    CROSS JOIN json_each(f.input_versions_json) v
    CROSS JOIN knowledge_routing_hints h ON h.source_id=substr(v.key,8)
      AND h.source_revision=v.value AND h.node_id=f.node_id
    CROSS JOIN knowledge_claim_outcomes o ON o.batch_id=f.batch_id AND o.node_id=f.node_id
      AND o.input_fingerprint=f.input_fingerprint AND o.claim_id=h.claim_id
    LEFT JOIN knowledge_claims c ON c.node_id=f.node_id AND c.id=h.claim_id
    WHERE f.batch_id=? AND f.node_id=? AND f.input_fingerprint=? AND substr(v.key,1,7)='source:'
      AND ${reviewableRouteSql("commit")}`,
    )
    .all(
      maintenance.batchId,
      input.id,
      maintenance.inputFingerprint,
      input.expectedRevision,
      JSON.stringify(maintenance.routeReads ?? []),
    );
  const update = db.prepare(`UPDATE knowledge_routing_hints
    SET node_revision=?,disposition=?,basis=?,result_revision=?
    WHERE source_id=? AND source_revision=? AND node_id=? AND claim_id=?`);
  for (const row of rows) {
    const args = [row.sourceId, row.sourceRevision, input.id, row.claimId];
    const pair = key(row.sourceId, row.claimId);
    const note = notes.get(pair);
    if (note && note.sourceRevision !== row.sourceRevision)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Read the current routed source before explaining a review",
      );
    if (row.status === "pending") {
      // A partial edit moves the page revision. Carry the unanswered
      // pairs forward so the next frontier can still name their sources.
      if (row.disposition === null) update.run(revision, null, null, null, ...args);
      continue;
    }
    if (row.status === "skipped" || row.status === "deferred") continue;
    if (note && (row.status !== "unchanged" || row.disputed || row.cited))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Give reasons only for reviewed unchanged claims without new support or a dispute",
      );
    notes.delete(pair);
    // Keep the original reason and revision if a later review has nothing
    // new to say. A missed or truncated offer cannot revoke a deferral.
    if (
      row.disposition === "defer" &&
      row.status === "unchanged" &&
      !note &&
      !row.disputed &&
      !row.cited &&
      row.present
    )
      continue;
    // In the absence of a read or explicit attribution, never infer that
    // a page edit resolved this particular source. Keep the gap visible.
    const [disposition, basis] = !row.present
      ? ["retire", "claim_removed"]
      : row.disputed
        ? ["conflict", "marked_disputed"]
        : row.cited
          ? [row.status === "changed" ? "revise" : "preserve", "source_cited"]
          : note
            ? [note.reason === "insufficient_evidence" ? "defer" : "preserve", note.reason]
            : ["defer", row.status === "changed" ? "unattributed_change" : "unexplained_review"];
    update.run(input.expectedRevision, disposition, basis, revision, ...args);
  }
  if (notes.size)
    throw new KnowledgeStorageError(
      "claim_invalid",
      "Explain a current offered pair and include its claim in reviewedClaimIds",
    );
}
