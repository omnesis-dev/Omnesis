// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import type { MembershipInventoryContext, MembershipInventoryPage } from "@omnesis/source-sdk";
import type { AbsenceImportPolicy } from "../../absence/import-window.js";
import type { Db } from "../types.js";
import { snapshotParamsMatch } from "../../absence/snapshot-binding.js";

/** One bounded writer unit; large retired inventories drain through maintenance. */
export const INVENTORY_BATCH = 500;
const IDLE_MS = 24 * 60 * 60_000;
export interface InventoryScope {
  importPolicy?: AbsenceImportPolicy;
  sourceId: string;
  providerId?: string;
  paramsFingerprint?: string;
  leaseGeneration?: string;
  authority?: { buffer: SharedArrayBuffer; revision: number };
  deviceId: string;
  writeEpoch: number;
  /** Stable effective import setting, never a moving cutoff timestamp. */
  policy: string;
}
interface ScopeRow {
  generation: string;
  fingerprint: string;
  stage_id: string | null;
}
interface Stage {
  id: string;
  generation: string;
  next_sequence: number;
  sealed: number;
  updated_at: number;
}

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

function readScope(db: Db, sourceId: string): ScopeRow | undefined {
  return db
    .prepare<[string], ScopeRow>(
      "SELECT generation,fingerprint,stage_id FROM membership_inventory_scopes WHERE source_id=?",
    )
    .get(sourceId);
}
function readStage(db: Db, id: string): Stage | undefined {
  return db
    .prepare<[string], Stage>(
      "SELECT id,generation,next_sequence,sealed,updated_at FROM membership_inventory_stages WHERE id=? AND active=1",
    )
    .get(id);
}
export function invalidateMembershipInventory(db: Db, sourceId: string, deviceId?: string): void {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='membership_inventory_scopes'").get())
    return;
  const suffix = deviceId === undefined ? "" : " AND device_id=?";
  const args = deviceId === undefined ? [sourceId] : [sourceId, deviceId];
  db.prepare(
    `UPDATE membership_inventory_stages SET active=0,cleanup_ready=1 WHERE id=(SELECT stage_id FROM membership_inventory_scopes WHERE source_id=?${suffix})`,
  ).run(...args);
  db.prepare(
    `UPDATE membership_inventory_scopes SET stage_id=NULL,generation=? WHERE source_id=?${suffix}`,
  ).run(randomUUID(), ...args);
}
function context(row: ScopeRow, stage?: Stage): MembershipInventoryContext {
  return {
    supported: true,
    generation: row.generation,
    ...(stage
      ? { current: { id: stage.id, nextSequence: stage.next_sequence, sealed: stage.sealed === 1 } }
      : {}),
  };
}

export class InventoryParamsChangedError extends Error {
  constructor() {
    super("Source parameters changed; reload the collector source before staging membership");
    this.name = "InventoryParamsChangedError";
  }
}
function paramsMatch(db: Db, scope: InventoryScope): boolean {
  return snapshotParamsMatch(
    db,
    scope.sourceId,
    scope.paramsFingerprint === undefined
      ? undefined
      : {
          fingerprint: scope.paramsFingerprint,
          deviceId: scope.deviceId,
          importPolicy: scope.importPolicy,
        },
  );
}

/** Validate the current attempt while preserving an inventory across ordinary newer attempts. */
export function membershipInventoryContext(
  db: Db,
  a: InventoryScope,
  now = Date.now(),
): MembershipInventoryContext {
  if (!paramsMatch(db, a)) throw new InventoryParamsChangedError();
  if (a.authority && Atomics.load(new Int32Array(a.authority.buffer), 0) !== a.authority.revision)
    throw new Error("Membership inventory configuration changed");
  const source = db
    .prepare<
      [string],
      { config: string | null; multi_device_mode: string; device_id: string | null }
    >("SELECT config,multi_device_mode,device_id FROM sources WHERE id=?")
    .get(a.sourceId);
  if (!source || !["exclusive", "handoff"].includes(source.multi_device_mode))
    throw new Error("Membership inventory requires an existing exclusive or handoff source");
  const epoch =
    db
      .prepare<[string], { epoch: number }>(
        "SELECT epoch FROM source_wipe_epoch WHERE source_id=? AND device_id=''",
      )
      .get(a.sourceId)?.epoch ?? 0;
  if (epoch !== a.writeEpoch) throw new Error("Membership inventory attempt was superseded");
  const member = db
    .prepare<[string, string], { config_override: string | null }>(
      "SELECT config_override FROM source_devices WHERE source_id=? AND device_id=?",
    )
    .get(a.sourceId, a.deviceId);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        source.config,
        source.multi_device_mode,
        source.device_id,
        a.deviceId,
        a.leaseGeneration,
        member?.config_override,
        a.policy,
      ]),
    )
    .digest("hex");
  let row = readScope(db, a.sourceId);
  if (!row) {
    db.prepare(
      "INSERT INTO membership_inventory_scopes(source_id,generation,fingerprint,device_id) VALUES (?,?,?,?)",
    ).run(a.sourceId, randomUUID(), fingerprint, a.deviceId);
    row = readScope(db, a.sourceId)!;
  }
  let stage = row.stage_id ? readStage(db, row.stage_id) : undefined;
  const pinned =
    stage &&
    db
      .prepare(
        "SELECT 1 FROM pending_source_pages WHERE source_id=? AND json_extract(payload_json,'$.result.inventoryPage.id')=? LIMIT 1",
      )
      .get(a.sourceId, stage.id);
  if (
    row.fingerprint !== fingerprint ||
    (stage && stage.sealed === 0 && stage.updated_at < now - IDLE_MS && !pinned)
  ) {
    invalidateMembershipInventory(db, a.sourceId);
    db.prepare(
      "UPDATE membership_inventory_scopes SET fingerprint=?,device_id=? WHERE source_id=?",
    ).run(fingerprint, a.deviceId, a.sourceId);
    row = readScope(db, a.sourceId)!;
    stage = undefined;
  }
  return context(row, stage);
}

/** Appended in the same transaction as the source cursor and durable page receipt. */
export function appendMembershipInventory(
  db: Db,
  a: InventoryScope,
  page: MembershipInventoryPage,
): MembershipInventoryContext | null {
  if (page.additions.length > INVENTORY_BATCH || page.removals.length > INVENTORY_BATCH)
    throw new Error("Membership inventory page exceeds its bounded batch");
  if (!paramsMatch(db, a)) return null;
  const current = membershipInventoryContext(db, a);
  pruneMembershipInventories(db);
  const digest = createHash("sha256").update(JSON.stringify(page)).digest("hex");
  if (current.current?.id === page.id) {
    const prior = db
      .prepare<[string, number], { digest: string }>(
        "SELECT digest FROM membership_inventory_pages WHERE stage_id=? AND sequence=?",
      )
      .get(page.id, page.sequence);
    if (prior) {
      if (prior.digest !== digest)
        throw new Error("Membership inventory page changed during replay");
      return current;
    }
  }
  if (page.sequence === 0) {
    if (
      page.generation !== current.generation ||
      db.prepare("SELECT 1 FROM membership_inventory_stages WHERE id=?").get(page.id)
    )
      return null;
    invalidateMembershipInventory(db, a.sourceId);
    const generation = readScope(db, a.sourceId)!.generation;
    db.prepare(
      "INSERT INTO membership_inventory_stages(id,source_id,provider_id,device_id,generation,updated_at) VALUES(?,?,?,?,?,?)",
    ).run(page.id, a.sourceId, a.providerId ?? "", a.deviceId, generation, Date.now());
    db.prepare("UPDATE membership_inventory_scopes SET stage_id=? WHERE source_id=?").run(
      page.id,
      a.sourceId,
    );
  } else if (
    current.current?.id !== page.id ||
    current.generation !== page.generation ||
    current.current.nextSequence !== page.sequence ||
    current.current.sealed
  )
    return null;
  if (
    page.checkpoint !== undefined &&
    db
      .prepare("SELECT 1 FROM membership_inventory_pages WHERE stage_id=? AND checkpoint=?")
      .get(page.id, page.checkpoint)
  ) {
    // A repeated input checkpoint is a loop even if its output page changed.
    // Retire the incomplete enumeration; it cannot seal absence authority.
    invalidateMembershipInventory(db, a.sourceId);
    return null;
  }
  const add = db.prepare(
    "INSERT OR IGNORE INTO membership_inventory_items(stage_id,external_id) VALUES(?,?)",
  );
  const remove = db.prepare(
    "DELETE FROM membership_inventory_items WHERE stage_id=? AND external_id=?",
  );
  for (const id of page.additions) add.run(page.id, id);
  for (const id of page.removals) remove.run(page.id, id);
  db.prepare(
    "INSERT INTO membership_inventory_pages(stage_id,sequence,digest,checkpoint) VALUES(?,?,?,?)",
  ).run(page.id, page.sequence, digest, page.checkpoint ?? null);
  db.prepare(
    "UPDATE membership_inventory_stages SET next_sequence=?,sealed=?,updated_at=? WHERE id=?",
  ).run(page.sequence + 1, page.seal ? 1 : 0, Date.now(), page.id);
  return membershipInventoryContext(db, a);
}

/** A missing or retired stage never denotes empty membership. */
export function inventoryIsSealed(
  db: Db,
  sourceId: string,
  id: string,
  generation: string,
): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM membership_inventory_scopes c JOIN membership_inventory_stages s ON s.id=c.stage_id WHERE c.source_id=? AND c.generation=? AND s.id=? AND s.active=1 AND s.sealed=1",
      )
      .get(sourceId, generation, id) !== undefined
  );
}

/** Reclaim at most one indexed tranche, with no synchronous item cascade on retirement. */
export function pruneMembershipInventories(db: Db, limit = INVENTORY_BATCH): number {
  const expired = db
    .prepare<[number], { source_id: string; id: string }>(
      `SELECT source_id,id FROM membership_inventory_stages INDEXED BY idx_membership_inventory_stages_expiry
    WHERE sealed=0 AND active=1 AND updated_at<? ORDER BY updated_at LIMIT 1`,
    )
    .get(Date.now() - IDLE_MS);
  if (expired) {
    const pinned = db
      .prepare(
        "SELECT 1 FROM pending_source_pages WHERE source_id=? AND json_extract(payload_json,'$.result.inventoryPage.id')=? LIMIT 1",
      )
      .get(expired.source_id, expired.id);
    if (pinned)
      db.prepare("UPDATE membership_inventory_stages SET updated_at=? WHERE id=?").run(
        Date.now(),
        expired.id,
      );
    else invalidateMembershipInventory(db, expired.source_id);
  }
  const row = db
    .prepare<[], { id: string }>(
      "SELECT id FROM membership_inventory_stages INDEXED BY idx_membership_inventory_stages_cleanup WHERE cleanup_ready=1 ORDER BY id LIMIT 1",
    )
    .get();
  if (!row) return 0;
  const items = db
    .prepare(
      "DELETE FROM membership_inventory_items WHERE rowid IN (SELECT rowid FROM membership_inventory_items WHERE stage_id=? LIMIT ?)",
    )
    .run(row.id, limit).changes;
  const pages = db
    .prepare(
      "DELETE FROM membership_inventory_pages WHERE rowid IN (SELECT rowid FROM membership_inventory_pages WHERE stage_id=? LIMIT ?)",
    )
    .run(row.id, limit).changes;
  if (items === 0 && pages === 0) {
    // Keep only the opaque UUID tombstone: a retired observation cannot be
    // relabelled after its transport receipts expire or its source is re-added.
    db.prepare(
      "UPDATE membership_inventory_stages SET source_id='',provider_id='',device_id='',generation='',next_sequence=0,sealed=0,reconciled=1,updated_at=0,cleanup_ready=0 WHERE id=? AND active=0",
    ).run(row.id);
    db.prepare(
      "UPDATE membership_inventory_stages SET cleanup_ready=0 WHERE id=? AND active=1",
    ).run(row.id);
  }
  return items + pages;
}

/** Provider binding belongs to the staged page, never a caller's reconcile label. */
export function sealedInventoryProvider(
  db: Db,
  sourceId: string,
  id: string,
  generation: string,
): string | undefined {
  if (!inventoryIsSealed(db, sourceId, id, generation)) return undefined;
  return db
    .prepare<[string], { provider_id: string }>(
      "SELECT provider_id FROM membership_inventory_stages WHERE id=?",
    )
    .get(id)?.provider_id;
}

/** Permanent one-observation fence, independent of ordinary transport receipt retention. */
export function inventoryWasReconciled(db: Db, id: string): boolean {
  return (
    db.prepare("SELECT 1 FROM membership_inventory_stages WHERE id=? AND reconciled=1").get(id) !==
    undefined
  );
}
/** ACK retires large physical data, while the constant sealed checkpoint remains negotiable. */
export function scheduleMembershipInventoryCleanup(db: Db, sourceId: string, id: string): void {
  db.prepare(
    "UPDATE membership_inventory_stages SET cleanup_ready=1 WHERE source_id=? AND id=? AND sealed=1 AND reconciled=1",
  ).run(sourceId, id);
}

/** Remove lifecycle scope authority immediately; external identifiers drain through bounded GC. */
export function removeMembershipInventory(db: Db, sourceId: string, deviceId?: string): void {
  invalidateMembershipInventory(db, sourceId, deviceId);
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='membership_inventory_scopes'").get())
    return;
  if (deviceId === undefined)
    db.prepare("DELETE FROM membership_inventory_scopes WHERE source_id=?").run(sourceId);
  else
    db.prepare("DELETE FROM membership_inventory_scopes WHERE source_id=? AND device_id=?").run(
      sourceId,
      deviceId,
    );
}

/** A valid seal cannot be acknowledged before its one observation is durably consumed. */
export function membershipInventoryNeedsReconcile(db: Db, sourceId: string, id: string): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM membership_inventory_scopes c JOIN membership_inventory_stages s ON s.id=c.stage_id WHERE c.source_id=? AND s.id=? AND s.active=1 AND s.sealed=1 AND s.reconciled=0",
      )
      .get(sourceId, id) !== undefined
  );
}
