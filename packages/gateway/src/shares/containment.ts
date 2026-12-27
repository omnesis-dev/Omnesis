// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { graphEdgeProvenance } from "@omnesis/core";
import { markLinkStatsDirty } from "../data/DirtyMarks.js";
import {
  OMNESIS_NOTES_PROVIDER_ID,
  OMNESIS_NOTES_SOURCE_ID,
} from "../sources/omnesis-notes/source-meta.js";
import type Database from "better-sqlite3";
import type { WriteGate } from "../write-gate.js";

type Db = Database.Database;
const batchSize = 32;

// The ledger is authoritative for this relationship, even on a gateway
// without a collector. Leave links_extracted_at alone so a later full pass
// can still discover URLs, duplicates and other edges.
const documents = `
 JOIN documents child ON child.provider_id=@provider AND child.source_id=@source
   AND child.external_id=i.day||'/att/'||i.item_key AND child.stream_id=''
 JOIN documents parent ON parent.provider_id=child.provider_id AND parent.source_id=child.source_id
   AND parent.external_id=i.day AND parent.stream_id=child.stream_id`;
const scope = { provider: OMNESIS_NOTES_PROVIDER_ID, source: OMNESIS_NOTES_SOURCE_ID };

// Recheck the live ledger and both identities on the writer. A stale repair
// cannot recreate a deleted note, a suppressed document or its edge.
export function linkShareItems(db: Db, keys: string[]): boolean {
  if (keys.length > batchSize) throw new RangeError("Oversized share link batch");
  const insert = db.prepare(`
    INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,
      target_doc_id,resolved_at,created_at,metadata_json,provenance_kind,provenance_origin,declared_at)
    SELECT child.id,'contains',i.day,i.day,parent.id,@now,@now,'{"role":"attachment"}',@kind,child.source_id,@now
    FROM note_share_items i ${documents} WHERE i.item_key=@key
    ON CONFLICT(source_doc_id,link_type,normalized_target) DO UPDATE SET
      target_doc_id=excluded.target_doc_id,resolved_at=excluded.resolved_at
    WHERE document_links.target_doc_id IS NOT excluded.target_doc_id`);
  const params = { ...scope, now: new Date().toISOString(), kind: graphEdgeProvenance("contains") };
  return db.transaction(() => {
    let count = 0;
    for (const key of keys) count += insert.run({ ...params, key }).changes;
    if (count) markLinkStatsDirty(db);
    return count > 0;
  })();
}

// The two projections can finish in either order. On boot include previously
// projected shares. Page the ledger before filtering to bound even a clean pass.
export async function reconcileShareLinks(
  db: Db,
  writer: Pick<WriteGate, "writeShare">,
  day?: string,
) {
  const page = db.prepare<
    { after: number; day?: string; provider: string; source: string },
    { cursor: number; key: string; missing: number }
  >(`
    WITH batch AS MATERIALIZED (
      SELECT rowid AS cursor,item_key,day FROM note_share_items
      WHERE rowid>@after ${day ? "AND day=@day" : ""} ORDER BY rowid LIMIT ${batchSize}
    )
    SELECT i.cursor,i.item_key AS key,EXISTS(
      SELECT 1 FROM (SELECT 1) ${documents}
      WHERE NOT EXISTS (SELECT 1 FROM document_links l WHERE l.source_doc_id=child.id
        AND l.link_type='contains' AND l.normalized_target=i.day AND l.target_doc_id=parent.id)
    ) AS missing FROM batch i ORDER BY i.cursor`);
  let after = 0;
  for (;;) {
    const rows = page.all({ ...scope, after, day });
    const keys = rows.filter((r) => r.missing).map((r) => r.key);
    if (keys.length) await writer.writeShare({ op: "link", keys });
    if (rows.length < batchSize) return;
    after = rows[rows.length - 1]!.cursor;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
