// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import type { ReconciliationMatch } from "./world-routing.js";
import type Database from "better-sqlite3";

interface Party {
  id: string;
  role: string;
  self: number;
  live: number;
  source: string;
  kind: string | null;
  created: string;
}

/** Break an existing advisory tie inside the router's read snapshot. All
 * originals have already passed its source and visibility fences. Sender
 * headers are unverified: no identity or authority leaves this function. */
export function corroboratedReply(
  db: Database.Database,
  arrival: string,
  eventAt: number,
  tied: ReconciliationMatch[],
): ReconciliationMatch | undefined {
  if (
    tied.length < 2 ||
    tied.length > 4 ||
    !Number.isFinite(eventAt) ||
    new Set(tied.map((m) => m.nodeId)).size !== tied.length ||
    tied.some((m) => m.reason !== "possible_reply") ||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='document_people'").get()
  )
    return;
  // LIMIT before filtering roles or merges. An extra (even unresolved)
  // addressee is grounds to abstain. Ingestion resets people_resolved_at
  // when either content or metadata changes, before re-resolution.
  const parties = db.prepare<[string], Party>(`
    SELECT p.id, p.is_self self, dp.role, d.source_id source, d.source_created_at created,
      json_extract(d.metadata,'$.documentType') kind,
      dp.source_id=d.source_id AND p.merged_into IS NULL live
    FROM documents d CROSS JOIN document_people dp ON dp.document_id=d.id
    LEFT JOIN people p ON p.id=dp.person_id
    WHERE d.id=? AND d.people_resolved_at IS NOT NULL
      AND CASE WHEN length(CAST(d.metadata AS BLOB))<=65536 THEN json_array_length(d.metadata,'$.people')=2 END
    LIMIT 3`);
  function other(id: string, role: "sender" | "recipient") {
    const rows = parties.all(id);
    if (
      rows.length !== 2 ||
      rows.some((row) => !row.live || !row.id || !["sender", "recipient"].includes(row.role))
    )
      return;
    const peer = rows.find((row) => row.self === 0 && row.role === role);
    if (
      !peer ||
      !rows.some((row) => row.self === 1 && row.role !== role) ||
      !(Date.parse(peer.created) <= eventAt) ||
      isCognitionAuthoredDocument(peer.source, peer.kind)
    )
      return;
    return peer.id;
  }
  const sender = other(arrival, "sender");
  if (!sender) return;
  // One current source per claim. Never use another version of a record
  // just because it now has a matching correspondent.
  const original = db.prepare<[string, string], { id: string; current: number }>(`
    SELECT k.target_id id,k.relation='supports' AND k.target_kind='source'
      AND k.input_version_json=json_quote(${knowledgeSourceRevisionSql()}) current
    FROM knowledge_dependencies k LEFT JOIN documents d ON d.id=k.target_id
    WHERE k.node_id=? AND k.claim_id=? LIMIT 2`);
  let matched: ReconciliationMatch | undefined;
  const recipients = new Set<string>();
  for (const hint of tied) {
    const rows = original.all(hint.nodeId, hint.claimId);
    if (rows.length !== 1 || !rows[0]?.current) return;
    const recipient = other(rows[0].id, "recipient");
    if (!recipient || recipients.has(recipient)) return;
    recipients.add(recipient);
    if (recipient === sender) matched = hint;
  }
  return matched;
}
