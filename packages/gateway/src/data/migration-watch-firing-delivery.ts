// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * What became of each watch firing on its way to an agent, and who decided
 * each watch request.
 *
 * On `subscription_firings`:
 *
 * - `delivery_route`: the route the firing took when it fired: `webhook`,
 *   `plugin` (a paired agent's inbox) or `none`. Null on a firing from before
 *   delivery was tracked.
 * - `routed_at`: when Omnesis sent the firing down that route, by the
 *   gateway's clock. `fired_at` is the event's own time, which can be long
 *   past, so the follow-up's 30 minutes count from here.
 * - `delivered_at`: when a receiver accepted it.
 * - `handled_at`: when an agent first got an answer about it from Omnesis.
 * - `gave_up_at`: when every try to deliver it had failed.
 * - `followed_up_at`: when the follow-up sweep finished with the firing. Set
 *   once, before the owner is told, so the owner is told at most once.
 * - `owner_told_at`: when the owner's notification about it was sent.
 *
 * On `subscription_approvals`, `resolved_by`: who decided the request
 * (`policy`, `device` or `operator`), so a listing reads it from the row.
 *
 * Idempotent; schema setup runs it on a fresh database too.
 */
export function addFiringDeliveryColumns(db: Db): void {
  addColumns(db, "subscription_firings", [
    [
      "delivery_route",
      "TEXT CHECK (delivery_route IS NULL OR delivery_route IN ('webhook', 'plugin', 'none'))",
    ],
    ["routed_at", "INTEGER"],
    ["delivered_at", "INTEGER"],
    ["handled_at", "INTEGER"],
    ["gave_up_at", "INTEGER"],
    ["followed_up_at", "INTEGER"],
    ["owner_told_at", "INTEGER"],
  ]);
  addColumns(db, "subscription_approvals", [
    [
      "resolved_by",
      "TEXT CHECK (resolved_by IS NULL OR resolved_by IN ('policy', 'device', 'operator'))",
    ],
  ]);
  if (tableExists(db, "subscription_firings")) {
    // The follow-up sweep's worklist: firings nobody has handled and the sweep
    // has not finished with. Small, because one of the two fills in within the
    // hour.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subscription_firings_follow_up_due
        ON subscription_firings(routed_at, id)
        WHERE handled_at IS NULL AND followed_up_at IS NULL
    `);
  }
  if (tableExists(db, "subscription_audit_events")) {
    // The owner's Audit timeline reads these two firing outcomes alone.
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_subscription_audit_firing_outcomes
        ON subscription_audit_events(created_at, id)
        WHERE event_type IN ('firing_handled', 'firing_followed_up')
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

function tableExists(db: Db, name: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
    undefined
  );
}

/**
 * The keyed migration: the columns, with every firing from before it counted
 * as already followed up, so upgrading tells the owner nothing about history,
 * and every decided request's decider copied from its audit trail. Schema
 * setup can add the columns first on an upgrade, so neither step depends on
 * whether they were there; a keyed migration runs once.
 */
export function migrateWatchFiringDelivery(db: Db): void {
  addFiringDeliveryColumns(db);
  if (tableExists(db, "subscription_firings")) {
    db.exec(
      "UPDATE subscription_firings SET followed_up_at = fired_at WHERE followed_up_at IS NULL",
    );
  }
  if (tableExists(db, "subscription_approvals") && tableExists(db, "subscription_audit_events")) {
    db.exec(`
      UPDATE subscription_approvals AS a
         SET resolved_by = (
           SELECT json_extract(e.payload_json, '$.resolvedBy')
             FROM subscription_audit_events e
            WHERE e.subscription_id = a.subscription_id
              AND e.event_type = 'approval_resolved'
              AND json_extract(e.payload_json, '$.approvalId') = a.id
              AND json_extract(e.payload_json, '$.resolvedBy') IN ('policy', 'device', 'operator')
            ORDER BY e.sequence DESC LIMIT 1)
       WHERE a.resolved_by IS NULL AND a.status IN ('approved', 'denied')
    `);
  }
}
