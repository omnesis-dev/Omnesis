// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

const tableExists = (db: Db, name: string): boolean =>
  db
    .prepare<[string], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(name) !== undefined;

/**
 * One watch's agent activity, for the Audit page opened from a watch: its
 * events in the connection event log, the watch tool calls that named it, and
 * the owner's decisions on its instruction changes. Each index is keyed by the
 * watch first, so the filtered read walks only that watch's rows; the two
 * ledger indexes are partial with the same predicates as the unfiltered read.
 */
export function createWatchActivityByWatchIndexes(db: Db): void {
  if (tableExists(db, "mcp_events")) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_mcp_events_watch
        ON mcp_events(watch_id, created_at);
    `);
  }
  if (tableExists(db, "access_audit_events")) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_access_audit_events_watch_calls_by_watch
        ON access_audit_events(json_extract(detail, '$.subject.watchId'), occurred_at, id)
        WHERE event_type = 'mcp-tool-invoked' AND json_extract(detail, '$.capability') = 'watches';
      CREATE INDEX IF NOT EXISTS idx_access_audit_events_watch_decisions_by_watch
        ON access_audit_events(json_extract(detail, '$.watchId'), occurred_at, id)
        WHERE event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept');
    `);
  }
}
