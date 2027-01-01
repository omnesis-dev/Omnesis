// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { encodePageCursor } from "../../http/pagination-cursor.js";
import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { knowledgeLookup } from "./read-lookups.js";
import { routedStatementReplacedSql, routeReasons } from "./route-outcomes.js";
import { knowledgeHash } from "./storage-validation.js";
import type { prepareInspectionEvidence } from "./verification-visibility.js";
import type { IndexInspectionRequest } from "./index-inspection.js";
import type { ReconciliationMatch } from "./world-routing.js";
import type Database from "better-sqlite3";

export interface IndexLead {
  claimId: string | null;
  sourceId: string;
  sourceTitle: string;
  reason: ReconciliationMatch["reason"];
  disposition: "revise" | "preserve" | "retire" | "conflict" | "defer" | null;
  basis: string | null;
  nodeRevision: number;
  resultRevision: number | null;
  routedAt: number;
  reviewedAt: number | null;
}

const bases = new Set<string>([
  ...routeReasons,
  "claim_removed",
  "marked_disputed",
  "source_cited",
  "unattributed_change",
  "unexplained_review",
]);

interface Anchor {
  id: string;
  slot: number;
  version: string;
}

/** Page by distinct source, skipping all old versions in one seek. A
 * position can be on an excluded or erased lead. Its identity never
 * leaves the gateway. A moved slot or a new page revision invalidates it. */
export function inspectIndexLeads(
  db: Database.Database,
  evidence: ReturnType<typeof prepareInspectionEvidence>,
  nodeId: string,
  revision: number,
  request: IndexInspectionRequest,
) {
  const detail = !!request.id;
  const cursor = detail ? request.cursor : null;
  const mark = (row: Anchor, offset = 0, boundary?: string | null) =>
    knowledgeHash([
      nodeId,
      revision,
      row.id,
      row.version,
      row.slot,
      ...(offset ? [offset, boundary] : []),
    ]);
  const anchor = cursor
    ? knowledgeLookup<[number, string], Anchor>(
        db,
        `SELECT rowid slot,source_id id,source_revision version
          FROM knowledge_discovery_targets WHERE rowid=? AND node_id=?`,
      ).get(cursor.slot, nodeId)
    : undefined;
  if (cursor && (!anchor || (!cursor.offset && mark(anchor) !== cursor.mark))) return null;
  const next = knowledgeLookup<[string, string], Anchor>(
    db,
    `SELECT rowid slot,source_id id,source_revision version FROM knowledge_discovery_targets
      WHERE node_id=? AND source_id>? ORDER BY source_id LIMIT 1`,
  );
  type Row = Omit<IndexLead, "sourceId" | "sourceTitle"> & {
    meaning: number | null;
    verification: string | null;
  };
  const hints = knowledgeLookup<[string, string, string, number, number, number], Row>(
    db,
    `SELECT h.claim_id claimId,h.reason,h.disposition,h.basis,h.node_revision nodeRevision,
        h.result_revision resultRevision,t.created_at routedAt,r.created_at reviewedAt,
        c.meaning_revision meaning,c.verification
      FROM knowledge_routing_hints h
      CROSS JOIN knowledge_discovery_targets t
        ON t.source_id=h.source_id AND t.source_revision=h.source_revision AND t.node_id=h.node_id
      LEFT JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
      LEFT JOIN knowledge_revisions r ON r.node_id=h.node_id AND r.revision=h.result_revision
      WHERE h.source_id=? AND h.source_revision=? AND h.node_id=?
        AND coalesce(h.result_revision,h.node_revision)<=?
        AND h.reason IN ('linked_evidence','open_question','subject_update','possible_reply')
      ORDER BY h.claim_id LIMIT ? OFFSET ?`,
  );
  const title = knowledgeLookup<[string], { title: string }>(
    db,
    "SELECT coalesce(substr(title,1,180),'') title FROM documents WHERE id=?",
  );
  // A rename can change meaning_revision without changing the routed
  // statement. Use the same bounded comparison as the answer path.
  const comparison = knowledgeLookup<[string, string, string, string], { changed: number | null }>(
    db,
    `SELECT ${routedStatementReplacedSql("current")} changed FROM knowledge_routing_hints h
     CROSS JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
     WHERE h.node_id=? AND h.source_id=? AND h.source_revision=? AND h.claim_id=?`,
  );

  const leads: IndexLead[] = [];
  const sourceLimit = detail ? 64 : 16;
  let remaining = detail ? 16 : 3;
  let continuation: string | undefined;
  let offset = cursor?.offset ?? 0;
  let current = offset && anchor ? anchor : next.get(nodeId, anchor?.id ?? "");
  for (let i = 0; current && i < sourceLimit; i++) {
    const position = current;
    const sourceId = position.id;
    current = next.get(nodeId, sourceId);
    const skip = offset;
    offset = 0;
    const target = evidence(sourceId);
    if (target?.source_id && !isCognitionAuthoredDocument(target.source_id, target.document_type)) {
      if (skip && target.revision !== position.version) return null;
      // A later routing pass can add another claim without changing either
      // revision. Re-read the last raw pair to catch a shifted boundary
      // without putting the claim identifier in the cursor.
      const overlap = skip ? 1 : 0;
      const matches = hints.all(
        sourceId,
        target.revision,
        nodeId,
        revision,
        remaining + 1 + overlap,
        skip - overlap,
      );
      if (skip) {
        const boundary = matches.shift();
        if (!boundary || mark(position, skip, boundary.claimId) !== cursor?.mark) return null;
      }
      const batch = matches.slice(0, remaining);
      const sourceTitle = batch.length ? title.get(sourceId)!.title : "";
      for (const { meaning, verification, ...row } of batch) {
        if (verification === "stale") continue;
        const removed =
          meaning === null && row.disposition === "retire" && row.basis === "claim_removed";
        if (meaning === null && !removed) continue;
        const same =
          meaning !== null &&
          (meaning <= (row.resultRevision ?? row.nodeRevision) ||
            (row.claimId &&
              comparison.get(nodeId, sourceId, target.revision, row.claimId)?.changed === 0));
        // An earlier decision can be inspected without pairing it with a
        // different statement that reused the identifier. No old prose.
        if (!same && !row.disposition) continue;
        const basis = row.basis && bases.has(row.basis) ? row.basis : null;
        leads.push({ ...row, claimId: same ? row.claimId : null, basis, sourceId, sourceTitle });
      }
      remaining -= batch.length;
      if (matches.length > batch.length) {
        const live = knowledgeLookup<[string, string, string], Anchor>(
          db,
          `SELECT rowid slot,source_id id,source_revision version
          FROM knowledge_discovery_targets WHERE node_id=? AND source_id=? AND source_revision=?`,
        ).get(nodeId, sourceId, target.revision)!;
        const nextOffset = skip + batch.length;
        continuation = encodePageCursor(request.scope, {
          slot: live.slot,
          mark: mark(live, nextOffset, batch.at(-1)!.claimId),
          offset: nextOffset,
        });
        break;
      }
    } else if (skip) return null;
    if (!remaining || i + 1 === sourceLimit) {
      if (current)
        continuation = encodePageCursor(request.scope, {
          slot: position.slot,
          mark: mark(position),
        });
      break;
    }
  }
  leads.sort((a, b) => b.routedAt - a.routedAt);
  return {
    leads,
    leadsTruncated: !!continuation,
    ...(detail && continuation ? { nextLeadCursor: continuation } : {}),
  };
}
