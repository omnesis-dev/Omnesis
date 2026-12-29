// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * The content passes of each source; see `SourceContentPassRepository`.
 *
 * One row per source, stream and content. `device_id` is the stream the pass
 * fills: `''` where members share their documents, a member's own id on a
 * partitioned source. `cursor_device_id` names the replicated member whose
 * replica `cursor` is a position in. `whole` marks a pass that a re-read of
 * the whole source carries out, so no collector is asked to run it. `reason`
 * is why a failed pass stopped, as the owner is told it.
 */
export function createSourceContentPassTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_content_passes (
      source_id TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      state TEXT NOT NULL,
      cursor TEXT,
      cursor_device_id TEXT,
      whole INTEGER NOT NULL DEFAULT 0,
      requested_at TEXT,
      updated_at TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0,
      added INTEGER NOT NULL DEFAULT 0,
      failed INTEGER NOT NULL DEFAULT 0,
      reason TEXT,
      PRIMARY KEY (source_id, device_id, content)
    ) WITHOUT ROWID
  `);
}

/**
 * Create the table and offer a pictures pass on every source that already
 * holds documents: they were read before their pictures' copies were kept.
 * Which sources can read pictures is their collectors' to say, so an offer is
 * shown only for a source whose descriptor names the content. A source added
 * later keeps its copies from its first sync and is never offered one.
 */
export function addSourceContentPasses(db: Db): void {
  createSourceContentPassTable(db);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO source_content_passes (source_id, device_id, content, state, updated_at)
     SELECT s.id, '', 'pictures', 'offered', ?
       FROM sources s
      WHERE s.multi_device_mode != 'partitioned'
        AND EXISTS (SELECT 1 FROM documents d WHERE d.source_id = s.id)`,
  ).run(now);
  db.prepare(
    `INSERT OR IGNORE INTO source_content_passes (source_id, device_id, content, state, updated_at)
     SELECT member.source_id, member.device_id, 'pictures', 'offered', ?
       FROM (SELECT id AS source_id, device_id FROM sources WHERE multi_device_mode = 'partitioned'
             UNION
             SELECT m.source_id, m.device_id FROM source_devices m
               JOIN sources s ON s.id = m.source_id AND s.multi_device_mode = 'partitioned') member
      WHERE EXISTS (SELECT 1 FROM documents d WHERE d.source_id = member.source_id
                      AND d.stream_id = member.device_id)`,
  ).run(now);
}

/** Count, of the files a pass could not read, those no later pass can read either. */
export function addContentPassGone(db: Db): void {
  const columns = db.pragma("table_info(source_content_passes)") as { name: string }[];
  if (columns.some(({ name }) => name === "gone")) return;
  db.exec("ALTER TABLE source_content_passes ADD COLUMN gone INTEGER NOT NULL DEFAULT 0");
}
