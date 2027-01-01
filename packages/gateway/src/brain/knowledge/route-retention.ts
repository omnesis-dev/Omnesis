// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { joinedKnowledgeSourceRevisionSql, knowledgeSourceGeneration } from "./source-revision.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { pendingRouteReview } from "./route-pages.js";
import type Database from "better-sqlite3";

export type DiscoveryRouteKey = [
  sourceId: string,
  sourceRevision: string,
  nodeId: string,
  claimId: string,
];

export const ROUTE_READ_LIMIT = 128;
const WRITE_LIMIT = 16;

/** A hash mismatch alone can reverse. Once the source has a positive generation,
 * even a return to the old body gets a strictly later suffix (source-triggers).
 * Leave noncanonical or ambiguous revision strings alone. */
function superseded(revision: string, current: number | null): boolean {
  if (current === null || !Number.isSafeInteger(current) || current <= 0) return false;
  const prior = knowledgeSourceGeneration(revision);
  return prior !== null && prior < current;
}

const READ_HINTS = `SELECT h.source_id,h.source_revision,h.node_id,h.claim_id,
    CASE WHEN h.disposition IS NULL AND h.basis IS NULL AND h.result_revision IS NULL
      THEN (SELECT generation FROM knowledge_source_revisions WHERE document_id=h.source_id AND deleted=0)
    END generation
  FROM knowledge_routing_hints h WHERE`;

/** Page the primary key before filtering reviewed rows. Combining IN and
 * a tuple range on that same leading column only seeks by source, rereading
 * a long history on every page. Resume the cursor source by its suffix and
 * seek later edited IDs separately, in SQLite's own key order. */
export function selectSupersededRoutes(
  db: Database.Database,
  after: DiscoveryRouteKey | null,
  edited?: readonly string[],
) {
  let scan = `${READ_HINTS} (h.source_id,h.source_revision,h.node_id,h.claim_id)>(?,?,?,?)`;
  let start: string[] = after ?? ["", "", "", ""];
  if (edited && edited.length <= ROUTE_READ_LIMIT) {
    scan = `${READ_HINTS} h.source_id IN (SELECT value FROM json_each(?)${after ? " WHERE value>?" : ""})`;
    start = [JSON.stringify(edited)];
    if (after) {
      start.push(after[0]);
      if (edited.includes(after[0])) {
        scan = `${READ_HINTS} h.source_id=? AND (h.source_revision,h.node_id,h.claim_id)>(?,?,?)
          UNION ALL ${scan}`;
        start.unshift(...after);
      }
    }
  }
  const rows = db
    .prepare<
      unknown[],
      {
        source_id: string;
        source_revision: string;
        node_id: string;
        claim_id: string;
        generation: number | null;
      }
    >(`${scan} ORDER BY source_id,source_revision,node_id,claim_id LIMIT ?`)
    .iterate(...start, ROUTE_READ_LIMIT);
  const keys: DiscoveryRouteKey[] = [];
  let cursor: DiscoveryRouteKey | null = null;
  let visited = 0;
  for (const row of rows) {
    visited++;
    cursor = [row.source_id, row.source_revision, row.node_id, row.claim_id];
    if (!superseded(row.source_revision, row.generation)) continue;
    keys.push(cursor);
    if (keys.length === WRITE_LIMIT) return { keys, after: cursor };
  }
  return { keys, after: visited === ROUTE_READ_LIMIT ? cursor : null };
}

/** A reader nominates keys only. Check the live generation, visibility and
 * absence of any review again in this transaction. No coverage, claim,
 * frontier, proof or review outcome is inferred from an obsolete proposal. */
export function discardSupersededRoutes(
  db: Database.Database,
  keys: readonly DiscoveryRouteKey[],
  excludedSources: readonly string[],
): number | null {
  if (keys.length > WRITE_LIMIT) throw new Error("Too many routing hints to discard");
  return db.transaction(() => {
    // Keep this page due if the operator disabled the Brain while it was queued.
    if (!labFeatureEnabled(db, "brain")) return null;
    const inclusion = brainSourceInclusionSql(excludedSources, "d.source_id");
    const live = db.prepare<unknown[], { revision: string }>(
      `SELECT ${joinedKnowledgeSourceRevisionSql()} AS revision FROM knowledge_source_revisions r
       CROSS JOIN documents d ON d.id=r.document_id AND d.content_hash=r.content_hash
       WHERE r.document_id=? AND r.deleted=0 AND r.generation>0 AND ${inclusion.sql}
         AND NOT EXISTS(SELECT 1 FROM knowledge_cascade_jobs
           WHERE kind='purge' AND target_kind='source' AND target_id=r.document_id)`,
    );
    const remove = db.prepare<DiscoveryRouteKey>(
      `DELETE FROM knowledge_routing_hints
       WHERE source_id=? AND source_revision=? AND node_id=? AND claim_id=?
         AND disposition IS NULL AND basis IS NULL AND result_revision IS NULL
         AND NOT EXISTS(SELECT 1 FROM knowledge_node_tombstones WHERE id=knowledge_routing_hints.node_id)
         AND NOT EXISTS(SELECT 1 FROM knowledge_cascade_jobs
           WHERE kind='purge' AND target_kind='node' AND target_id=knowledge_routing_hints.node_id)`,
    );
    // Never cascade over siblings or touch a standalone discovery edge.
    const emptyTarget = db.prepare(`DELETE FROM knowledge_discovery_targets AS t
      WHERE source_id=? AND source_revision=? AND node_id=?
        AND NOT EXISTS(SELECT 1 FROM knowledge_routing_hints h
          WHERE h.source_id=t.source_id AND h.source_revision=t.source_revision AND h.node_id=t.node_id)`);
    // A frequently edited source may occupy a whole slice. Read its live
    // document (including the hash beyond the body) only once.
    const generations = new Map<string, number | null>();
    let discarded = 0;
    for (const key of keys) {
      const [source, revision, node] = key;
      if (!generations.has(source)) {
        const row = live.get(source, ...inclusion.params);
        generations.set(
          source,
          row && isKnowledgeEvidenceReadable(db, source)
            ? knowledgeSourceGeneration(row.revision)
            : null,
        );
      }
      if (!superseded(revision, generations.get(source) ?? null) || pendingRouteReview(db, node))
        continue;
      if (remove.run(...key).changes) {
        discarded++;
        emptyTarget.run(source, revision, node);
      }
    }
    return discarded;
  })();
}
