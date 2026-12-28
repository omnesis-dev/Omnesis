// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { liveOriginals } from "../brain/knowledge/related-originals.js";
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
  return (reads) =>
    db.transaction(() => {
      const sources = db
        .prepare<[], { id: string; version: number; count: number }>(
          `
      SELECT source_id id, dirty_version version, doc_count count
      FROM source_stats ORDER BY source_id LIMIT 257`,
        )
        .all();
      if (!sources.length || sources.length > 256) return;
      const visible = sources.filter((row) => !isCognitionAuthoredDocument(row.id));
      if (!visible.length) return;
      if (reads.length) {
        if (reads.length > 3) return;
        // Bound automatic materialization before opening the original.
        // liveOriginals checks both source and stream removals below.
        const available = db.prepare<[string]>(`SELECT 1 FROM documents d
        LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
        WHERE d.id=? AND (r.document_id IS NULL OR (r.deleted=0 AND r.content_hash=d.content_hash))
          AND octet_length(d.content)<=6000
          AND octet_length(d.title)+octet_length(d.metadata)<=16384`);
        if (
          !reads.every(
            (r) => visible.some((s) => s.id === r.sourceId) && available.get(r.documentId),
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
    })();
}
