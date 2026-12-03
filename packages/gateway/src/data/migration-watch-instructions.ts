// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * What a connection's watch says to do when it fires: the agent's own
 * instructions and whether a firing should continue the conversation that
 * made the watch or start a fresh run.
 *
 * `watch_instructions` holds one row per watch that has either, keyed by the
 * Watch V2 definition id, which stays the same when the watch's record is
 * minted again. The row's `instructions` and `prefer` are the version the
 * owner approved with the watch, or approved since. A change the agent asked
 * for waits beside them in the `change_*` columns, named by `change_id`,
 * until the owner approves it, which replaces the current version, or keeps
 * the current one; `change_id` is null while none waits.
 *
 * `access_grant_id` is the connection that keeps the watch. Idempotent, and
 * skipped until the access tables exist; schema setup runs it on a fresh
 * database too.
 */
export function createWatchInstructionsTable(db: Db): void {
  if (!tableExists(db, "access_grants")) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_instructions (
      watch_id TEXT PRIMARY KEY,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      instructions TEXT,
      prefer TEXT CHECK (prefer IS NULL OR prefer IN ('same_conversation', 'fresh_run')),
      change_id TEXT,
      change_instructions TEXT,
      change_prefer TEXT
        CHECK (change_prefer IS NULL OR change_prefer IN ('same_conversation', 'fresh_run')),
      change_requested_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_watch_instructions_grant
      ON watch_instructions(access_grant_id);
  `);
}

function tableExists(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}
