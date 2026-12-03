// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * Watches kept by the agents of an agent host, and the connection's own hook.
 *
 * On `subscriptions`, `host_issuer`, `host_person` and `host_agent`: the agent
 * of an agent host whose watch a connection's record is, all three set or all
 * three null. A record no agent keeps belongs to the connection as a whole.
 *
 * On `mcp_event_subscriptions`:
 *
 * - the same three columns: the agent that registered the webhook, which then
 *   receives only that agent's firings;
 * - `registered_by`: `client` for a webhook the connected app registered over
 *   MCP Events, `owner` for the hook the owner set on the connection, which
 *   receives every firing of the connection that no agent's own webhook takes.
 *   A connection has at most one live hook.
 *
 * Idempotent; schema setup runs it on a fresh database too, and a table that
 * is not there yet is skipped.
 */
export function addWatchAgentHostColumns(db: Db): void {
  const hostColumns: Array<[string, string]> = [
    ["host_issuer", "TEXT"],
    ["host_person", "TEXT"],
    ["host_agent", "TEXT"],
  ];
  addColumns(db, "subscriptions", hostColumns);
  addColumns(db, "mcp_event_subscriptions", [
    ...hostColumns,
    [
      "registered_by",
      "TEXT NOT NULL DEFAULT 'client' CHECK (registered_by IN ('client', 'owner'))",
    ],
  ]);
  if (hasTable(db, "mcp_event_subscriptions")) {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_event_subscriptions_owner_hook
        ON mcp_event_subscriptions(access_grant_id)
        WHERE registered_by = 'owner' AND terminated_at IS NULL
    `);
  }
}

function addColumns(db: Db, table: string, columns: Array<[string, string]>): void {
  const present = new Set(
    db
      .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .map((row) => row.name),
  );
  if (present.size === 0) return;
  for (const [name, type] of columns) {
    if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

function hasTable(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}
