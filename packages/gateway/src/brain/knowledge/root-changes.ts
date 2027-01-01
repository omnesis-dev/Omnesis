// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

// Eligible for suggestions, never proof. Use the same partial predicate
// when seeking important records so a large archive doesn't fill a sample.
export const rootCandidate = `kind!='root' AND validity='current'
 AND CASE WHEN json_valid(metadata_json) AND json_valid(fields_json) THEN
   json_extract(metadata_json,'$.activity') IS NOT 'historical'
   AND json_extract(fields_json,'$.withdrawn') IS NOT 1 END`;
export const rootImportance = "COALESCE(json_extract(metadata_json,'$.importance'),0)";

/** The intake journal is consumed before most root reviews start. Keep
 * identities only, at the last change in meaning, even if several edits
 * share a timestamp. A body edit or a decision that leaves the meaning
 * alone cannot push a publication out of the sample. */
export function createRootChangeIndex(db: Database.Database) {
  const upgrade = !db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_root_changes'")
    .get();
  db.exec(`
   CREATE INDEX IF NOT EXISTS knowledge_root_importance ON knowledge_nodes(
      (kind='loop'),${rootImportance} DESC,updated_at DESC,id) WHERE ${rootCandidate};
   CREATE TABLE IF NOT EXISTS knowledge_root_changes(
      page INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      node_id TEXT NOT NULL UNIQUE REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
      meaning_revision INTEGER NOT NULL,
      PRIMARY KEY(page,seq)
   ) WITHOUT ROWID;
   CREATE TRIGGER IF NOT EXISTS knowledge_root_track AFTER INSERT ON knowledge_changes
   WHEN NEW.kind='node_changed' BEGIN
     INSERT OR REPLACE INTO knowledge_root_changes(page,seq,node_id,meaning_revision)
     SELECT kind='wiki',NEW.seq,id,meaning_revision FROM knowledge_nodes
       WHERE id=NEW.entity_id AND kind!='root';
   END;
   -- A stream of task changes cannot evict all new pages. One insertion
   -- exceeds a pool's bound by at most one. No sweep or count of history.
   CREATE TRIGGER IF NOT EXISTS knowledge_root_trim AFTER INSERT ON knowledge_root_changes BEGIN
     DELETE FROM knowledge_root_changes WHERE page=NEW.page AND seq=(
       SELECT seq FROM knowledge_root_changes WHERE page=NEW.page
       ORDER BY seq DESC LIMIT 1 OFFSET 64
     );
   END;
 `);
  // During upgrade, the old intake queue may still hold publications.
  // Seed one entry per node, in event order. Never scan on a live change.
  if (upgrade)
    db.exec(`
   INSERT INTO knowledge_root_changes(page,seq,node_id,meaning_revision)
   SELECT page,seq,id,meaning_revision FROM (
     SELECT kind='wiki' AS page,last.seq,n.id,n.meaning_revision,
       row_number() OVER(PARTITION BY kind='wiki' ORDER BY last.seq DESC) AS pos
     FROM (SELECT entity_id,max(seq) AS seq FROM knowledge_changes
           WHERE kind='node_changed' GROUP BY entity_id) last
       JOIN knowledge_nodes n ON n.id=last.entity_id
     WHERE n.kind!='root'
   ) WHERE pos<=64;
 `);
}
