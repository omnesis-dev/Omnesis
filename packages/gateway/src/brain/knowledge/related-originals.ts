// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import type { DocRef } from "@omnesis/core";
import type Database from "better-sqlite3";

const edges = [
  "replies-to",
  "succeeds",
  "part-of-thread",
  "calendar-event",
  "contains",
  "accompanies",
] as const;
export const MAX_ORIGINAL_SEEDS = 3;
export const MAX_RELATED = 4;
export interface LinkedOriginal {
  from: string;
  edge: (typeof edges)[number];
  ref: DocRef;
}
export type RelatedOriginals = (ids: string[]) => Promise<LinkedOriginal[]>;

/** A constant number of indexed seeks per id. Catch removals even while
 * their document rows await cleanup, and include the source identity so
 * a moved document cannot inherit another record's read authority. */
function originalLookup(db: Database.Database) {
  const source = db.prepare<
    [string],
    {
      source: string;
      kind: string | null;
      title: string | null;
      created: string | null;
      hash: string;
      generation: number;
    }
  >(
    `SELECT d.source_id source,json_extract(d.metadata,'$.documentType') kind,substr(d.title,1,192) title,
       d.source_created_at created,d.content_hash hash,COALESCE(r.generation,0) generation
      FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
     WHERE d.id=? AND COALESCE(r.deleted,0)=0
       AND NOT EXISTS(SELECT 1 FROM removed_sources WHERE id=d.source_id)`,
  );
  return (id: string) => {
    if (id.startsWith("wiki:")) return;
    const row = source.get(id);
    return row && !isCognitionAuthoredDocument(row.source, row.kind) ? row : undefined;
  };
}

export function originalSnapshot(db: Database.Database, ids: readonly string[]): string | null {
  const read = originalLookup(db);
  return db.transaction(() => {
    const rows = ids.map(read);
    return rows.every(Boolean) ? JSON.stringify(rows) : null;
  })();
}

export function liveOriginalIds(db: Database.Database, ids: string[]) {
  const read = originalLookup(db);
  return new Set(ids.filter((id) => read(id)));
}

/** Owner-only reader worker. Follow one resolved structural link, never
 * person, prose, citation or similarity links. Bound work *before* reading
 * metadata. Each (endpoint, link_type) index ends in the link rowid so even
 * a very popular thread needs only two small reverse seeks per edge kind.
 * Within those windows prefer the most recent source date. These pointers
 * still require an authorized document fetch to deliver or cite anything. */
export function relatedOriginals(db: Database.Database, ids: string[]): LinkedOriginal[] {
  const source = originalLookup(db);
  const inbound = db.prepare<[string, string, number], { id: string }>(
    "SELECT source_doc_id id FROM document_links WHERE target_doc_id=? AND link_type=? ORDER BY document_links.id DESC LIMIT ?",
  );
  const outbound = db.prepare<[string, string, number], { id: string | null }>(
    "SELECT target_doc_id id FROM document_links WHERE source_doc_id=? AND link_type=? ORDER BY document_links.id DESC LIMIT ?",
  );
  const links: LinkedOriginal[] = [];
  for (const from of new Set(ids.slice(0, MAX_ORIGINAL_SEEDS))) {
    if (!source(from)) continue;
    const visited = new Set([from]);
    let remaining = MAX_RELATED;
    for (const edge of edges) {
      const ranked: LinkedOriginal[] = [];
      for (const { id } of [
        ...inbound.all(from, edge, MAX_RELATED),
        ...outbound.all(from, edge, MAX_RELATED),
      ]) {
        if (!id || visited.has(id)) continue;
        visited.add(id);
        const doc = source(id);
        if (!doc) continue;
        const ts = Date.parse(doc.created ?? "");
        ranked.push({
          from,
          edge,
          ref: {
            documentId: id,
            sourceId: doc.source,
            sourceType: doc.source.split(":", 1)[0]!,
            title: doc.title ?? undefined,
            documentType: doc.kind ?? undefined,
            ...(Number.isFinite(ts) ? { ts } : {}),
          },
        });
      }
      const next = ranked
        .sort(
          (a, b) =>
            (b.ref.ts ?? 0) - (a.ref.ts ?? 0) || a.ref.documentId.localeCompare(b.ref.documentId),
        )
        .slice(0, remaining);
      links.push(...next);
      remaining -= next.length;
      if (!remaining) break;
    }
  }
  return links;
}
