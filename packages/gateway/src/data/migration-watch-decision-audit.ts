// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * The owner's decisions on watch instruction changes, newest first, for the
 * Audit page's watch activity. Partial, so the read walks only those rows
 * however large the rest of the access ledger grows.
 */
export function createWatchDecisionAuditIndex(db: Db): void {
  const exists = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'access_audit_events'",
    )
    .get();
  if (!exists) return;
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_access_audit_events_watch_decisions
      ON access_audit_events(occurred_at, id)
      WHERE event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept');
  `);
}
