// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * A watch's own hook: an address one watch's firings go to before any other
 * route, kept as a row of `mcp_event_subscriptions` so the outbox signs,
 * sends, retries and suspends it like every other endpoint.
 *
 * Columns added to `mcp_event_subscriptions`:
 *
 * - `watch_id`: the watch the row is the hook of; null for every other row.
 * - `hook_format`: how a watch hook is sent: `signed` (a Standard Webhooks
 *   POST) or `claude_task` (a Claude scheduled task's API trigger, whose
 *   bearer token is the row's `secret`). Null for every other row.
 * - `ask_grant_id`: for a Claude task, the connection that may ask Omnesis
 *   about the watch's firings.
 * - `awaiting_owner`: 1 for a Claude task an agent supplied that the owner has
 *   not confirmed yet. Such a row is no route.
 *
 * A watch hook is `registered_by = 'owner'`, so the connection's own hook,
 * which is also an owner row, is told apart by `watch_id IS NULL`; its
 * one-per-connection index is rebuilt under the same name with that
 * condition. A watch has at most one live hook.
 *
 * Idempotent, and a table that is not there yet is skipped; schema setup runs
 * it on a fresh database too.
 */
export function addWatchHookColumns(db: Db): void {
  const present = new Set(
    db
      .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
      .all("mcp_event_subscriptions")
      .map((row) => row.name),
  );
  // Hooks are told apart from an app's webhooks by `registered_by`, which
  // the agent-host migration adds first.
  if (!present.has("registered_by")) return;
  const columns: Array<[string, string]> = [
    ["watch_id", "TEXT"],
    ["hook_format", "TEXT CHECK (hook_format IS NULL OR hook_format IN ('signed', 'claude_task'))"],
    ["ask_grant_id", "TEXT"],
    ["awaiting_owner", "INTEGER NOT NULL DEFAULT 0 CHECK (awaiting_owner IN (0, 1))"],
  ];
  for (const [name, type] of columns) {
    if (!present.has(name)) {
      db.exec(`ALTER TABLE mcp_event_subscriptions ADD COLUMN ${name} ${type}`);
    }
  }
  // The connection hook's index keeps its name, so the agent-host migration
  // run again finds it there and leaves it as it is now.
  const ownerHook = db
    .prepare<[], { sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_mcp_event_subscriptions_owner_hook'",
    )
    .get();
  if (!ownerHook?.sql?.includes("watch_id")) {
    db.exec(`
      DROP INDEX IF EXISTS idx_mcp_event_subscriptions_owner_hook;
      CREATE UNIQUE INDEX idx_mcp_event_subscriptions_owner_hook
        ON mcp_event_subscriptions(access_grant_id)
        WHERE registered_by = 'owner' AND watch_id IS NULL AND terminated_at IS NULL;
    `);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_event_subscriptions_watch_hook
      ON mcp_event_subscriptions(watch_id)
      WHERE watch_id IS NOT NULL AND terminated_at IS NULL;
  `);
}
