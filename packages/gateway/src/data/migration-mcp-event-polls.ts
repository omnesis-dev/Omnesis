// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * When each keeper of connection watches last polled for its firings with
 * MCP Events `events/poll` or the `check_watch_firings` tool.
 *
 * - `mcp_event_polls`: one row per poller — a keeper polling with the
 *   connection's sign-in, or one delivery ticket — holding when it last
 *   polled. The keeper columns name the agent host's agent, all null for the
 *   watches no agent keeps; a ticket's row names the ticket and its watch. A
 *   keeper that polled recently is a route for its watches' firings: they
 *   wait in the event log for its next poll.
 *
 * `stopped_told_at`, which {@link addEventPollStoppedTold} adds, is when the
 * owner was told the keeper had stopped polling.
 *
 * Idempotent, and skipped until the access tables exist; schema setup runs it
 * on a fresh database too.
 */
export function createMcpEventPollTable(db: Db): void {
  const accessTables = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'access_grants'")
    .get();
  if (accessTables === undefined) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_event_polls (
      id TEXT PRIMARY KEY,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      ticket_id TEXT,
      watch_id TEXT,
      host_issuer TEXT,
      host_person TEXT,
      host_agent TEXT,
      last_polled_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_event_polls_grant
      ON mcp_event_polls(access_grant_id, last_polled_at);
  `);
}

/** Remember when the owner was told that a keeper stopped polling. */
export function addEventPollStoppedTold(db: Db): void {
  const columns = db.pragma("table_info(mcp_event_polls)") as { name: string }[];
  if (columns.length === 0 || columns.some(({ name }) => name === "stopped_told_at")) return;
  db.exec("ALTER TABLE mcp_event_polls ADD COLUMN stopped_told_at INTEGER");
}
