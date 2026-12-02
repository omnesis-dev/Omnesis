// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * What became of each watch firing on its way to an agent.
 *
 * - `delivery_route`: the route the firing took when it fired: `webhook`,
 *   `plugin` (a paired agent's inbox) or `none`.
 * - `delivered_at`: when a receiver accepted it.
 * - `handled_at`: when an agent first got an answer about it from Omnesis.
 * - `gave_up_at`: when every try to deliver it had failed.
 * - `followed_up_at`: when the follow-up sweep finished with the firing: it
 *   told the owner the firing went unhandled, or found it withdrawn. Set
 *   once, so the owner is told at most once.
 *
 * Idempotent; schema setup runs it on a fresh database too.
 */
export function addFiringDeliveryColumns(db: Db): void {
  const columns = new Set(
    db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('subscription_firings')")
      .all()
      .map((row) => row.name),
  );
  if (columns.size === 0) return;
  const add: Array<[string, string]> = [
    [
      "delivery_route",
      "TEXT CHECK (delivery_route IS NULL OR delivery_route IN ('webhook', 'plugin', 'none'))",
    ],
    ["delivered_at", "INTEGER"],
    ["handled_at", "INTEGER"],
    ["gave_up_at", "INTEGER"],
    ["followed_up_at", "INTEGER"],
  ];
  for (const [name, type] of add) {
    if (!columns.has(name)) db.exec(`ALTER TABLE subscription_firings ADD COLUMN ${name} ${type}`);
  }
  // The follow-up sweep's worklist: firings nobody has handled and the sweep
  // has not finished with. Small, because one of the two fills in within the
  // hour.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_subscription_firings_follow_up
      ON subscription_firings(fired_at, id)
      WHERE handled_at IS NULL AND followed_up_at IS NULL
  `);
  // The owner's Audit timeline reads these two firing outcomes alone.
  const auditTable = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'subscription_audit_events'",
    )
    .get();
  if (auditTable) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subscription_audit_firing_outcomes
        ON subscription_audit_events(created_at, id)
        WHERE event_type IN ('firing_handled', 'firing_followed_up')
    `);
  }
}

/**
 * The keyed migration: the columns, with every firing from before it counted
 * as already followed up, so upgrading tells the owner nothing about history.
 * Schema setup can add the columns first on an upgrade, so the stamp does not
 * depend on whether they were there; a keyed migration runs once.
 */
export function migrateWatchFiringDelivery(db: Db): void {
  addFiringDeliveryColumns(db);
  db.exec("UPDATE subscription_firings SET followed_up_at = fired_at WHERE followed_up_at IS NULL");
}
