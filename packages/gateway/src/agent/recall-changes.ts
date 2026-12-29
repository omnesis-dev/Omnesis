// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { liveOriginals } from "../brain/knowledge/related-originals.js";
import { routingTerms } from "../brain/knowledge/routing-terms.js";
import { routingTransition } from "../brain/knowledge/routing-values.js";
import { sharedClue } from "./recall-lesson.js";
import type { OriginalRead } from "./returning-store.js";
import type Database from "better-sqlite3";

export interface EarlierSearch {
  since: number;
  question: string;
}

// Generic reversals can omit the subject entirely. These protection
// cues are deliberately one-sided. A match leaves the live ranking alone.
const change =
  /(?<!\p{L})(?:correction|replacement|instead|change[ds]?|retract(?:ion|ed)?|withdrawn|obsolete|invalid|no longer|superseded|annulation|modification|changement|remplacement|cambio|corrección|sustitución|rettifica|modifica|änderung|ersatz|korrektur|mudança|correção)(?!\p{L})|訂正|変更|中止|修正/iu;
interface Source {
  id: string;
  version: number;
  count: number;
}

/**
 * Reconstruct the earlier source counters only for a small independent
 * append. The caller compares the result to the previously saved digest.
 * This is a veto on exchanging two search picks, never authorization to open
 * or cite an original. A correction may mention only the other half of a
 * pair, so an unchanged first ranking alone is insufficient.
 */
export function beforeIndependentAppend(
  db: Database.Database,
  reads: readonly OriginalRead[],
  sources: readonly Source[],
  { since, question }: EarlierSearch,
) {
  const changes = db
    .prepare<[string], { id: string; updated: string }>(
      `SELECT id,updated_at updated
       FROM documents INDEXED BY idx_documents_updated_at_id
       WHERE updated_at>=? ORDER BY updated_at DESC,id DESC LIMIT 9`,
    )
    .all(new Date(since).toISOString());
  if (changes.length > 8 || reads.length !== 2) return;
  // source_id precedes the body. Use only it and header lengths to
  // skip our own transcript and reject oversized originals before any
  // post-content field (even ingested_at) is read.
  const size = db.prepare<[string], { source: string; small: number }>(
    `SELECT source_id source,octet_length(title)+octet_length(content)<2048 small
       FROM documents WHERE id=?`,
  );
  const additions = [];
  for (const row of changes) {
    const info = size.get(row.id);
    if (!info) return;
    if (isCognitionAuthoredDocument(info.source)) continue;
    if (!info.small) return;
    additions.push({ ...row, source: info.source });
  }
  if (!additions.length) return;
  // An amendment can explicitly supersede a witness without repeating
  // a single word. Decline even unrelated edges and unresolved targets
  // to keep both directions to one covering seek per new document.
  const linked = db.prepare<[string, string]>(
    `SELECT 1 FROM document_links INDEXED BY idx_document_links_source WHERE source_doc_id=?
     UNION ALL
     SELECT 1 FROM document_links INDEXED BY idx_document_links_target WHERE target_doc_id=?
     LIMIT 1`,
  );
  if (additions.some(({ id }) => linked.get(id, id))) return;
  const bySource = new Map<string, { at: string; count: number }>();
  const header = db.prepare<[string], { inserted: string }>(
    "SELECT ingested_at inserted FROM documents WHERE id=? AND octet_length(metadata)<=16384",
  );
  for (const { id, source, updated } of additions) {
    const inserted = header.get(id)?.inserted;
    if (inserted !== updated || reads.some((r) => r.sourceId === source)) return;
    const entry = bySource.get(source) ?? { at: inserted, count: 0 };
    if (entry.at !== inserted) return;
    entry.count++;
    bySource.set(source, entry);
  }
  // One uninterrupted insert batch per independent source. Updates,
  // removals and earlier changes leave a different version or count.
  const previous: Source[] = [];
  for (const row of sources) {
    const batch = bySource.get(row.id);
    if (!batch) {
      previous.push(row);
      continue;
    }
    bySource.delete(row.id);
    if (row.count === batch.count && row.version === 0) continue;
    if (row.count < batch.count || row.version < 1) return;
    previous.push({ ...row, count: row.count - batch.count, version: row.version - 1 });
  }
  if (bySource.size) return;
  const fresh = liveOriginals(
    db,
    additions.map((r) => r.id),
  );
  if (fresh.size !== additions.length) return;
  const body = db.prepare<[string], { text: string }>(
    `SELECT title||' '||content AS text FROM documents
       WHERE id=? AND octet_length(title)+octet_length(content)<2048
       AND NOT EXISTS (SELECT 1 FROM document_captions WHERE document_id=documents.id)`,
  );
  const topics = new Set(routingTerms(question));
  const pair: string[] = [];
  for (const { documentId } of reads) {
    const value = body.get(documentId);
    if (!value) return;
    const terms = routingTerms(value.text);
    if (!terms.length || terms.length >= 64) return;
    for (const token of terms) topics.add(token);
    pair.push(value.text);
  }
  const overlaps = sharedClue(pair[0]!, pair[1]!);
  if (!overlaps) return;
  for (const { id } of additions) {
    const value = body.get(id);
    if (!value) return;
    const terms = routingTerms(value.text);
    if (
      terms.length < 4 ||
      terms.length >= 64 ||
      routingTransition.test(value.text) ||
      change.test(value.text) ||
      overlaps(value.text) ||
      terms.some((t) => topics.has(t))
    )
      return;
  }
  return previous;
}
