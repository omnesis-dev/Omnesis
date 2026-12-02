// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * Watches for MCP connections.
 *
 * Three moves, one migration because they only make sense together:
 *
 * - An access rule may grant `watches`: the connection may keep its own
 *   watches. Like `notes`, it names no sources and no release mode.
 * - A subscription (the record a watch wakes through) is owned by exactly one
 *   of a paired device or an access grant. The device column becomes nullable
 *   and a grant column joins it, with a CHECK that exactly one is set.
 * - The MCP Events tables: a per-connection event log whose sequence is the
 *   webhook cursor, the webhook subscriptions a client registered, and the
 *   webhook outbox.
 *
 * `subscriptions` is referenced by about ten tables, so its rebuild is
 * SQLite's 12-step procedure: foreign keys off and legacy ALTER on (both inert
 * inside a transaction), hence the migration owns its transaction and checks
 * the tables it touched with `foreign_key_check` before committing.
 */
export function migrateMcpWatchEvents(db: Db): void {
  const fkWasOn =
    (db.prepare<[], { foreign_keys: number }>("PRAGMA foreign_keys").get()?.foreign_keys ?? 0) ===
    1;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("PRAGMA legacy_alter_table = ON");
  db.exec("BEGIN");
  try {
    addWatchesAccessCapability(db);
    rebuildSubscriptionOwners(db);
    createMcpEventTables(db);
    for (const table of [
      "subscriptions",
      "subscription_grants",
      "access_grant_capabilities",
      "access_level_capabilities",
      "mcp_events",
      "mcp_event_subscriptions",
      "mcp_event_deliveries",
    ]) {
      if (!tableExists(db, table)) continue;
      const violations = db.prepare(`PRAGMA foreign_key_check(${table})`).all();
      if (violations.length > 0) {
        throw new Error(`foreign key check failed for ${table} after the MCP watch rebuild`);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA legacy_alter_table = OFF");
    if (fkWasOn) db.exec("PRAGMA foreign_keys = ON");
  }
}

const CAPABILITY_RULE_CHECK = `
      CHECK(
        (capability = 'direct' AND release_mode IS NULL AND policy_family_id IS NULL) OR
        (capability IN ('notes', 'watches') AND source_mode = 'all' AND source_ids = '[]' AND release_mode IS NULL AND policy_family_id IS NULL) OR
        (capability = 'answer' AND release_mode = 'reviewed' AND policy_family_id IS NOT NULL) OR
        (capability = 'answer' AND release_mode = 'unreviewed' AND policy_family_id IS NULL)
      )`;

/**
 * Widen both capability tables to admit `watches`. Idempotent: a table whose
 * definition already names it is left alone. Also called by fresh-schema setup.
 */
export function addWatchesAccessCapability(db: Db): void {
  for (const [table, key, parent, index] of [
    [
      "access_grant_capabilities",
      "grant_id",
      "access_grants",
      "idx_access_grant_capabilities_policy",
    ],
    [
      "access_level_capabilities",
      "level_id",
      "access_levels",
      "idx_access_level_capabilities_policy",
    ],
  ] as const) {
    const existing = db
      .prepare<[string], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table);
    if (!existing || existing.sql.includes("'watches'")) continue;
    db.exec(`
      CREATE TABLE ${table}_mcp (
        ${key} TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE,
        capability TEXT NOT NULL CHECK(capability IN ('direct', 'answer', 'notes', 'watches')),
        source_mode TEXT NOT NULL CHECK(source_mode IN ('all', 'allowlist', 'denylist')),
        source_ids TEXT NOT NULL,
        release_mode TEXT CHECK(release_mode IN ('reviewed', 'unreviewed')),
        policy_family_id TEXT REFERENCES privacy_policy_families(id),
        PRIMARY KEY(${key}, capability),
        CHECK(json_valid(source_ids) AND json_type(source_ids) = 'array'),
        CHECK((source_mode = 'all' AND source_ids = '[]') OR source_mode <> 'all'),${CAPABILITY_RULE_CHECK}
      );
      INSERT INTO ${table}_mcp (${key}, capability, source_mode, source_ids, release_mode, policy_family_id)
        SELECT ${key}, capability, source_mode, source_ids, release_mode, policy_family_id FROM ${table};
      DROP TABLE ${table};
      ALTER TABLE ${table}_mcp RENAME TO ${table};
      CREATE INDEX IF NOT EXISTS ${index}
        ON ${table}(policy_family_id, capability, release_mode, ${key});
    `);
  }
}

function tableExists(db: Db, table: string): boolean {
  return (
    db
      .prepare<[string], { present: number }>(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table) !== undefined
  );
}

function hasColumn(db: Db, table: string, column: string): boolean {
  return db
    .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .some((row) => row.name === column);
}

/** Indexes and triggers defined on a table, to recreate after a rebuild drops them. */
function dependentSql(db: Db, table: string): string[] {
  return db
    .prepare<[string], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL",
    )
    .all(table)
    .map((row) => row.sql);
}

function rebuildSubscriptionOwners(db: Db): void {
  if (!tableExists(db, "subscriptions")) return;
  if (!hasColumn(db, "subscriptions", "access_grant_id")) {
    const dependents = dependentSql(db, "subscriptions");
    db.exec(`
      CREATE TABLE subscriptions_mcp (${SUBSCRIPTIONS_COLUMNS});
      INSERT INTO subscriptions_mcp (
        id, integration_device_id, access_grant_id, owner_id, workflow_id, client_request_id,
        request_fingerprint, current_revision, status, created_at, updated_at, expires_at,
        revoked_at, revoked_reason
      )
      SELECT
        id, integration_device_id, NULL, owner_id, workflow_id, client_request_id,
        request_fingerprint, current_revision, status, created_at, updated_at, expires_at,
        revoked_at, revoked_reason
      FROM subscriptions;
      DROP TABLE subscriptions;
      ALTER TABLE subscriptions_mcp RENAME TO subscriptions;
    `);
    for (const sql of dependents) db.exec(sql);
  }
  if (!hasColumn(db, "subscription_grants", "access_grant_id")) {
    const dependents = dependentSql(db, "subscription_grants");
    db.exec(`
      CREATE TABLE subscription_grants_mcp (${SUBSCRIPTION_GRANTS_COLUMNS});
      INSERT INTO subscription_grants_mcp (
        id, subscription_id, revision, integration_device_id, access_grant_id, workflow_id,
        approval_id, policy_revision, push_detail, categories_json, disclosure_categories_json,
        created_at, expires_at, revoked_at
      )
      SELECT
        id, subscription_id, revision, integration_device_id, NULL, workflow_id,
        approval_id, policy_revision, push_detail, categories_json, disclosure_categories_json,
        created_at, expires_at, revoked_at
      FROM subscription_grants;
      DROP TABLE subscription_grants;
      ALTER TABLE subscription_grants_mcp RENAME TO subscription_grants;
    `);
    for (const sql of dependents) db.exec(sql);
  }
  createSubscriptionOwnerIndexes(db);
}

/**
 * The owner columns schema setup installs. An install replaying migrations
 * from before access grants existed creates the subscription tables in their
 * device-only shape, because a reference to a table that is not there yet
 * fails every insert; this migration widens them once it runs.
 */
export function subscriptionTableColumns(db: Db): { subscriptions: string; grants: string } {
  return tableExists(db, "access_grants")
    ? { subscriptions: SUBSCRIPTIONS_COLUMNS, grants: SUBSCRIPTION_GRANTS_COLUMNS }
    : { subscriptions: DEVICE_ONLY_SUBSCRIPTIONS_COLUMNS, grants: DEVICE_ONLY_GRANTS_COLUMNS };
}

const DEVICE_ONLY_SUBSCRIPTIONS_COLUMNS = `
      id TEXT PRIMARY KEY,
      integration_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL REFERENCES answer_workflows(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      current_revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending_approval'
        CHECK (status IN (
          'pending_approval', 'active', 'paused', 'denied', 'revoked', 'expired'
        )),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER,
      revoked_at INTEGER,
      revoked_reason TEXT,
      UNIQUE(owner_id, client_request_id)`;

const DEVICE_ONLY_GRANTS_COLUMNS = `
      id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      integration_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES answer_workflows(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL REFERENCES subscription_approvals(id) ON DELETE CASCADE,
      policy_revision TEXT NOT NULL,
      push_detail TEXT NOT NULL DEFAULT 'existence'
        CHECK (push_detail = 'existence'),
      categories_json TEXT NOT NULL DEFAULT '[]',
      disclosure_categories_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      UNIQUE(subscription_id, revision),
      FOREIGN KEY (subscription_id, revision)
        REFERENCES subscription_revisions(subscription_id, revision) ON DELETE CASCADE`;

/**
 * The live `subscriptions` columns. A record is owned by exactly one of a
 * paired agent device or an MCP connection's access grant.
 */
const SUBSCRIPTIONS_COLUMNS = `
      id TEXT PRIMARY KEY,
      integration_device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
      access_grant_id TEXT REFERENCES access_grants(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL REFERENCES answer_workflows(id) ON DELETE CASCADE,
      client_request_id TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      current_revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending_approval'
        CHECK (status IN (
          'pending_approval', 'active', 'paused', 'denied', 'revoked', 'expired'
        )),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER,
      revoked_at INTEGER,
      -- Why the record was revoked, when something other than a person revoked
      -- it. NULL is a person's decision — the operator taking a watch back, or
      -- the integration withdrawing its own — and no repair may overturn one.
      -- A machine revoking as a step of a larger change stamps its own reason,
      -- so a change interrupted between the two steps can be recognised and
      -- finished instead of read as somebody's answer.
      revoked_reason TEXT,
      CHECK ((integration_device_id IS NULL) <> (access_grant_id IS NULL)),
      UNIQUE(owner_id, client_request_id)`;

/** The live `subscription_grants` columns; owned like the record they approve. */
const SUBSCRIPTION_GRANTS_COLUMNS = `
      id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      integration_device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
      access_grant_id TEXT REFERENCES access_grants(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES answer_workflows(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL REFERENCES subscription_approvals(id) ON DELETE CASCADE,
      policy_revision TEXT NOT NULL,
      push_detail TEXT NOT NULL DEFAULT 'existence'
        CHECK (push_detail = 'existence'),
      categories_json TEXT NOT NULL DEFAULT '[]',
      disclosure_categories_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      CHECK ((integration_device_id IS NULL) <> (access_grant_id IS NULL)),
      UNIQUE(subscription_id, revision),
      FOREIGN KEY (subscription_id, revision)
        REFERENCES subscription_revisions(subscription_id, revision) ON DELETE CASCADE`;

/**
 * Indexes over the grant owner. Created only once the column exists, because
 * schema setup runs ahead of this migration on an install that predates it.
 */
export function createSubscriptionOwnerIndexes(db: Db): void {
  if (!hasColumn(db, "subscriptions", "access_grant_id")) return;
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_subscriptions_access_grant
      ON subscriptions(access_grant_id, status) WHERE access_grant_id IS NOT NULL;
  `);
}

/**
 * The MCP Events tables. Idempotent; also called by schema setup.
 *
 * - `mcp_events` is one connection's event log. Its sequence is the cursor
 *   webhook deliveries carry and a resubscribe replays from.
 *   One row per firing of a watch the connection owns; the payload holds
 *   identifiers and the watch's own label, never corpus content.
 * - `mcp_event_subscriptions` is a webhook a client registered with
 *   `events/subscribe`, keyed by the spec's (principal, url, name, arguments).
 * - `mcp_event_deliveries` is the webhook outbox: one row per event (or
 *   control envelope) per subscription, retried until acknowledged or given up.
 */
export function createMcpEventTables(db: Db): void {
  if (!tableExists(db, "subscriptions") || !hasColumn(db, "subscriptions", "access_grant_id"))
    return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      event_name TEXT NOT NULL,
      event_id TEXT NOT NULL UNIQUE,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      firing_id TEXT NOT NULL UNIQUE REFERENCES subscription_firings(id) ON DELETE CASCADE,
      watch_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_events_grant
      ON mcp_events(access_grant_id, sequence);
    CREATE INDEX IF NOT EXISTS idx_mcp_events_created
      ON mcp_events(created_at);
    CREATE INDEX IF NOT EXISTS idx_mcp_events_grant_watch
      ON mcp_events(access_grant_id, watch_id, occurred_at);

    CREATE TABLE IF NOT EXISTS mcp_event_subscriptions (
      id TEXT PRIMARY KEY,
      access_grant_id TEXT NOT NULL REFERENCES access_grants(id) ON DELETE CASCADE,
      principal_id TEXT NOT NULL,
      credential_id TEXT NOT NULL,
      event_name TEXT NOT NULL,
      arguments_json TEXT NOT NULL,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      previous_secret TEXT,
      secret_rotated_at INTEGER,
      dialect TEXT NOT NULL CHECK (dialect IN ('mcp', 'chatgpt')),
      start_sequence INTEGER NOT NULL,
      verified_at INTEGER NOT NULL,
      refresh_before INTEGER,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      last_delivery_at INTEGER,
      last_error TEXT,
      failed_since INTEGER,
      last_failure_at INTEGER,
      suspended_at INTEGER,
      terminated_at INTEGER,
      terminated_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_event_subscriptions_grant
      ON mcp_event_subscriptions(access_grant_id, terminated_at);
    CREATE INDEX IF NOT EXISTS idx_mcp_event_subscriptions_refresh
      ON mcp_event_subscriptions(refresh_before) WHERE terminated_at IS NULL;

    CREATE TABLE IF NOT EXISTS mcp_event_deliveries (
      id TEXT PRIMARY KEY,
      event_subscription_id TEXT NOT NULL
        REFERENCES mcp_event_subscriptions(id) ON DELETE CASCADE,
      event_sequence INTEGER REFERENCES mcp_events(sequence) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('event', 'terminated')),
      webhook_id TEXT NOT NULL,
      control_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'claimed', 'delivered', 'abandoned', 'cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      claim_expires_at INTEGER,
      first_attempt_at INTEGER,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      settled_at INTEGER,
      CHECK ((kind = 'event') = (event_sequence IS NOT NULL)),
      UNIQUE (event_subscription_id, event_sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_event_deliveries_due
      ON mcp_event_deliveries(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_mcp_event_deliveries_subscription
      ON mcp_event_deliveries(event_subscription_id, status, event_sequence);
    CREATE INDEX IF NOT EXISTS idx_mcp_event_deliveries_created
      ON mcp_event_deliveries(created_at, id);
    CREATE INDEX IF NOT EXISTS idx_mcp_event_deliveries_event
      ON mcp_event_deliveries(event_sequence) WHERE event_sequence IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_access_audit_events_watches
      ON access_audit_events(occurred_at, id)
      WHERE event_type = 'mcp-tool-invoked' AND json_extract(detail, '$.capability') = 'watches';
    CREATE INDEX IF NOT EXISTS idx_mcp_event_deliveries_settled
      ON mcp_event_deliveries(settled_at) WHERE settled_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_mcp_event_subscriptions_suspended
      ON mcp_event_subscriptions(suspended_at)
      WHERE suspended_at IS NOT NULL AND terminated_at IS NULL;
  `);
}
