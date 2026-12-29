// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { liveOriginals } from "../brain/knowledge/related-originals.js";
import { revisionRowsSql } from "../brain/knowledge/reconciliation.js";
import type Database from "better-sqlite3";

export interface OriginalRead {
  documentId: string;
  sourceId: string;
  revision: string;
}

export type OriginalFence = (reads: readonly OriginalRead[]) => string | undefined;

/** An unchanged old document does not imply that a later correction hasn't
 * arrived elsewhere. Compare the existing per-source ingest counters too.
 * Ignore the agent's own writes (including the chat that supplied the hint).
 * This is a conservative shortcut invalidator, never evidence of absence. */
export function originalFence(db: Database.Database): OriginalFence {
  let list: Database.Statement<[], { id: string; version: number; count: number }> | undefined;
  let available: Database.Statement<[string]> | undefined;
  const sample = (reads: readonly OriginalRead[]) => {
    list ??= db.prepare(`SELECT source_id id, dirty_version version, doc_count count
       FROM source_stats ORDER BY source_id LIMIT 257`);
    const sources = list.all();
    if (!sources.length || sources.length > 256) return;
    const visible = sources.filter((row) => !isCognitionAuthoredDocument(row.id));
    if (!visible.length) return;
    if (reads.length) {
      if (reads.length > 3) return;
      // Bound automatic materialization before opening the original.
      // liveOriginals checks both source and stream removals below.
      available ??= db.prepare<[string]>(`SELECT 1 FROM documents d
        LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
        WHERE d.id=? AND (r.document_id IS NULL OR (r.deleted=0 AND r.content_hash=d.content_hash))
          AND NOT EXISTS(SELECT 1 FROM document_captions WHERE document_id=d.id)
          AND octet_length(d.content)<=6000
          AND octet_length(d.title)+octet_length(d.metadata)<=16384`);
      if (
        !reads.every(
          (r) => visible.some((s) => s.id === r.sourceId) && available!.get(r.documentId),
        )
      )
        return;
      const live = liveOriginals(
        db,
        reads.map((r) => r.documentId),
      );
      for (const row of reads) {
        const found = live.get(row.documentId);
        if (!row.revision || found?.source !== row.sourceId || found.revision !== row.revision)
          return;
      }
    }
    return JSON.stringify(visible);
  };
  const run = db.transaction(sample);
  return (reads) => (db.inTransaction ? sample(reads) : run(reads));
}

/** data_version reflects other connections. A direct host can also write
 * through our own connection. Sample both before and after the read. */
export function ownerDataVersion(db: Database.Database) {
  const statement = db.prepare<[], { revision: number }>(
    "SELECT data_version+total_changes() AS revision FROM pragma_data_version",
  );
  return () => statement.get()?.revision ?? -1;
}

/** During transport the agent can commit accounting and chat history.
 * Sample the source journal and the affected collections in one statement.
 * The journal can drain to empty and refill, so read its sequence. The
 * exact materialized sources also retain their independent live fences. */
export function ownerDispatchStamp(db: Database.Database) {
  let statement: Database.Statement<[]> | undefined;
  return () => {
    statement ??= db.prepare(`
      SELECT (SELECT seq FROM sqlite_sequence WHERE name='knowledge_changes') changes,
             (SELECT group_concat(collection||':'||revision,',') FROM (
                ${revisionRowsSql("owner")}
             )) collections,
             (SELECT id FROM people WHERE is_self=TRUE AND merged_into IS NULL LIMIT 1) owner,
             (SELECT max(id) FROM document_links) edges,
             (SELECT dirty_version FROM refresh_meta WHERE job='link_graph') links
      WHERE EXISTS(SELECT 1 FROM knowledge_reconciliation_revisions WHERE collection='owner_routes')`);
    return JSON.stringify(statement.get());
  };
}
