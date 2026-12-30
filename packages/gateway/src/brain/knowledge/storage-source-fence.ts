// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { OPEN_LOOP_SOURCE_ID, OPEN_LOOP_DOCUMENT_TYPE } from "../open-loop-source/source-meta.js";
import { knowledgeLookup } from "./read-lookups.js";
import { KNOWLEDGE_SOURCE_ID, KNOWLEDGE_DOCUMENT_TYPE } from "./source-meta.js";
import { joinedKnowledgeSourceRevisionSql, knowledgeSourceContextSql } from "./source-revision.js";
import type Database from "better-sqlite3";

/** For documents aliased to d. Use the entire tombstone key so a removal
 * in one stream cannot hide a sibling with the same external id. */
export const unsuppressedOriginalSql = `NOT EXISTS (SELECT 1 FROM removed_documents
  WHERE provider_id=d.provider_id AND source_id=d.source_id
    AND external_id=d.external_id AND stream_id=d.stream_id)`;

/** Legacy readers and partial stores may predate the per-item ledger.
 * Full schemas always check it, including during writer-side validation. */
export function originalVisibilityClause(db: Database.Database) {
  return knowledgeLookup(db, "PRAGMA table_info(removed_documents)").get()
    ? " AND " + unsuppressedOriginalSql
    : "";
}

/** Hide records as soon as either type of removal is registered. Include
 * this on d before ordering or limiting a set of candidates, and when a
 * worker returns to read a queued record. */
export function pendingRemovalClause(db: Database.Database) {
  const removed = knowledgeLookup(
    db,
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='removed_sources'",
  ).get();
  return (
    originalVisibilityClause(db) +
    (removed ? " AND NOT EXISTS(SELECT 1 FROM removed_sources rs WHERE rs.id=d.source_id)" : "")
  );
}

/** Sum fixed columns from the original's SQLite header. Alias documents to d. */
export function originalSizeSql(db: Database.Database) {
  // Older, minimal stores can lack metadata, titles and source dates. Use
  // only known columns. SQLite reads byte counts from the record header.
  const columns = new Set(
    db
      .prepare<[], { name: string }>("PRAGMA table_info(documents)")
      .all()
      .map((r) => r.name),
  );
  if (!columns.has("content")) return null;
  return ["content", "content_hash", "title", "metadata", "source_created_at", "source_updated_at"]
    .filter((name) => columns.has(name))
    .map((name) => `coalesce(octet_length(d.${name}),0)`)
    .join("+");
}

/**
 * How a cited document stands as knowledge evidence. Generated corpus mirrors
 * are never evidence; deleted documents and pending source removals are
 * unavailable evidence.
 */
export type KnowledgeEvidenceAvailability = "readable" | "generated" | "unavailable";

interface SourceIdentity {
  source_id: string | null;
  document_type: string | null;
}

function isGenerated(document: SourceIdentity) {
  return (
    [KNOWLEDGE_SOURCE_ID, OPEN_LOOP_SOURCE_ID].includes(document.source_id ?? "") ||
    [KNOWLEDGE_DOCUMENT_TYPE, OPEN_LOOP_DOCUMENT_TYPE].includes(document.document_type ?? "")
  );
}

/** A maintenance save must still fence every offered document atomically,
 * including those it did not cite. Discover optional schema once per pass
 * and reuse a single primary-key lookup for each source. */
export function prepareKnowledgeEvidenceRevision(db: Database.Database) {
  const read = prepareKnowledgeEvidenceTarget(db);
  return (documentId: string) => read(documentId)?.revision ?? null;
}

/** Resolve visibility, content identity for passages and current revision in
 * the same seek. A revision alone is not a content hash after a correction. */
function evidenceTargets(db: Database.Database, batch: boolean) {
  const columns = new Set(
    knowledgeLookup<[], { name: string }>(db, "PRAGMA table_info(documents)")
      .all()
      .map((c) => c.name),
  );
  const source = columns.has("source_id");
  const metadata = source && columns.has("metadata");
  return knowledgeLookup<
    [string],
    SourceIdentity & { id: string; revision: string; content_hash: string; scope?: string }
  >(
    db,
    `SELECT d.id,d.content_hash, ${joinedKnowledgeSourceRevisionSql()} revision,
      ${source ? "d.source_id" : "NULL"} source_id,
      ${metadata ? "json_extract(d.metadata,'$.documentType')" : "NULL"} document_type
      ${batch ? ", " + knowledgeSourceContextSql(db, "d", columns) + " AS scope" : ""}
      FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
      WHERE d.id ${batch ? "IN (SELECT value FROM json_each(?))" : "=?"} AND coalesce(r.deleted,0)=0${source ? pendingRemovalClause(db) : ""}`,
  );
}

/** Reuse one indexed read for all distinct sources in a bounded page,
 * including their current framing, never the document bodies. */
export function annotationSourceVersions(db: Database.Database, ids: readonly string[]) {
  const versions = new Map<string, string>();
  if (ids.length)
    for (const row of evidenceTargets(db, true).all(JSON.stringify(ids))) {
      if (!isGenerated(row))
        versions.set(
          row.id,
          JSON.stringify([row.id, row.source_id, row.document_type, row.revision, row.scope]),
        );
    }
  return versions;
}

export function prepareKnowledgeEvidenceTarget(db: Database.Database) {
  const read = evidenceTargets(db, false);
  return (documentId: string) => {
    const row = read.get(documentId);
    return row && !isGenerated(row) ? row : undefined;
  };
}

export function knowledgeEvidenceAvailability(
  db: Database.Database,
  documentId: string,
): KnowledgeEvidenceAvailability {
  const row = knowledgeLookup<[string], { deleted: number }>(
    db,
    "SELECT deleted FROM knowledge_source_revisions WHERE document_id=?",
  ).get(documentId);
  if (row?.deleted) return "unavailable";
  const columns = knowledgeLookup<[], { name: string }>(db, "PRAGMA table_info(documents)").all();
  if (!columns.some((column) => column.name === "source_id")) return "readable";
  const typeColumn = columns.some((column) => column.name === "metadata")
    ? "json_extract(metadata,'$.documentType')"
    : "NULL";
  const document = knowledgeLookup<[string], { source_id: string; document_type: string | null }>(
    db,
    `SELECT source_id,${typeColumn} AS document_type FROM documents d WHERE id=?${originalVisibilityClause(db)}`,
  ).get(documentId);
  if (!document) return "unavailable";
  if (isGenerated(document)) return "generated";
  if (
    !knowledgeLookup(
      db,
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='removed_sources'",
    ).get()
  )
    return "readable";
  return knowledgeLookup(db, "SELECT 1 FROM removed_sources WHERE id=?").get(document.source_id)
    ? "unavailable"
    : "readable";
}

/** Source evidence excludes generated corpus mirrors and pending source removals. */
export function isKnowledgeEvidenceReadable(db: Database.Database, documentId: string): boolean {
  return knowledgeEvidenceAvailability(db, documentId) === "readable";
}
