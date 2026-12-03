// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * MCP Events push streams (`events/stream`) and the delivery tickets that
 * open one for a single watch.
 *
 * - `mcp_event_tickets`: a receive-only credential for one watch's firings,
 *   handed to the connection that keeps the watch for a client that cannot
 *   use the connection's own sign-in. Only the SHA-256 of the bearer is kept.
 *   The keeper columns name the agent host's agent that keeps the watch, all
 *   null for a watch no agent keeps. A ticket ends when it is revoked; it is
 *   also refused whenever its watch, connection or the Watches Lab feature is
 *   not live.
 * - `mcp_event_streams`: one row per stream a client opened, open while
 *   `closed_at` is null. A stream opened with a ticket names it and its
 *   watch; one opened with the connection's sign-in names the watch it asked
 *   for, or none for all of the keeper's watches. Firings are routed to an
 *   open stream, and a ticket's firings to the ticket whether its stream is
 *   open or not; how long a stream has been closed is what the follow-up
 *   reads. A gateway that starts closes every row, since no stream outlives
 *   the process that served it.
 *
 * Idempotent, and skipped until the access tables exist; schema setup runs it
 * on a fresh database too.
 */
export function createMcpEventStreamTables(db: Db): void {
  if (!tableExists(db, "access_grants")) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_event_tickets (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      watch_id TEXT NOT NULL,
      host_issuer TEXT,
      host_person TEXT,
      host_agent TEXT,
      created_at INTEGER NOT NULL,
      revoked_at INTEGER,
      revoked_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_event_tickets_watch
      ON mcp_event_tickets(access_grant_id, watch_id, created_at)
      WHERE revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_mcp_event_tickets_revoked
      ON mcp_event_tickets(revoked_at) WHERE revoked_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS mcp_event_streams (
      id TEXT PRIMARY KEY,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      ticket_id TEXT,
      watch_id TEXT,
      host_issuer TEXT,
      host_person TEXT,
      host_agent TEXT,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_event_streams_grant
      ON mcp_event_streams(access_grant_id, watch_id, closed_at);
    CREATE INDEX IF NOT EXISTS idx_mcp_event_streams_open
      ON mcp_event_streams(opened_at) WHERE closed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_mcp_event_streams_closed
      ON mcp_event_streams(closed_at) WHERE closed_at IS NOT NULL;
  `);
}

function tableExists(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}
