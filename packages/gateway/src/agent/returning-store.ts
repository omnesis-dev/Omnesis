// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { liveOriginals } from "../brain/knowledge/related-originals.js";
import { revisionRowsSql } from "../brain/knowledge/reconciliation.js";
import { orientationCoverage } from "../brain/knowledge/orientation-version.js";
import type Database from "better-sqlite3";

export interface OriginalRead {
  documentId: string;
  sourceId: string;
  revision: string;
}

export const HIGHLIGHT_BODY_UNITS = 180;

export interface OriginalFence {
  (reads: readonly OriginalRead[], mode?: "highlight"): string | undefined;
  links?: (reads: readonly OriginalRead[]) => string | undefined;
}

/** Link resolution can change either endpoint independently of the
 * document counters. Sample both directions and reject dense graphs
 * before comparing. Only an agent's own citations are irrelevant. */
function originalLinks(db: Database.Database) {
  type Edge = {
    id: number;
    fromId: string;
    toId: string | null;
    kind: string;
    owner: string | null;
  };
  let list: Database.Statement<[string, string], { id: number }> | undefined;
  let read: Database.Statement<[number], Edge> | undefined;
  const sample = (reads: readonly OriginalRead[]) => {
    if (!reads.length || reads.length > 3) return;
    list ??=
      db.prepare(`SELECT id FROM document_links INDEXED BY idx_document_links_source WHERE source_doc_id=?
      UNION ALL
      SELECT id FROM document_links INDEXED BY idx_document_links_target WHERE target_doc_id=?
      LIMIT 17`);
    const ids = new Set<number>();
    for (const { documentId } of reads) {
      const found = list.all(documentId, documentId);
      if (found.length > 16) return;
      for (const { id } of found) ids.add(id);
    }
    // The target id follows two potentially large address fields. Check
    // lengths before loading it, even on a very sparse graph.
    read ??=
      db.prepare(`SELECT l.id,l.source_doc_id fromId,l.target_doc_id toId,l.link_type kind,d.source_id owner
      FROM document_links l LEFT JOIN documents d ON d.id=l.source_doc_id
      WHERE l.id=? AND octet_length(l.raw_target)+octet_length(l.normalized_target)<=8192`);
    const edges: Edge[] = [];
    for (const id of ids) {
      const row = read.get(id);
      if (!row) return;
      if (row.kind === "cited" && isCognitionAuthoredDocument(row.owner)) continue;
      if (row.kind === "succeeds" && reads.some((r) => r.documentId === row.toId)) return;
      edges.push(row);
    }
    return JSON.stringify(edges.sort((a, b) => a.id - b.id));
  };
  const run = db.transaction(sample);
  return (rows: readonly OriginalRead[]) => (db.inTransaction ? sample(rows) : run(rows));
}

/** An unchanged old document does not imply that a later correction hasn't
 * arrived elsewhere. Compare the existing per-source ingest counters too.
 * Ignore the agent's own writes (including the chat that supplied the hint).
 * This is a conservative shortcut invalidator, never evidence of absence. */
export function originalFence(db: Database.Database): OriginalFence {
  let list: Database.Statement<[], { id: string; version: number; count: number }> | undefined;
  let available: Database.Statement<[string, number]> | undefined;
  const sample = (reads: readonly OriginalRead[], mode?: "highlight") => {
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
      // Reject bodies that cannot fit without fetching them. UTF-8 uses
      // at most three bytes per UTF-16 unit. Count code points only in
      // the small uncertain band. The renderer still checks exact units.
      available ??= db.prepare<[string, number]>(`SELECT 1 FROM documents d
        LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
        WHERE d.id=? AND (r.document_id IS NULL OR (r.deleted=0 AND r.content_hash=d.content_hash))
          AND NOT EXISTS(SELECT 1 FROM document_captions WHERE document_id=d.id)
          AND octet_length(d.content)<=6000
          AND octet_length(d.title)+octet_length(d.metadata)<=16384
          AND CASE WHEN ?=0 OR octet_length(d.content)<=${HIGHLIGHT_BODY_UNITS} THEN 1
                   WHEN octet_length(d.content)>${HIGHLIGHT_BODY_UNITS * 3} THEN 0
                   ELSE length(d.content)<=${HIGHLIGHT_BODY_UNITS} END`);
      if (
        !reads.every(
          (r) =>
            visible.some((s) => s.id === r.sourceId) &&
            available!.get(r.documentId, Number(mode === "highlight")),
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
  const fence: OriginalFence = (reads, mode) =>
    db.inTransaction ? sample(reads, mode) : run(reads, mode);
  fence.links = originalLinks(db);
  return fence;
}

/** data_version reflects other connections. A direct host can also write
 * through our own connection. Sample both before and after the read. */
export function ownerDataVersion(db: Database.Database) {
  const statement = db.prepare<[], { revision: number }>(
    "SELECT data_version+total_changes() AS revision FROM pragma_data_version",
  );
  return () => statement.get()?.revision ?? -1;
}

/** Sample the same inputs through admission, binding and transport.
 * Comparing on one host connection also catches a changed schema, even
 * when that change did not itself advance the material revision. */
export function ownerOrientationVersion(db: Database.Database, stamp = ownerDispatchStamp(db)) {
  const broad = ownerDataVersion(db);
  let previous: string | number | undefined;
  let version = 0;
  return () => {
    const current = stamp() ?? broad();
    if (typeof current === "number" && (!Number.isSafeInteger(current) || current < 0)) return -1;
    if (current !== previous) {
      previous = current;
      version++;
    }
    return version;
  };
}

/** During transport the agent can commit accounting and chat history.
 * Sample the source journal and the affected collections in one statement.
 * The journal can drain to empty and refill, so read its sequence. The
 * exact materialized sources also retain their independent live fences. */
export function ownerDispatchStamp(db: Database.Database) {
  const covered = orientationCoverage(db);
  const broad = ownerDataVersion(db);
  let statement: Database.Statement<[], { cookie: number; revision: number | null }> | undefined;
  return () => {
    statement ??= db.prepare(`
      SELECT (SELECT schema_version FROM pragma_schema_version) cookie,
             (SELECT revision FROM knowledge_reconciliation_revisions WHERE collection='owner_orientation') revision,
             (SELECT seq FROM sqlite_sequence WHERE name='knowledge_changes') changes,
             (SELECT group_concat(collection||':'||revision,',') FROM (
                ${revisionRowsSql("owner")}
             )) collections,
             (SELECT id FROM people WHERE is_self=TRUE AND merged_into IS NULL LIMIT 1) owner,
             (SELECT max(id) FROM document_links) edges,
             (SELECT dirty_version FROM refresh_meta WHERE job='link_graph') links
      WHERE EXISTS(SELECT 1 FROM knowledge_reconciliation_revisions WHERE collection='owner_routes')`);
    const stamp = statement.get();
    if (!stamp) return;
    if (
      stamp.revision !== null &&
      Number.isSafeInteger(stamp.revision) &&
      stamp.revision >= 0 &&
      covered(stamp.cookie)
    )
      return JSON.stringify(stamp);
    // With a partial migration, every commit invalidates the selection.
    const version = broad();
    if (Number.isSafeInteger(version) && version >= 0) return JSON.stringify([stamp, version]);
    return;
  };
}
