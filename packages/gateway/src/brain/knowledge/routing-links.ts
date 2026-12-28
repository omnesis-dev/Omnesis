// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { messageReplies } from "./message-replies.js";
import type Database from "better-sqlite3";

const structural = ["replies-to", "contains", "part-of-thread"] as const;
const LINK_WINDOW = 12;
const indexed = new WeakSet<Database.Database>();

interface LinkHeader {
  id: string;
  source: string;
  kind: string | null;
  quiet: number;
  at: string | null;
}

// Stop at the endpoint/type index before opening document rows. Deleted,
// unresolved or oversized endpoints consume a slot in the window. Neither
// the size of the thread nor any unrelated edge type increases read work.
function linkWindow(db: Database.Database, outbound: boolean) {
  const [endpoint, peer] = outbound ? ["source", "target"] : ["target", "source"];
  return db.prepare<[string, string, number], LinkHeader>(`
    SELECT d.id,d.source_id AS source,d.source_created_at AS at,
      json_extract(d.metadata,'$.documentType') AS kind,
      COALESCE(json_extract(d.metadata,'$.lowSignal')=1,0) AS quiet
    FROM (
      SELECT ${peer}_doc_id AS peer FROM document_links INDEXED BY idx_document_links_${endpoint}_type
      WHERE ${endpoint}_doc_id=? AND link_type=? ORDER BY id DESC LIMIT ?
    ) links CROSS JOIN documents d ON d.id=links.peer
    WHERE ${boundedOriginalHeaderSql}`);
}

/** One bounded hop for the routing reader. A declared direct reply wins
 * over a thread edge to the same record. The caller checks liveness in
 * this same snapshot before admitting any selected record. */
export function routingLinks(
  db: Database.Database,
  id: string,
  source: string,
  excluded: readonly string[],
) {
  const parent = messageReplies(db, source, id).find((p) => p.direction === "outbound");
  const linked = parent ? [{ documentId: parent.documentId, reply: true }] : [];
  // Some replay stores have no graph. Never fall back to scanning a table.
  if (!indexed.has(db)) {
    if (
      db
        .prepare(
          `SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND
        name IN ('idx_document_links_target_type','idx_document_links_source_type')`,
        )
        .pluck()
        .get() !== 2
    )
      return linked;
    indexed.add(db);
  }
  const windows = [true, false].map((outbound) => ({ outbound, window: linkWindow(db, outbound) }));
  const candidates = new Map<string, LinkHeader & { reply: boolean; rank: number }>();
  for (const [rank, type] of structural.entries()) {
    for (const { outbound, window } of windows) {
      for (const row of window.all(id, type, LINK_WINDOW)) {
        if (
          row.id === id ||
          row.id === parent?.documentId ||
          candidates.has(row.id) ||
          isBrainExcludedSource(excluded, row.source) ||
          isCognitionAuthoredDocument(row.source, row.kind)
        )
          continue;
        candidates.set(row.id, { ...row, reply: type === "replies-to" && outbound, rank });
      }
    }
  }
  const ranked = [...candidates.values()].sort(
    (a, b) =>
      Number(b.reply) - Number(a.reply) ||
      a.quiet - b.quiet ||
      a.rank - b.rank ||
      (b.at ?? "").localeCompare(a.at ?? "") ||
      a.id.localeCompare(b.id),
  );
  for (const row of ranked.slice(0, LINK_WINDOW))
    linked.push({ documentId: row.id, reply: row.reply });
  return linked;
}
