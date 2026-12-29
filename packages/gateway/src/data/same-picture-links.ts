// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `same-picture` links between documents that keep the same picture. Which
 * they are is worked out beside the pictures (`same-picture/`); this is the
 * corpus side. A pair has one row, read from either end.
 */

import { markLinkStatsDirty } from "./DirtyMarks.js";
import type { SamePictureLinks } from "../same-picture/same-picture-index.js";
import type { Db } from "./types.js";

/** The algorithm that finds the pairs, recorded on each link. */
const PROVENANCE_ORIGIN = "picture-fingerprint-v1";

/** Give each document exactly these links, whichever end wrote its earlier ones. */
export function setSamePictureLinks(db: Db, entries: readonly SamePictureLinks[]): void {
  const removeOwn = db.prepare(
    "DELETE FROM document_links WHERE source_doc_id = ? AND link_type = 'same-picture'",
  );
  const removeInbound = db.prepare(
    "DELETE FROM document_links WHERE target_doc_id = ? AND link_type = 'same-picture'",
  );
  // Either document may have been deleted since the pair was found.
  const insert = db.prepare(
    `INSERT INTO document_links
       (source_doc_id, link_type, raw_target, normalized_target, target_doc_id,
        resolved_at, created_at, provenance_kind, provenance_origin, declared_at)
     SELECT a.id, 'same-picture', b.id, b.id, b.id, $now, $now, 'cross-source-derived', $origin, $now
       FROM documents a JOIN documents b ON b.id = $other
      WHERE a.id = $documentId`,
  );
  const now = new Date().toISOString();
  db.transaction(() => {
    let changed = 0;
    for (const { documentId, others } of entries) {
      changed += removeOwn.run(documentId).changes + removeInbound.run(documentId).changes;
      for (const other of others) {
        changed += insert.run({ documentId, other, now, origin: PROVENANCE_ORIGIN }).changes;
      }
    }
    if (changed > 0) markLinkStatsDirty(db);
  })();
}

/** For each of `documentIds`, the others that keep the same picture. */
export function readSamePictureLinks(
  db: Db,
  documentIds: readonly string[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const linked = db.prepare<[string, string], { id: string }>(
    `SELECT target_doc_id AS id FROM document_links
      WHERE source_doc_id = ? AND link_type = 'same-picture' AND target_doc_id IS NOT NULL
     UNION
     SELECT source_doc_id AS id FROM document_links
      WHERE target_doc_id = ? AND link_type = 'same-picture'`,
  );
  for (const documentId of documentIds) {
    const others = linked.all(documentId, documentId).map((row) => row.id);
    if (others.length > 0) out.set(documentId, others);
  }
  return out;
}
