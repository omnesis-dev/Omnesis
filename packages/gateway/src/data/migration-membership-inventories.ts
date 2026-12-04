// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

export function createMembershipInventoryTables(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS membership_inventory_scopes (
    source_id TEXT PRIMARY KEY, generation TEXT NOT NULL, fingerprint TEXT NOT NULL,
    device_id TEXT NOT NULL, stage_id TEXT);
    CREATE TABLE IF NOT EXISTS membership_inventory_stages (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, provider_id TEXT NOT NULL, device_id TEXT NOT NULL,
    generation TEXT NOT NULL, next_sequence INTEGER NOT NULL DEFAULT 0,
    sealed INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
    reconciled INTEGER NOT NULL DEFAULT 0, cleanup_ready INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_membership_inventory_stages_cleanup
      ON membership_inventory_stages(cleanup_ready, id);
    CREATE INDEX IF NOT EXISTS idx_membership_inventory_stages_source_device
      ON membership_inventory_stages(source_id, device_id);
    CREATE INDEX IF NOT EXISTS idx_membership_inventory_stages_expiry ON membership_inventory_stages(sealed,active,updated_at);
    CREATE TABLE IF NOT EXISTS membership_inventory_items (
      stage_id TEXT NOT NULL, external_id TEXT NOT NULL, PRIMARY KEY(stage_id, external_id));
    CREATE TABLE IF NOT EXISTS membership_inventory_pages (
      stage_id TEXT NOT NULL, sequence INTEGER NOT NULL, digest TEXT NOT NULL, checkpoint TEXT,
      PRIMARY KEY(stage_id, sequence));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_membership_inventory_pages_checkpoint ON membership_inventory_pages(stage_id,checkpoint);`);
  const columns = (table: string) =>
    new Set(
      db
        .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
        .all(table)
        .map((row) => row.name),
    );
  const sourceColumns = columns("sources");
  const retire = (predicate: string) =>
    `UPDATE membership_inventory_stages SET active=0,cleanup_ready=1 WHERE id IN (SELECT stage_id FROM membership_inventory_scopes WHERE ${predicate}); UPDATE membership_inventory_scopes SET generation=lower(hex(randomblob(16))),stage_id=NULL WHERE ${predicate};`;
  if (
    ["id", "config", "device_id", "multi_device_mode", "enabled", "created_at"].every((name) =>
      sourceColumns.has(name),
    )
  ) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS membership_inventory_source_delete AFTER DELETE ON sources BEGIN
      ${retire("source_id=OLD.id")} DELETE FROM membership_inventory_scopes WHERE source_id=OLD.id; END;
      CREATE TRIGGER IF NOT EXISTS membership_inventory_source_change AFTER UPDATE OF config,device_id,multi_device_mode,enabled,created_at ON sources
      WHEN NEW.config IS NOT OLD.config OR NEW.device_id IS NOT OLD.device_id OR NEW.multi_device_mode IS NOT OLD.multi_device_mode OR NEW.enabled IS NOT OLD.enabled OR NEW.created_at IS NOT OLD.created_at
      BEGIN ${retire("source_id=OLD.id")} END;`);
  }
  const cursorColumns = columns("sync_state");
  if (["source_id", "device_id", "last_synced_at"].every((name) => cursorColumns.has(name))) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS membership_inventory_cursor_delete AFTER DELETE ON sync_state WHEN OLD.device_id='' BEGIN ${retire("source_id=OLD.source_id")} END;
    CREATE TRIGGER IF NOT EXISTS membership_inventory_cursor_reset AFTER UPDATE OF last_synced_at ON sync_state WHEN NEW.device_id='' AND NEW.last_synced_at IS NULL AND OLD.last_synced_at IS NOT NULL BEGIN ${retire("source_id=OLD.source_id")} END;`);
  }
  const memberColumns = columns("source_devices");
  if (["source_id", "device_id"].every((name) => memberColumns.has(name)))
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS membership_inventory_member_delete AFTER DELETE ON source_devices BEGIN ${retire("source_id=OLD.source_id AND device_id=OLD.device_id")} END;`,
    );
  if (memberColumns.has("config_override"))
    db.exec(
      `CREATE TRIGGER IF NOT EXISTS membership_inventory_member_change AFTER UPDATE OF config_override ON source_devices WHEN NEW.config_override IS NOT OLD.config_override BEGIN ${retire("source_id=OLD.source_id AND device_id=OLD.device_id")} END;`,
    );
}
