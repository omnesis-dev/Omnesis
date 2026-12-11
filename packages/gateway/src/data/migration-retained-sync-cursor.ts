// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/** Keep one opaque bootstrap seed until the source commits its replacement. */
export function addRetainedSyncCursor(db: Db): void {
  const columns = db.prepare<[], { name: string }>("PRAGMA table_info(sync_state)").all();
  if (!columns.some((column) => column.name === "reset_cursor")) {
    db.exec("ALTER TABLE sync_state ADD COLUMN reset_cursor TEXT");
  }
  // Older migration runners cannot know the new column. They do explicitly
  // reset compatibility stamps when invalidating a cursor, even if the stamps
  // were already empty. Such evidence must never bootstrap a newer provider. JSON null is an
  // explicit invalidation marker; SQL NULL would look like a brand-new source.
  db.exec(`CREATE TRIGGER IF NOT EXISTS sync_state_reset_cursor_invalidate
    AFTER UPDATE OF minimum_gateway_version, cursor_compat_keys ON sync_state
    WHEN NEW.reset_cursor IS NOT NULL
    BEGIN
      UPDATE sync_state SET reset_cursor='null'
      WHERE source_id=NEW.source_id AND device_id=NEW.device_id;
    END`);
}
