// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/** Lifecycle receipts share the connection log and its cursor with firings. */
export function createWatchCompileEstimatesTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS watch_compile_estimates (
    watch_id TEXT PRIMARY KEY,
    access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
    estimate_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`);
}

export function migrateWatchLifecycle(db: Db): void {
  createWatchCompileEstimatesTable(db);
  const columns = db.prepare<[], { name: string }>("PRAGMA table_info(mcp_events)").all();
  if (columns.length === 0 || columns.some((row) => row.name === "host_issuer")) return;
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON");
  try {
    const subscriptionColumns = db
      .prepare<[], { name: string }>("PRAGMA table_info(subscriptions)")
      .all();
    const keeper = ["host_issuer", "host_person", "host_agent"]
      .map((name) => (subscriptionColumns.some((row) => row.name === name) ? `s.${name}` : "NULL"))
      .join(", ");
    db.transaction(() => {
      const priorSequence =
        db
          .prepare<[], { seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'mcp_events'")
          .get()?.seq ?? 0;
      db.exec(`
        CREATE TABLE mcp_events_lifecycle (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
          event_name TEXT NOT NULL,
          event_id TEXT NOT NULL UNIQUE,
          subscription_id TEXT REFERENCES subscriptions(id) ON DELETE CASCADE,
          firing_id TEXT UNIQUE REFERENCES subscription_firings(id) ON DELETE CASCADE,
          watch_id TEXT NOT NULL,
          data_json TEXT NOT NULL,
          occurred_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          host_issuer TEXT,
          host_person TEXT,
          host_agent TEXT
        );
        INSERT INTO mcp_events_lifecycle
          SELECT e.*, ${keeper}
          FROM mcp_events e LEFT JOIN subscriptions s ON s.id = e.subscription_id;
        DROP TABLE mcp_events;
        ALTER TABLE mcp_events_lifecycle RENAME TO mcp_events;
        CREATE INDEX idx_mcp_events_grant ON mcp_events(access_grant_id, sequence);
        CREATE INDEX idx_mcp_events_created ON mcp_events(created_at);
        CREATE INDEX idx_mcp_events_grant_watch ON mcp_events(access_grant_id, watch_id, occurred_at);
      `);
      // Retention can remove the highest row, or every row. Reusing an issued
      // sequence would put new events behind a client's persisted cursor.
      db.prepare(
        "INSERT INTO sqlite_sequence (name, seq) SELECT 'mcp_events', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'mcp_events')",
      ).run(priorSequence);
      db.prepare(
        "UPDATE sqlite_sequence SET seq = MAX(COALESCE(seq, 0), ?) WHERE name = 'mcp_events'",
      ).run(priorSequence);
      const violations = db.prepare("PRAGMA foreign_key_check(mcp_events)").all();
      if (violations.length > 0)
        throw new Error("Watch lifecycle migration failed its foreign key check");
    })();
  } finally {
    db.exec("PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON");
  }
}
