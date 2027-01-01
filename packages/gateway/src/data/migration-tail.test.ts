// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The migration tail, replayed against an install that already holds data.
 *
 * Each migration has its own test, and each builds the tables it transforms.
 * That leaves one thing untested, and it is the thing an operator experiences:
 * the whole tail running in order, through the production open path, over a
 * database with rows in every table it touches. Two of these migrations would
 * have failed exactly there — one on a unique index the fixture omitted, the
 * other on data the previous migration in the same tail had just created.
 *
 * There is no old `runSchemaSetup` to build a historical database from; the
 * setup is always head-shaped. So the fixture goes the other way: open at head,
 * undo precisely what this tail added, wind `user_version` back, plant the rows
 * an older install would hold, and open again through `createDatabase`. What
 * runs then is the real runner over the real migrations.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createDatabase } from "../db.js";
import { FILTER_VALUE_TABLES } from "../access/filter-values.js";
import { createLegacyBriefClaimsTables, createLegacyBriefTables } from "./legacy-brief-tables.js";
import {
  CURSOR_COMPAT_SCHEMA_VERSION,
  LATEST_SCHEMA_VERSION,
  LEGACY_SCHEMA_HEAD,
} from "./migrations.js";
import { retractAliasAssertions } from "./repositories/PersonAliasRepository.js";
import type Database from "better-sqlite3";
import type { Db } from "./types.js";

/** The version before the tail this file replays. */
const BEFORE_TAIL = 171;

/**
 * Every version the tail should record, in order. Derived rather than written
 * out: the claim is that the run is contiguous from {@link BEFORE_TAIL} to the
 * head and skips nothing, which a literal list restates as a number to update
 * rather than as a property to check.
 */
const TAIL_VERSIONS = Array.from(
  { length: LEGACY_SCHEMA_HEAD - BEFORE_TAIL },
  (_, index) => BEFORE_TAIL + 1 + index,
);

/**
 * The versions {@link windBack} knows how to undo.
 *
 * The expectation above is derived from the head, so on its own it would let a
 * newly appended migration pass while this fixture still shaped the database
 * as if that migration had already run — the new step would replay over its
 * own effects, no-op through its idempotence guards, and the test would report
 * an upgrade it never performed. Naming them here is what makes appending a
 * migration without extending `windBack` a failure with a reason.
 *
 * A step that repairs stored data rather than shape has nothing for
 * `windBack` to undo; its input is planted by the test that replays it, and
 * it is named here on the same terms as the rest.
 */
const WOUND_BACK = [
  172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190,
  191, 192, 193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204,
  // 205 indexes and compacts knowledge_changes, which undoKnowledge drops.
  205, 206,
  // 207 compacts knowledge_revision_dependencies, which undoKnowledge drops.
  207,
  // 208 replaces the source-date index, restored by windBack.
  208,
  // 209 rebuilds the note queue, which undoNoteAgent drops.
  209,
  // 210 handoff outbox is dropped with the note queue.
  210,
  // 211 lowers cursor stamps; its input is the sync_state rows a test plants.
  211,
  // 212 recreates the date pending-age index that 203 drops during the replay;
  // an install below the tail had it from migration 100.
  212,
  // 213 adds a column idempotently; the installed schema already carries it.
  213,
  // 214 adds device enrollment columns and the key table, which undoDeviceEnrollment drops.
  214,
  // 215 persists the Lab choices; windBack drops them before replay.
  215,
  // 216 indexes documents by id and type; windBack drops the index.
  216,
  // 217 adds the sign-in id columns and the revoked key table, which undoStickyRevocation drops.
  217,
  // 218 indexes name aliases by their lowercased text; windBack drops the index.
  218,
  // 219 installs source identity markers, policy bindings and trim jobs, dropped by windBack.
  219,
  // 220 stores background cleanup jobs, dropped by windBack.
  220,
  // 221 admits Recordings into lab_features, which windBack drops; its effect
  // on a table from before it is covered in lab.test.ts.
  221,
  // 222 adds device retirement and sync-error attribution, removed by windBack.
  222,
  // 223 creates the host agent grant tables, which undoHostAgentGrants drops.
  223,
  // 224 is a no-op.
  224,
  // 225 rebuilds the host agent grants that undoHostAgentGrants drops, so 223
  // recreates them in the shape 225 relaxes.
  225,
];

/**
 * The keyed migrations that add source versions and filters. `windBack`
 * undoes them with the numbered tail, so the upgrade replays them over an
 * install that never had them.
 */
const SOURCE_FILTER_KEYS = [
  "2026-12-06-source-version-declarations",
  "2026-12-06-source-filter-lists",
  "2026-12-06-source-version",
  "2026-12-06-inventory-full-read",
  "2026-12-06-source-filters",
  "2026-12-06-document-filter-values",
];

let dir: string;
let dbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-mig-tail-"));
  dbPath = join(dir, `omnesis-${randomUUID()}.db`);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface ScopeTailObject {
  type: "table" | "index" | "trigger";
  name: string;
}

/** These namespaces are introduced by the source-scope migration tail. */
function sourceFilterObjects(db: Db): ScopeTailObject[] {
  const tables = (column: string) =>
    ["scope_policy_*", "access_scope_*", "answer_task_scope*"]
      .map((pattern) => `${column} GLOB '${pattern}'`)
      .join(" OR ");
  return db
    .prepare<[], ScopeTailObject>(
      `SELECT type,name FROM sqlite_master
    WHERE (type IN ('table','index') AND (${tables("tbl_name")}))
      OR (type='trigger' AND (name GLOB 'scope_*' OR name GLOB 'access_scope_*'))
    ORDER BY type,name`,
    )
    .all();
}

/** Undo the source filters migration: its tables, and the triggers it put on the access tables. */
function undoSourceFilters(db: Db): void {
  const objects = sourceFilterObjects(db);
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  db.pragma("foreign_keys = OFF");
  try {
    for (const type of ["trigger", "table"] as const)
      for (const object of objects.filter((item) => item.type === type))
        db.exec(`DROP ${type.toUpperCase()} "${object.name.replaceAll('"', '""')}"`);
  } finally {
    if (foreignKeys) db.pragma("foreign_keys = ON");
  }
}

/** Remove additive evidence shape so migration 192 must install it again. */
function undoVocabularyEvidence(db: Db): void {
  for (const table of [
    "transcription_vocabulary_refresh_state",
    "transcription_vocabulary_profiles",
    "transcription_vocabulary_document_profiles",
    "transcription_vocabulary_spellings",
  ])
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  db.exec("DROP INDEX IF EXISTS idx_transcription_vocabulary_ordinary");
  for (const [table, columns] of [
    [
      "transcription_vocabulary_terms",
      ["recent_mass", "evidence_count", "ordinary_document_count", "spelling_count"],
    ],
    [
      "transcription_vocabulary_document_terms",
      ["observed_text", "observed_at", "observed_automated"],
    ],
  ] as const) {
    const existing = db
      .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
      .all();
    for (const column of columns)
      if (existing.some((row) => row.name === column))
        db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

function undoVocabulary(db: Db): void {
  undoVocabularyEvidence(db);
  db.exec("DROP TABLE IF EXISTS transcription_vocabulary_state");
  db.exec("DROP INDEX IF EXISTS idx_documents_vocabulary_pending");
  db.exec("DROP TABLE IF EXISTS transcription_vocabulary_document_terms");
  db.exec("DROP TABLE IF EXISTS transcription_vocabulary_terms");
  const documentColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('documents')")
    .all()
    .map((row) => row.name);
  for (const column of ["vocabulary_processed_at", "vocabulary_revision"]) {
    if (documentColumns.includes(column)) db.exec(`ALTER TABLE documents DROP COLUMN ${column}`);
  }
  const pendingVoiceColumns = db
    .prepare<[], { name: string }>(
      "SELECT name FROM pragma_table_info('voice_note_transcriptions')",
    )
    .all();
  if (pendingVoiceColumns.some((row) => row.name === "allow_vocabulary"))
    db.exec("ALTER TABLE voice_note_transcriptions DROP COLUMN allow_vocabulary");
}

/** Undo migration 206: no agent host bindings and no host agent grants. */
/**
 * Undo the keyed MCP watch events migration: subscriptions owned by devices
 * only, no MCP Events tables, no watches option on Answer rules, and the key
 * unrecorded so the upgrade applies it again.
 */
function undoMcpWatchEvents(db: Db): void {
  db.exec(`
    DROP TABLE IF EXISTS mcp_event_deliveries;
    DROP TABLE IF EXISTS mcp_event_subscriptions;
    DROP TABLE IF EXISTS mcp_events;
    DROP INDEX IF EXISTS idx_access_audit_events_watches;
    DROP INDEX IF EXISTS idx_subscriptions_access_grant;
  `);
  for (const table of ["access_grant_capabilities", "access_level_capabilities"]) {
    db.exec(`ALTER TABLE ${table} DROP COLUMN watches`);
  }
  const fkWasOn =
    (db.prepare<[], { foreign_keys: number }>("PRAGMA foreign_keys").get()?.foreign_keys ?? 0) ===
    1;
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("PRAGMA legacy_alter_table = ON");
  for (const table of ["subscriptions", "subscription_grants"]) {
    const { sql } = db
      .prepare<[string], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table)!;
    const dependents = db
      .prepare<[string], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL",
      )
      .all(table)
      .map((row) => row.sql);
    const deviceOnly = sql
      .split("\n")
      .filter((line) => !line.includes("access_grant_id"))
      .join("\n")
      .replace(
        "integration_device_id TEXT REFERENCES",
        "integration_device_id TEXT NOT NULL REFERENCES",
      )
      .replace(`CREATE TABLE ${table} (`, `CREATE TABLE ${table}_wound (`)
      .replace(`CREATE TABLE "${table}" (`, `CREATE TABLE ${table}_wound (`);
    const columns = db
      .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((row) => row.name)
      .filter((name) => name !== "access_grant_id")
      .join(", ");
    db.exec(deviceOnly);
    db.exec(`INSERT INTO ${table}_wound (${columns}) SELECT ${columns} FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}_wound RENAME TO ${table}`);
    for (const dependent of dependents) db.exec(dependent);
  }
  db.exec("PRAGMA legacy_alter_table = OFF");
  if (fkWasOn) db.exec("PRAGMA foreign_keys = ON");
  db.exec("DELETE FROM applied_migrations WHERE key = '2026-12-02-mcp-watch-events'");
}

function undoHostAgentGrants(db: Db): void {
  db.exec("DROP TABLE IF EXISTS access_host_agent_grants");
  db.exec("DROP TABLE IF EXISTS access_host_identity_bindings");
}

/** Undo migration 204: no interest ledger and no thumbs on brief items. */
function undoInterest(db: Db): void {
  db.exec("DROP TABLE IF EXISTS interest_signals");
  db.exec("DROP TABLE IF EXISTS interest_brief_reactions");
}

/** Undo migration 201: every decision-ledger row names a run and a document. */
function undoDecisionAnchors(db: Db): void {
  const columns = `id, run_id, document_id, subject_document_id, purpose, lane, rubric_version,
    content_hash, requested_model_id, model_id, score, threshold, verdict, error, reused_from,
    record_id, enforced, latency_ms, input_tokens, created_at, request_json, response_json`;
  db.exec(`CREATE TABLE cognition_decisions_wound (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    subject_document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL, lane TEXT NOT NULL, rubric_version TEXT NOT NULL, content_hash TEXT,
    requested_model_id TEXT NOT NULL, model_id TEXT, score REAL, threshold REAL NOT NULL,
    verdict TEXT NOT NULL, error TEXT, reused_from TEXT, record_id TEXT,
    enforced INTEGER NOT NULL DEFAULT 1, latency_ms INTEGER, input_tokens INTEGER,
    created_at INTEGER NOT NULL, request_json TEXT, response_json TEXT
  )`);
  db.exec(`INSERT INTO cognition_decisions_wound (${columns}) SELECT ${columns}
    FROM cognition_decisions
    WHERE run_id IS NOT NULL AND document_id IS NOT NULL AND subject_document_id IS NOT NULL`);
  db.exec("DROP TABLE cognition_decisions");
  db.exec("ALTER TABLE cognition_decisions_wound RENAME TO cognition_decisions");
}

/** Undo migration 200: no ignored suggestions, and notes name no task. */
function undoTaskSuggestions(db: Db): void {
  db.exec("DROP INDEX IF EXISTS knowledge_active_deadlines");
  db.exec("DROP INDEX IF EXISTS knowledge_active_plans");
  for (const [table, column] of [
    ["open_loops", "ignored"],
    ["note_entries", "task_id"],
  ] as const) {
    const present = db
      .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .some((row) => row.name === column);
    if (present) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

/** Undo migration 199: the note agent's queue did not exist yet. */
function undoNoteAgent(db: Db): void {
  db.exec("DROP TABLE IF EXISTS note_agent_handoffs");
  db.exec("DROP TABLE IF EXISTS note_agent_runs");
  db.exec("DROP TABLE IF EXISTS note_agent_meta");
}

/** Undo migration 198: open loops without the task fields. */
function undoTaskFields(db: Db): void {
  db.exec("DROP INDEX IF EXISTS idx_open_loops_owned_schedule");
  db.exec("DROP INDEX IF EXISTS idx_open_loops_suggested");
  const loopColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('open_loops')")
    .all()
    .map((row) => row.name);
  for (const column of [
    "origin",
    "accepted",
    "scheduled_for",
    "proposed_change_json",
    "completion_note",
    "resolved_at",
  ])
    if (loopColumns.includes(column)) db.exec(`ALTER TABLE open_loops DROP COLUMN ${column}`);
  const ledgerColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('open_loop_ledger')")
    .all()
    .map((row) => row.name);
  if (ledgerColumns.includes("event_json"))
    db.exec("ALTER TABLE open_loop_ledger DROP COLUMN event_json");
}

/**
 * Undo migration 197: the brief tables in the shape migrations 33, 43, 58
 * and 89 left them. The knowledge tables are removed wholesale by
 * {@link undoKnowledge}, so their kind constraint needs no inverse here.
 */
function undoObservations(db: Db): void {
  createLegacyBriefTables(db);
  createLegacyBriefClaimsTables(db);
  const briefColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('briefs')")
    .all()
    .map((row) => row.name);
  if (!briefColumns.includes("thread_conversation_id"))
    db.exec("ALTER TABLE briefs ADD COLUMN thread_conversation_id TEXT");
  if (!briefColumns.includes("read_at")) db.exec("ALTER TABLE briefs ADD COLUMN read_at INTEGER");
}

function undoKnowledge(db: Db): void {
  const fkWasOn =
    db.prepare<[], { foreign_keys: number }>("PRAGMA foreign_keys").get()?.foreign_keys === 1;
  db.exec("PRAGMA foreign_keys=OFF");
  for (const type of ["trigger", "table"] as const) {
    const rows = db
      .prepare<[string], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type=? AND (name GLOB 'knowledge_*' OR name GLOB 'mutable_list_knowledge_*' OR name GLOB 'temporal_epoch_*')",
      )
      .all(type);
    for (const { name } of rows)
      db.exec(`DROP ${type.toUpperCase()} "${name.replaceAll('"', '""')}"`);
  }
  if (fkWasOn) db.exec("PRAGMA foreign_keys=ON");
}

/**
 * Undo what the tail added, so the database is shaped as an install that
 * stopped at {@link BEFORE_TAIL}.
 *
 * Written as the inverse of each `up`, and deliberately not as a hand-built
 * historical schema: the parts of the database this tail does not touch stay
 * exactly as the product creates them, so a row planted below is a row the
 * real code would have written.
 */
/** Undo migration 214: the enrollment columns and their index. */
function undoDeviceEnrollment(db: Db): void {
  db.exec("DROP INDEX IF EXISTS idx_devices_enrollment_public_key");
  const added: Record<string, string[]> = {
    devices: ["enrollment_public_key", "enrollment_method", "enrollment_sign_in", "enrolled_at"],
    device_pairings: ["enrollment_public_key", "enrollment_method", "enrollment_sign_in"],
    tokens: ["rotated_from"],
  };
  for (const [table, columns] of Object.entries(added)) {
    const present = new Set(
      db
        .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
        .all()
        .map((row) => row.name),
    );
    for (const column of columns)
      if (present.has(column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

/** Undo migration 217: the sign-in id columns and the revoked key table. */
function undoStickyRevocation(db: Db): void {
  db.exec("DROP TABLE revoked_device_keys");
  db.exec("ALTER TABLE devices DROP COLUMN enrollment_sign_in_id");
  db.exec("ALTER TABLE device_pairings DROP COLUMN enrollment_sign_in_id");
}

/** Undo the source version and full-read migrations: the source version columns, their running counts, the queue and the full-read time. */
function undoSourceVersion(db: Db): void {
  db.exec("DROP TABLE IF EXISTS document_filter_index_queue");
  for (const trigger of ["insert", "delete", "move"])
    db.exec(`DROP TRIGGER IF EXISTS source_version_counts_${trigger}`);
  db.exec("DROP TABLE IF EXISTS source_version_counts");
  for (const [table, column] of [
    ["documents", "source_version"],
    ["sync_state", "source_version"],
    ["source_inventories", "min_source_version"],
    ["source_inventories", "full_read_at"],
  ] as const) {
    const present = db
      .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .some((row) => row.name === column);
    if (present) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

/** Undo the document filter values migration: the filter rows of every record, their counts, queue and triggers. */
function undoFilterValues(db: Db): void {
  for (const { name } of db
    .prepare<[], { name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'trigger'
          AND (name LIKE 'document_filter_value%' OR name LIKE 'document_filter_record%')`,
    )
    .all()) {
    db.exec(`DROP TRIGGER "${name}"`);
  }
  for (const table of FILTER_VALUE_TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
}

function windBack(db: Db): void {
  undoFilterValues(db);
  undoSourceFilters(db);
  undoSourceVersion(db);
  db.exec("DROP TABLE source_filter_item_members");
  db.exec("DROP TABLE source_filter_items");
  db.exec("DROP TABLE source_filter_lists");
  db.exec("ALTER TABLE source_document_profiles DROP COLUMN output_revision");
  db.exec(
    `DELETE FROM applied_migrations WHERE key IN (${SOURCE_FILTER_KEYS.map((key) => `'${key}'`).join(", ")})`,
  );
  undoMcpWatchEvents(db);
  undoHostAgentGrants(db);
  db.exec("DROP TABLE source_device_archives");
  db.exec("DROP TABLE forgotten_devices");
  db.exec("ALTER TABLE sync_state DROP COLUMN last_error_device_id");
  db.exec("DROP TABLE storage_cleanup_jobs");
  db.exec("DROP TABLE storage_trim_job_cascades");
  db.exec("DROP TABLE storage_trim_jobs");
  db.exec("DROP TABLE storage_retention_bindings");
  db.exec("DROP TRIGGER storage_source_incarnation_insert");
  db.exec("DROP TABLE storage_source_incarnations");
  db.exec("DROP INDEX idx_person_aliases_name_lower");
  undoStickyRevocation(db);
  db.exec("DROP INDEX idx_documents_id_document_type");
  db.exec("DROP TABLE lab_features");
  undoDeviceEnrollment(db);
  db.exec("ALTER TABLE agent_messages DROP COLUMN author_json");
  undoInterest(db);
  undoDecisionAnchors(db);
  undoTaskSuggestions(db);
  undoNoteAgent(db);
  undoTaskFields(db);
  undoObservations(db);
  undoKnowledge(db);
  undoVocabulary(db);
  // `sources.account` is created by the head schema as well as by the
  // migration, so leaving it in place is not neutral: the migration reads the
  // column, returns early, and the tail silently covers one fewer step.
  const sourceColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('sources')")
    .all();
  if (sourceColumns.some((row) => row.name === "account"))
    db.exec("ALTER TABLE sources DROP COLUMN account");
  db.exec("DROP TABLE IF EXISTS person_alias_assertions");
  db.exec("DROP TABLE IF EXISTS source_family_meta");
  db.exec("DROP TABLE IF EXISTS source_wire_contracts");
  db.exec("DROP TABLE IF EXISTS pending_source_page_observations");
  db.exec("DROP TABLE IF EXISTS pending_source_pages");
  db.exec("DROP TABLE IF EXISTS source_sync_issues");
  db.exec("DROP INDEX IF EXISTS idx_documents_provider_source_stream_partition");
  const hasPartition = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('documents')")
    .all()
    .some((row) => row.name === "partition_key");
  if (hasPartition) db.exec("ALTER TABLE documents DROP COLUMN partition_key");
  const hasAccessLevel = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('devices')")
    .all()
    .some((row) => row.name === "access_level_id");
  if (hasAccessLevel) db.exec("ALTER TABLE devices DROP COLUMN access_level_id");
  const pairingsHaveAccessLevel = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('device_pairings')")
    .all()
    .some((row) => row.name === "access_level_id");
  if (pairingsHaveAccessLevel) db.exec("ALTER TABLE device_pairings DROP COLUMN access_level_id");
  const noteColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('note_entries')")
    .all()
    .map((row) => row.name);
  for (const column of ["page_context", "transcribed_at"]) {
    if (noteColumns.includes(column)) db.exec(`ALTER TABLE note_entries DROP COLUMN ${column}`);
  }
  const credentialColumns = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('principal_credentials')")
    .all()
    .map((row) => row.name);
  for (const column of ["approved_audience", "approved_scope"]) {
    if (credentialColumns.includes(column)) {
      db.exec(`ALTER TABLE principal_credentials DROP COLUMN ${column}`);
    }
  }
  const oauthClientsHaveJwks = db
    .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('oauth_clients')")
    .all()
    .some((row) => row.name === "jwks_uri");
  if (oauthClientsHaveJwks) {
    // Migration 182 rebuilt `oauth_clients` to admit private_key_jwt clients;
    // rebuild it back to the shape migration 154 left, under the same pragmas.
    const fkWasOn =
      (db.prepare<[], { foreign_keys: number }>("PRAGMA foreign_keys").get()?.foreign_keys ?? 0) ===
      1;
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("PRAGMA legacy_alter_table = ON");
    db.exec(`
      CREATE TABLE oauth_clients_before_tail (
        client_id TEXT PRIMARY KEY,
        client_name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        grant_types TEXT NOT NULL,
        response_types TEXT NOT NULL,
        token_endpoint_auth_method TEXT NOT NULL
          CHECK (token_endpoint_auth_method IN ('none', 'client_secret_basic')),
        client_secret_hash TEXT,
        client_uri TEXT,
        created_at INTEGER NOT NULL,
        CHECK (json_valid(redirect_uris) AND json_type(redirect_uris) = 'array'),
        CHECK (json_valid(grant_types) AND json_type(grant_types) = 'array'),
        CHECK (json_valid(response_types) AND json_type(response_types) = 'array'),
        CHECK (
          (token_endpoint_auth_method = 'none' AND client_secret_hash IS NULL) OR
          (token_endpoint_auth_method = 'client_secret_basic' AND client_secret_hash IS NOT NULL)
        )
      );
      DROP TABLE oauth_clients;
      ALTER TABLE oauth_clients_before_tail RENAME TO oauth_clients;
      CREATE INDEX idx_oauth_clients_created ON oauth_clients(created_at, client_id);
    `);
    db.exec("PRAGMA legacy_alter_table = OFF");
    if (fkWasOn) db.exec("PRAGMA foreign_keys = ON");
  }
  for (const [table, column] of [
    ["answer_approvals", "candidate_citations_json"],
    ["answer_releases", "citations_json"],
  ] as const) {
    const has = db
      .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .some((row) => row.name === column);
    if (has) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  db.exec("DROP INDEX IF EXISTS idx_document_extracted_dates_mention_start");
  db.exec("DROP INDEX IF EXISTS idx_document_extracted_dates_mention_range");
  db.exec("DROP INDEX IF EXISTS idx_document_extracted_dates_mention_thread");
  db.exec("DROP TABLE IF EXISTS date_mention_judgements");
  db.exec("DROP INDEX IF EXISTS idx_documents_source_external_id");
  // An install before 208 orders a source's documents by date without their revision.
  db.exec("DROP INDEX IF EXISTS idx_documents_source_created_revision");
  db.exec(
    "CREATE INDEX idx_documents_source_id_created_at ON documents(source_id, source_created_at)",
  );
  const dateColumns = db
    .prepare<[], { name: string }>(
      "SELECT name FROM pragma_table_xinfo('document_extracted_dates')",
    )
    .all()
    .map((row) => row.name);
  for (const column of ["mention_start_day", "mention_end_day", "mention_deadline", "thread_key"]) {
    if (dateColumns.includes(column)) {
      db.exec(`ALTER TABLE document_extracted_dates DROP COLUMN ${column}`);
    }
  }
  db.exec(`DELETE FROM schema_migrations WHERE version > ${BEFORE_TAIL}`);
  db.exec(`PRAGMA user_version = ${BEFORE_TAIL}`);
}

/** Open at head, wind back, plant rows, and hand back the closed path. */
function seedOlderInstall(plant: (db: Db) => void): void {
  const db = createDatabase(dbPath) as unknown as Db;
  try {
    windBack(db);
    plant(db);
  } finally {
    (db as unknown as Database.Database).close();
  }
}

/** The upgrade an operator's next start performs. */
function upgrade(): Db {
  return createDatabase(dbPath) as unknown as Db;
}

function person(db: Db, id: string, name: string): void {
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, first_seen, last_seen, created_at, updated_at)
     VALUES (?, ?, 'whatsapp-messages:+15550100', '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run(id, name);
}

function device(db: Db, id: string, name: string): void {
  db.prepare(
    "INSERT INTO devices (id, name, kind, paired_at) VALUES (?, ?, 'collector', 1700000000000)",
  ).run(id, name);
}

/** A registered source, whose timestamps are planted exactly as given. */
function source(
  db: Db,
  id: string,
  deviceId: string,
  createdAt: number | string,
  updatedAt: number | string,
): void {
  db.prepare(
    `INSERT INTO sources (id, type, account_id, device_id, config, enabled, created_at, updated_at)
     VALUES (?, 'example-source', 'local', ?, '{}', 1, ?, ?)`,
  ).run(id, deviceId, createdAt, updatedAt);
}

function alias(db: Db, id: string, personId: string, type: string, value: string, source: string) {
  db.prepare(
    `INSERT INTO person_aliases (id, person_id, alias, alias_type, source_id, created_at)
     VALUES (?, ?, ?, ?, ?, '2026-01-01')`,
  ).run(id, personId, value, type, source);
}

describe("vocabulary migration after the released schema", () => {
  test("adds evidence to schema 191 while preserving retained hints and replay keys", () => {
    const old = upgrade();
    try {
      undoKnowledge(old);
      undoVocabularyEvidence(old);
      old.exec("DELETE FROM schema_migrations WHERE version > 191; PRAGMA user_version = 191");
      old.exec(`INSERT INTO transcription_vocabulary_terms VALUES
        ('global','','quorvex','Quorvex',3,2,2,'2026-01-01')`);
      old.exec(`INSERT INTO transcription_vocabulary_document_terms VALUES
        ('fictional-document','global','','quorvex')`);
    } finally {
      old.close();
    }
    const db = upgrade();
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION,
      });
      expect(
        db
          .prepare(
            "SELECT text,document_count,evidence_count,ordinary_document_count,spelling_count,recent_mass FROM transcription_vocabulary_terms WHERE term='quorvex'",
          )
          .get(),
      ).toEqual({
        text: "Quorvex",
        document_count: 3,
        evidence_count: 0,
        ordinary_document_count: 0,
        spelling_count: 0,
        recent_mass: 0,
      });
      expect(
        db
          .prepare(
            "SELECT document_id,observed_text,observed_at,observed_automated FROM transcription_vocabulary_document_terms",
          )
          .get(),
      ).toEqual({
        document_id: "fictional-document",
        observed_text: null,
        observed_at: null,
        observed_automated: null,
      });
      expect(
        db.prepare("SELECT version,cursor,done FROM transcription_vocabulary_refresh_state").get(),
      ).toEqual({ version: 1, cursor: "", done: 0 });
      for (const table of [
        "transcription_vocabulary_profiles",
        "transcription_vocabulary_document_profiles",
        "transcription_vocabulary_spellings",
      ])
        expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  test("upgrades schema 188 without vocabulary tables to the head schema", () => {
    const old = upgrade();
    try {
      undoKnowledge(old);
      undoVocabulary(old);
      old.exec("DELETE FROM schema_migrations WHERE version > 188");
      old.exec("PRAGMA user_version = 188");
    } finally {
      (old as unknown as Database.Database).close();
    }
    const db = upgrade();
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION,
      });
      expect(db.prepare("SELECT version FROM schema_migrations WHERE version = 189").get()).toEqual(
        { version: 189 },
      );
      expect(db.prepare("SELECT name FROM pragma_table_info('documents')").all()).toEqual(
        expect.arrayContaining([
          { name: "vocabulary_processed_at" },
          { name: "vocabulary_revision" },
        ]),
      );
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name = 'idx_documents_source_external_id'")
          .get(),
      ).toEqual({ name: "idx_documents_source_external_id" });
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("upgrades released vocabulary schema without clearing old hints at boot", () => {
    const old = upgrade();
    try {
      undoVocabularyEvidence(old);
      old.exec("DROP TABLE transcription_vocabulary_state");
      undoKnowledge(old);
      old.exec("DELETE FROM schema_migrations WHERE version > 189");
      old.exec("PRAGMA user_version = 189");
      old.exec(`INSERT INTO transcription_vocabulary_terms VALUES
        ('global', '', 'legacyword', 'Legacyword', 3, 1, 2, '2026-01-01')`);
    } finally {
      old.close();
    }
    const db = upgrade();
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION,
      });
      expect(
        db
          .prepare("SELECT algorithm_version,generation,phase FROM transcription_vocabulary_state")
          .get(),
      ).toEqual({ algorithm_version: 1, generation: 1, phase: "ready" });
      expect(db.prepare("SELECT term FROM transcription_vocabulary_terms").all()).toContainEqual({
        term: "legacyword",
      });
    } finally {
      db.close();
    }
  });

  test("preserves materialized vocabulary when replaying over an existing schema 187 layout", () => {
    const old = upgrade();
    try {
      undoVocabularyEvidence(old);
      undoKnowledge(old);
      old.exec("DELETE FROM schema_migrations WHERE version > 187");
      old.exec(
        "UPDATE schema_migrations SET description = 'materialize contextual transcription vocabulary' WHERE version = 187",
      );
      old.exec("PRAGMA user_version = 187");
      old.exec("DROP INDEX idx_documents_source_external_id");
      old.exec(`INSERT INTO transcription_vocabulary_terms VALUES
        ('global', '', 'zuvrento', 'Zuvrento', 3, 1, 2, '2026-01-01')`);
      old.exec(`INSERT INTO transcription_vocabulary_document_terms VALUES
        ('fixture-document', 'global', '', 'zuvrento')`);
    } finally {
      (old as unknown as Database.Database).close();
    }
    const db = upgrade();
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION,
      });
      expect(
        db
          .prepare(
            "SELECT text, document_count FROM transcription_vocabulary_terms WHERE term = 'zuvrento'",
          )
          .get(),
      ).toEqual({ text: "Zuvrento", document_count: 3 });
      expect(
        db
          .prepare(
            "SELECT document_id FROM transcription_vocabulary_document_terms WHERE term = 'zuvrento'",
          )
          .get(),
      ).toEqual({ document_id: "fixture-document" });
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name = 'idx_documents_source_external_id'")
          .get(),
      ).toEqual({ name: "idx_documents_source_external_id" });
    } finally {
      (db as unknown as Database.Database).close();
    }
  });
});

describe("an install several versions behind, upgrading", () => {
  test("the fixture still undoes the whole tail it replays", () => {
    // Not a property of the product: a guard on this file. Every assertion
    // below is only as good as the database `windBack` hands the runner.
    expect(WOUND_BACK).toEqual(TAIL_VERSIONS);
  });

  test("the source filter migration recreates its entire schema instead of replaying over it", () => {
    const head = createDatabase(dbPath) as unknown as Db;
    const expected = sourceFilterObjects(head);
    try {
      expect(expected).toEqual(
        expect.arrayContaining([
          { type: "table", name: "access_scope_capabilities" },
          { type: "table", name: "access_scope_policy_sources" },
          { type: "table", name: "access_scope_legacy_denials" },
          { type: "table", name: "scope_policy_mutation_context" },
          { type: "table", name: "answer_task_scope" },
          { type: "table", name: "answer_task_scope_documents" },
        ]),
      );
      // The triggers on the access tables come with the first saved filter.
      expect(expected).not.toContainEqual({ type: "trigger", name: "scope_legacy_level_insert" });
      windBack(head);
      expect(sourceFilterObjects(head)).toEqual([]);
    } finally {
      (head as unknown as Database.Database).close();
    }
    const upgraded = upgrade();
    try {
      expect(sourceFilterObjects(upgraded)).toEqual(expected);
      expect(
        upgraded.prepare("SELECT name FROM pragma_table_info('answer_task_scope')").all(),
      ).toEqual([{ name: "task_id" }, { name: "authorization" }, { name: "complete" }]);
    } finally {
      (upgraded as unknown as Database.Database).close();
    }
  });

  test("the tail runs in order and lands on the head version", () => {
    seedOlderInstall((old) => {
      expect(sourceFilterObjects(old)).toEqual([]);
      expect(old.prepare("SELECT name FROM pragma_table_info('sync_state')").all()).not.toEqual(
        expect.arrayContaining([{ name: "last_error_device_id" }]),
      );
      expect(
        old
          .prepare(
            "SELECT name FROM sqlite_master WHERE name IN ('forgotten_devices', 'source_device_archives')",
          )
          .all(),
      ).toEqual([]);
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name='storage_cleanup_jobs'").get(),
      ).toBeUndefined();
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name='knowledge_nodes'").get(),
      ).toBeUndefined();
      expect(old.prepare("SELECT name FROM pragma_table_info('documents')").all()).not.toEqual(
        expect.arrayContaining([{ name: "vocabulary_processed_at" }]),
      );
      expect(
        old.prepare("SELECT name FROM pragma_table_info('voice_note_transcriptions')").all(),
      ).not.toEqual(expect.arrayContaining([{ name: "allow_vocabulary" }]));
      expect(
        old
          .prepare("SELECT 1 FROM sqlite_master WHERE name='idx_documents_source_created_revision'")
          .get(),
      ).toBeUndefined();
    });
    const db = upgrade();
    try {
      expect(
        (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      ).toBe(LATEST_SCHEMA_VERSION);
      const recorded = db
        .prepare<[], { version: number }>(
          `SELECT version FROM schema_migrations WHERE version > ${BEFORE_TAIL} ORDER BY version`,
        )
        .all()
        .map((row) => row.version);
      expect(recorded).toEqual(TAIL_VERSIONS);
      expect(db.prepare("SELECT name FROM pragma_table_info('sync_state')").all()).toEqual(
        expect.arrayContaining([{ name: "last_error_device_id" }]),
      );
      for (const table of ["forgotten_devices", "source_device_archives"]) {
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
      }
      expect(db.prepare("SELECT COUNT(*) AS n FROM storage_cleanup_jobs").get()).toEqual({ n: 0 });
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='storage_cleanup_jobs' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "idx_storage_cleanup_active_target" },
        { name: "idx_storage_cleanup_recent" },
      ]);
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name='knowledge_nodes'").get(),
      ).toEqual({ name: "knowledge_nodes" });
      expect(db.prepare("SELECT name FROM pragma_table_info('knowledge_claims')").all()).toEqual(
        expect.arrayContaining([
          { name: "witness_refs_json" },
          { name: "attribution" },
          { name: "modality" },
          { name: "epistemic_status" },
        ]),
      );
      expect(db.prepare("SELECT name FROM pragma_table_info('documents')").all()).toEqual(
        expect.arrayContaining([
          { name: "vocabulary_processed_at" },
          { name: "vocabulary_revision" },
        ]),
      );
      expect(
        db
          .prepare(
            "SELECT name,dflt_value FROM pragma_table_info('voice_note_transcriptions') WHERE name='allow_vocabulary'",
          )
          .get(),
      ).toEqual({ name: "allow_vocabulary", dflt_value: "0" });
      for (const name of [
        "source_inventories",
        "source_inventory_documents",
        "knowledge_claim_outcomes",
        "transcription_vocabulary_terms",
        "transcription_vocabulary_document_terms",
        "idx_documents_vocabulary_pending",
      ]) {
        expect(db.prepare("SELECT name FROM sqlite_master WHERE name=?").get(name)).toEqual({
          name,
        });
      }
      expect(
        db
          .prepare(
            "SELECT wr FROM pragma_table_list WHERE name='transcription_vocabulary_document_terms'",
          )
          .get(),
      ).toEqual({ wr: 1 });
      // Recording a version and doing its work are different facts. This one
      // is the tail's cheapest step and the easiest to leave unexercised: the
      // head schema creates the same column, so a fixture that does not undo
      // it lets the migration return early and still be recorded.
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('sources')")
          .all()
          .map((row) => row.name),
      ).toContain("account");
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('devices')")
          .all()
          .map((row) => row.name),
      ).toContain("access_level_id");
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_info('principal_credentials')",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(expect.arrayContaining(["approved_audience", "approved_scope"]));
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('note_entries')")
          .all()
          .map((row) => row.name),
      ).toEqual(expect.arrayContaining(["transcribed_at", "page_context"]));
      for (const [table, column] of [
        ["answer_approvals", "candidate_citations_json"],
        ["answer_releases", "citations_json"],
      ]) {
        expect(
          db
            .prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}')`)
            .all()
            .map((row) => row.name),
        ).toContain(column);
      }
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_table_xinfo('document_extracted_dates')",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(
        expect.arrayContaining([
          "mention_start_day",
          "mention_end_day",
          "mention_deadline",
          "thread_key",
        ]),
      );
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'date_mention_judgements'",
          )
          .get(),
      ).toBeDefined();
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_documents_source_external_id'",
          )
          .get(),
      ).toBeDefined();
      // The date index gains the revision, and the narrower one it replaces is gone.
      expect(
        db
          .prepare<[], { name: string }>(
            "SELECT name FROM pragma_index_info('idx_documents_source_created_revision') ORDER BY seqno",
          )
          .all()
          .map((row) => row.name),
      ).toEqual(["source_id", "source_created_at", "id", "content_hash"]);
      expect(
        db
          .prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_documents_source_id_created_at'")
          .get(),
      ).toBeUndefined();
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("existing notes survive the page-context migration without gaining an attachment", () => {
    seedOlderInstall((db) => {
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('note_entries')")
          .all()
          .map((row) => row.name),
      ).not.toContain("page_context");
      db.prepare(
        `INSERT INTO note_entries (id, day, captured_at, updated_at, text) VALUES ('older-note', '2026-01-01', '2026-01-01T09:00:00.000Z', '2026-01-01T09:00:00.000Z', 'Compare the examples.')`,
      ).run();
    });
    const db = upgrade();
    try {
      expect(
        db.prepare("SELECT text, page_context FROM note_entries WHERE id = 'older-note'").get(),
      ).toEqual({ text: "Compare the examples.", page_context: null });
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("briefs are retired and older loops become Brain suggestions awaiting acceptance", () => {
    seedOlderInstall((db) => {
      db.prepare(
        `INSERT INTO briefs (id, created_by_run, kind, title, confidence, urgency, created_at, updated_at)
         VALUES ('older-brief', 'run-older', 'update', 'Plan the workshop', 0.8, 0.4, 1000, 1000)`,
      ).run();
      db.prepare(
        "INSERT INTO brief_citations (brief_id, position, doc_id) VALUES ('older-brief', 0, 'doc-older')",
      ).run();
      db.prepare(
        `INSERT INTO open_loops (id, created_by_run, confidence, importance, title, created_at, last_update)
         VALUES ('older-loop', 'run-older', 0.7, 0.5, 'Book the workshop room', 1000, 1000)`,
      ).run();
    });
    const db = upgrade();
    try {
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('briefs', 'brief_citations', 'brief_related_loops', 'brief_claims')",
          )
          .all(),
      ).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT title, origin, accepted, ignored FROM open_loops WHERE id = 'older-loop'",
          )
          .get(),
      ).toEqual({ title: "Book the workshop room", origin: "brain", accepted: 0, ignored: 0 });
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE name = 'note_agent_runs'").get(),
      ).toEqual({ name: "note_agent_runs" });
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("every stored identifier gains an assertion from the source that saw it", () => {
    seedOlderInstall((db) => {
      person(db, "p-1", "maya-reeves");
      alias(db, "a-1", "p-1", "email", "maya@example.org", "gmail:me@example.org");
      alias(db, "a-2", "p-1", "phone", "+15550100142", "apple-contacts:local");
    });

    const db = upgrade();
    try {
      expect(
        db
          .prepare<[], { alias_id: string; source_id: string }>(
            "SELECT alias_id, source_id FROM person_alias_assertions ORDER BY alias_id",
          )
          .all(),
      ).toEqual([
        { alias_id: "a-1", source_id: "gmail:me@example.org" },
        { alias_id: "a-2", source_id: "apple-contacts:local" },
      ]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("removing the first asserter preserves identifiers still used by installed documents", () => {
    seedOlderInstall((db) => {
      person(db, "p-shared", "Shared fixture person");
      alias(db, "a-shared", "p-shared", "email", "maya@example.org", "example-contacts:local");
      db.prepare(
        `INSERT INTO documents
        (id, provider_id, source_id, external_id, title, content, content_hash, metadata,
         source_created_at, source_updated_at, ingested_at, updated_at)
        VALUES ('d-shared', 'example', 'example-mail:local', 'message-1', 'Example', 'Body',
                'hash', '{}', '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
      ).run();
      db.prepare(
        "INSERT INTO document_people (document_id, person_id, role) VALUES ('d-shared', 'p-shared', 'sender')",
      ).run();
    });
    const db = upgrade();
    try {
      retractAliasAssertions(db as unknown as Database.Database, "example-contacts:local");
      expect(db.prepare("SELECT alias FROM person_aliases WHERE id = 'a-shared'").get()).toEqual({
        alias: "maya@example.org",
      });
      expect(
        db
          .prepare("SELECT source_id FROM person_alias_assertions WHERE alias_id = 'a-shared'")
          .all(),
      ).toEqual([{ source_id: "example-mail:local" }]);
      expect(
        db.prepare("SELECT person_id FROM document_people WHERE document_id = 'd-shared'").get(),
      ).toEqual({ person_id: "p-shared" });
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("a person holding both spellings of one identifier opens rather than failing", () => {
    // The collector updates before the gateway, so the prefixed twin is
    // already stored when the rewrite runs. Colliding on the unique index
    // here does not fail one migration — it fails the open, on every start,
    // for good.
    seedOlderInstall((db) => {
      person(db, "p-2", "jamie-lopez");
      alias(db, "a-bare", "p-2", "lid", "441234567890", "whatsapp-messages:+15550100");
      alias(db, "a-pref", "p-2", "lid", "whatsapp:441234567890", "whatsapp-messages:+15550100");
    });

    const db = upgrade();
    try {
      expect(
        db
          .prepare<[], { alias: string }>(
            "SELECT alias FROM person_aliases WHERE person_id = 'p-2' AND alias_type = 'lid'",
          )
          .all()
          .map((row) => row.alias),
      ).toEqual(["whatsapp:441234567890"]);
      // And the surviving row carries the assertion migration 173 wrote for
      // each of them a moment earlier, folded rather than dropped.
      expect(
        db
          .prepare<[], { n: number }>(
            "SELECT COUNT(*) AS n FROM person_alias_assertions a JOIN person_aliases al ON al.id = a.alias_id WHERE al.person_id = 'p-2'",
          )
          .get()!.n,
      ).toBe(1);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("stored documents land in the unnamed partition, which a whole-source snapshot claims", () => {
    seedOlderInstall((db) => {
      db.prepare(
        `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash, metadata, source_created_at, source_updated_at, ingested_at, updated_at)
         VALUES ('d-1', 'apple', 'apple-contacts:local', 'uuid-1', 'A contact', 'body', 'hash-1', '{}', '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
      ).run();
    });

    const db = upgrade();
    try {
      expect(
        db
          .prepare<[], { partition_key: string }>("SELECT partition_key FROM documents")
          .all()
          .map((row) => row.partition_key),
      ).toEqual([""]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("stored documents, cursors and inventories count as written before versions were stored", () => {
    seedOlderInstall((db) => {
      db.prepare(
        `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash, metadata, source_created_at, source_updated_at, ingested_at, updated_at)
         VALUES ('d-1', 'fixture-notes', 'fixture-notes:studio', 'note-1', 'A note', 'body', 'hash-1', '{}', '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
      ).run();
      db.prepare(
        "INSERT INTO sync_state (source_id, device_id, cursor) VALUES ('fixture-notes:studio', '', '{}')",
      ).run();
      db.prepare(
        `INSERT INTO source_inventories (id, source_id, cursor_row, started_at, first_received_at, observed_at)
         VALUES ('inventory-1', 'fixture-notes:studio', '', '2026-01-01T00:00:00.000Z', 1, 1)`,
      ).run();
    });

    const db = upgrade();
    try {
      expect(db.prepare("SELECT source_version FROM documents").all()).toEqual([
        { source_version: 0 },
      ]);
      expect(db.prepare("SELECT source_version FROM sync_state").all()).toEqual([
        { source_version: 0 },
      ]);
      expect(db.prepare("SELECT min_source_version FROM source_inventories").all()).toEqual([
        { min_source_version: 0 },
      ]);
      expect(db.prepare("SELECT * FROM source_version_counts").all()).toEqual([
        {
          source_id: "fixture-notes:studio",
          stream_id: "",
          source_version: 0,
          document_count: 1,
        },
      ]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM document_filter_index_queue").get()).toEqual({
        n: 0,
      });
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("no family identity is invented for a type whose accounts disagree", () => {
    seedOlderInstall((db) => {
      for (const [id, label] of [
        ["example-bank:one", "First institution"],
        ["example-bank:two", "Second institution"],
      ]) {
        db.prepare(`INSERT INTO sync_state (source_id, cursor, label) VALUES (?, '{}', ?)`).run(
          id,
          label,
        );
      }
    });

    const db = upgrade();
    try {
      expect(
        db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM source_family_meta").get()!.n,
      ).toBe(0);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("a stored profile counts as published without a source version, so any collector replaces it", () => {
    seedOlderInstall((old) => {
      old
        .prepare(
          "INSERT INTO source_document_profiles (source_type, profile_json, published_at) VALUES (?, ?, ?)",
        )
        .run("example-source", JSON.stringify({ documentTypes: ["note"] }), 1000);
    });
    const db = upgrade();
    try {
      expect(db.prepare("SELECT * FROM source_document_profiles").all()).toEqual([
        {
          source_type: "example-source",
          profile_json: JSON.stringify({ documentTypes: ["note"] }),
          output_revision: 0,
          published_at: 1000,
        },
      ]);
      expect(
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('source_family_meta')")
          .all()
          .map((row) => row.name),
      ).toContain("resync_cost");
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("a source stamped with a text timestamp becomes one its clients can decode", () => {
    // The clients decode `created_at` / `updated_at` as 64-bit integers for
    // every row of `/admin/sources`, so one text stamp costs them the whole
    // page. The row is planted the way the writer that produced it left it:
    // the id and the other timestamp intact, the stamp an ISO-8601 string.
    seedOlderInstall((db) => {
      device(db, "dev-1", "Fictional collector");
      source(db, "example-source:one", "dev-1", 1_700_000_000_000, "2026-09-19T16:57:54.032Z");
      source(db, "example-source:two", "dev-1", 1_700_000_000_001, 1_700_000_000_002);
    });

    const db = upgrade();
    try {
      expect(
        db
          .prepare<
            [],
            { id: string; created: string; updated: string; created_at: number; updated_at: number }
          >(
            `SELECT id, typeof(created_at) AS created, typeof(updated_at) AS updated,
                    created_at, updated_at
               FROM sources ORDER BY id`,
          )
          .all(),
      ).toEqual([
        {
          id: "example-source:one",
          created: "integer",
          updated: "integer",
          created_at: 1_700_000_000_000,
          updated_at: Date.parse("2026-09-19T16:57:54.032Z"),
        },
        {
          id: "example-source:two",
          created: "integer",
          updated: "integer",
          created_at: 1_700_000_000_001,
          updated_at: 1_700_000_000_002,
        },
      ]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("a stamp that says nothing readable still leaves the row decodable", () => {
    seedOlderInstall((db) => {
      device(db, "dev-2", "Fictional collector");
      source(db, "example-source:three", "dev-2", 1_700_000_000_003, "not a timestamp");
    });

    const db = upgrade();
    try {
      // Nothing is recoverable from the stamp itself, so the row falls back to
      // the one timestamp it does have rather than staying undecodable.
      const row = db
        .prepare<[], { updated: string; updated_at: number }>(
          "SELECT typeof(updated_at) AS updated, updated_at FROM sources",
        )
        .get()!;
      expect(row.updated).toBe("integer");
      expect(row.updated_at).toBe(1_700_000_000_003);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("every source keeps its cursor and write epoch, shared and per member", () => {
    // An install this far behind stamped each cursor with its own head; those
    // stamps are already at or below the cursor-compatibility version.
    seedOlderInstall((db) => {
      const plant = db.prepare(
        `INSERT INTO sync_state (source_id, device_id, cursor, last_synced_at, minimum_gateway_version)
         VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z', ?)`,
      );
      plant.run("example-mail:one", "", '{"historyId":"981","page":12}', BEFORE_TAIL);
      plant.run("example-notes:shared", "", "{}", 0);
      plant.run("example-notes:shared", "device-a", '{"page":4}', BEFORE_TAIL);
      plant.run("example-notes:shared", "device-b", '{"page":9}', 150);
      db.prepare(
        "INSERT INTO source_wipe_epoch (source_id, device_id, epoch) VALUES ('example-notes:shared', 'device-a', 2)",
      ).run();
    });

    const db = upgrade();
    try {
      expect(BEFORE_TAIL).toBeLessThanOrEqual(CURSOR_COMPAT_SCHEMA_VERSION);
      expect(
        db
          .prepare(
            `SELECT source_id, device_id, cursor, minimum_gateway_version AS v
               FROM sync_state ORDER BY source_id, device_id`,
          )
          .all(),
      ).toEqual([
        {
          source_id: "example-mail:one",
          device_id: "",
          cursor: '{"historyId":"981","page":12}',
          v: BEFORE_TAIL,
        },
        { source_id: "example-notes:shared", device_id: "", cursor: "{}", v: 0 },
        {
          source_id: "example-notes:shared",
          device_id: "device-a",
          cursor: '{"page":4}',
          v: BEFORE_TAIL,
        },
        { source_id: "example-notes:shared", device_id: "device-b", cursor: '{"page":9}', v: 150 },
      ]);
      expect(db.prepare("SELECT * FROM source_wipe_epoch ORDER BY 1, 2").all()).toEqual([
        { source_id: "example-notes:shared", device_id: "device-a", epoch: 2 },
      ]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });

  test("a second open changes nothing", () => {
    seedOlderInstall((db) => {
      person(db, "p-3", "david-lin");
      alias(db, "a-3", "p-3", "email", "david@example.org", "gmail:me@example.org");
    });
    const first = upgrade();
    (first as unknown as Database.Database).close();

    const db = upgrade();
    try {
      expect(
        db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM person_alias_assertions").get()!.n,
      ).toBe(1);
      expect(
        db
          .prepare<[], { n: number }>(
            `SELECT COUNT(*) AS n FROM schema_migrations WHERE version > ${BEFORE_TAIL}`,
          )
          .get()!.n,
      ).toBe(TAIL_VERSIONS.length);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });
});

/**
 * A paired agent's watch as an install before migration 223 holds it: the
 * record, its revision, approval and grant, a firing and its delivery, plus an
 * access level whose rules predate the watches capability.
 */
function plantDeviceOwnedWatch(db: Db): void {
  device(db, "device-agent", "Fictional agent");
  db.exec(`
    INSERT INTO answer_workflows (id, owner_id, name, created_at, expires_at)
      VALUES ('wf-device', 'device:device-agent', 'Fictional watch', 1, 9999999999999);
    INSERT INTO subscriptions (
      id, integration_device_id, owner_id, workflow_id, client_request_id,
      request_fingerprint, current_revision, status, created_at, updated_at
    ) VALUES ('sub-device', 'device-agent', 'device:device-agent', 'wf-device', 'request-device',
              'fingerprint-device', 1, 'active', 1, 1);
    INSERT INTO subscription_revisions (
      subscription_id, revision, workflow_id, condition_json, reaction_json, interpretation_json,
      compiled_plan_json, compiler_version, policy_revision, created_at
    ) VALUES ('sub-device', 1, 'wf-device', '{}', '{"kind":"agent-workflow","instruction":"Tidy up."}',
              '{"summary":"A fictional readout lands.","pushDetail":"existence"}', '{}',
              'test-compiler', 'policy-a', 1);
    INSERT INTO subscription_approvals (id, subscription_id, revision, status, created_at, expires_at)
      VALUES ('sapp-device', 'sub-device', 1, 'approved', 1, 9999999999999);
    INSERT INTO subscription_grants (
      id, subscription_id, revision, integration_device_id, workflow_id, approval_id,
      policy_revision, created_at, expires_at
    ) VALUES ('sgrant-device', 'sub-device', 1, 'device-agent', 'wf-device', 'sapp-device',
              'policy-a', 1, 9999999999999);
    INSERT INTO subscription_firings (
      id, subscription_id, revision, workflow_id, index_event_key, status, fired_at
    ) VALUES ('sf-device', 'sub-device', 1, 'wf-device', 'event-device', 'pending', 2);
    INSERT INTO subscription_deliveries (
      id, firing_id, subscription_id, revision, integration_device_id, workflow_id, status,
      created_at, updated_at
    ) VALUES ('sdel-device', 'sf-device', 'sub-device', 1, 'device-agent', 'wf-device', 'pending',
              2, 2);
    INSERT INTO access_levels (id, name, created_at, updated_at)
      VALUES ('level-notes', 'Fictional notes level', 1, 1);
    INSERT INTO access_level_capabilities (level_id, capability, source_mode, source_ids)
      VALUES ('level-notes', 'notes', 'all', '[]');
  `);
}

describe("connections owning watches, upgrading an install with a paired agent's watch", () => {
  test("keeps every device-owned row, owned by no grant, and gives Answer rules a watches option", () => {
    seedOlderInstall((old) => {
      // The fixture really is from before the migration.
      expect(old.prepare("SELECT name FROM pragma_table_info('subscriptions')").all()).not.toEqual(
        expect.arrayContaining([{ name: "access_grant_id" }]),
      );
      expect(
        old.prepare("SELECT name FROM pragma_table_info('access_level_capabilities')").all(),
      ).not.toEqual(expect.arrayContaining([{ name: "watches" }]));
      plantDeviceOwnedWatch(old);
    });
    const db = upgrade();
    try {
      expect(db.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION,
      });
      expect(
        db
          .prepare("SELECT id, integration_device_id, access_grant_id, status FROM subscriptions")
          .all(),
      ).toEqual([
        {
          id: "sub-device",
          integration_device_id: "device-agent",
          access_grant_id: null,
          status: "active",
        },
      ]);
      expect(
        db
          .prepare(
            "SELECT id, integration_device_id, access_grant_id, approval_id FROM subscription_grants",
          )
          .all(),
      ).toEqual([
        {
          id: "sgrant-device",
          integration_device_id: "device-agent",
          access_grant_id: null,
          approval_id: "sapp-device",
        },
      ]);
      expect(
        db.prepare("SELECT subscription_id, revision FROM subscription_revisions").all(),
      ).toEqual([{ subscription_id: "sub-device", revision: 1 }]);
      expect(db.prepare("SELECT id, status FROM subscription_approvals").all()).toEqual([
        { id: "sapp-device", status: "approved" },
      ]);
      expect(db.prepare("SELECT id, subscription_id FROM subscription_firings").all()).toEqual([
        { id: "sf-device", subscription_id: "sub-device" },
      ]);
      expect(db.prepare("SELECT id, firing_id FROM subscription_deliveries").all()).toEqual([
        { id: "sdel-device", firing_id: "sf-device" },
      ]);
      // Existing rules keep watches off, and only Answer may turn them on.
      expect(
        db.prepare("SELECT level_id, capability, watches FROM access_level_capabilities").all(),
      ).toEqual([{ level_id: "level-notes", capability: "notes", watches: "off" }]);
      expect(() =>
        db
          .prepare(
            "UPDATE access_level_capabilities SET watches = 'ask' WHERE level_id = 'level-notes'",
          )
          .run(),
      ).toThrow(/CHECK constraint/);
      db.prepare(
        `INSERT INTO access_level_capabilities
           (level_id, capability, source_mode, source_ids, release_mode, watches)
         VALUES ('level-notes', 'answer', 'all', '[]', 'unreviewed', 'ask')`,
      ).run();
      for (const table of ["mcp_events", "mcp_event_subscriptions", "mcp_event_deliveries"]) {
        expect(
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
        ).toEqual({ name: table });
      }
      expect(
        db
          .prepare("SELECT name FROM sqlite_master WHERE name = 'idx_access_audit_events_watches'")
          .get(),
      ).toEqual({ name: "idx_access_audit_events_watches" });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      (db as unknown as Database.Database).close();
    }
  });
});

describe("Note schema upgrades alongside knowledge history compaction", () => {
  test.each([206, 207, 208])(
    "upgrades the canonical schema %i without losing saved notes or tasks",
    (version) => {
      const old = upgrade();
      try {
        undoNoteAgent(old);
        old.exec(
          `DELETE FROM schema_migrations WHERE version > ${version}; PRAGMA user_version = ${version}`,
        );
        old.exec(`INSERT INTO note_entries (id,day,captured_at,updated_at,text)
        VALUES ('retained-note','2030-01-01','2030-01-01T09:00:00Z','2030-01-01T09:00:00Z','Check the observatory supplies');
        INSERT INTO open_loops(id,created_by_run,confidence,importance,title,created_at,last_update,accepted)
        VALUES ('retained-task','example-run',1,0.5,'Check the observatory supplies',1000,1000,1)`);
      } finally {
        old.close();
      }
      const db = upgrade();
      try {
        expect(
          db
            .prepare("SELECT name FROM pragma_index_info('idx_documents_source_created_revision')")
            .all(),
        ).toEqual([
          { name: "source_id" },
          { name: "source_created_at" },
          { name: "id" },
          { name: "content_hash" },
        ]);
        expect(db.prepare("PRAGMA user_version").get()).toEqual({
          user_version: LATEST_SCHEMA_VERSION,
        });
        expect(db.prepare("SELECT text FROM note_entries WHERE id='retained-note'").get()).toEqual({
          text: "Check the observatory supplies",
        });
        expect(
          db.prepare("SELECT accepted FROM open_loops WHERE id='retained-task'").get(),
        ).toEqual({ accepted: 1 });
        expect(
          db
            .prepare("SELECT name FROM pragma_table_info('note_agent_runs') WHERE name='revision'")
            .get(),
        ).toEqual({ name: "revision" });
        expect(
          db.prepare("SELECT name FROM sqlite_master WHERE name='idx_note_handoffs_active'").get(),
        ).toEqual({ name: "idx_note_handoffs_active" });
        expect(
          db.prepare("SELECT description FROM schema_migrations WHERE version=207").get(),
        ).toEqual({ description: "keep each target a knowledge node's history cites once" });
      } finally {
        db.close();
      }
    },
  );

  test.each([208, 209])(
    "repairs the earlier Note schema %i while preserving revisions and handoffs",
    (version) => {
      const old = upgrade();
      const receipt = JSON.stringify({
        text: "Continue in chat.",
        changes: [],
        conversationId: "example-chat",
      });
      const payload = JSON.stringify({ question: "Which supplies?", changes: [] });
      try {
        old.exec(`DELETE FROM schema_migrations WHERE version > ${version}; PRAGMA user_version = ${version};
        INSERT INTO note_entries(id,day,captured_at,updated_at,text,from_owner)
          VALUES ('retained-note','2030-01-01','2030-01-01T09:00:00Z','2030-01-01T09:00:00Z','Check the observatory supplies',1);
        INSERT INTO open_loops(id,created_by_run,confidence,importance,title,created_at,last_update,accepted)
          VALUES ('retained-task','example-run',1,0.5,'Check the observatory supplies',1000,1000,1);
        INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
          VALUES ('example-page','wiki','Observatory supplies','','',2,1,'example-hash','current','{}','{}',1000,1000);
        INSERT INTO knowledge_revisions(node_id,revision,previous_revision,title,markdown,plain_text,fields_json,validity,claims_json,diff_json,created_at)
          VALUES ('example-page',1,0,'Observatory supplies','','','{}','current','[]','{}',1000),
                 ('example-page',2,1,'Observatory supplies','','','{}','current','[]','{}',2000);
        INSERT INTO knowledge_revision_dependencies VALUES
          ('example-page',1,'source','example-document'),('example-page',2,'source','example-document')`);
        const describeMigration = old.prepare(
          "UPDATE schema_migrations SET description=? WHERE version=?",
        );
        describeMigration.run(
          version === 208
            ? "process owner note edits as fenced revisions"
            : "keep each target a knowledge node's history cites once",
          207,
        );
        describeMigration.run(
          version === 208
            ? "durable Note clarification handoffs"
            : "process owner note edits as fenced revisions",
          208,
        );
        describeMigration.run("durable Note clarification handoffs", 209);
        old.exec(`DROP INDEX idx_documents_source_created_revision;
        CREATE INDEX idx_documents_source_id_created_at ON documents(source_id,source_created_at)`);
        if (version === 209)
          old.exec("DELETE FROM knowledge_revision_dependencies WHERE revision=2");
        old
          .prepare(
            `INSERT INTO note_agent_runs(entry_id,revision,input_text,state,attempts,run_after,receipt_json,created_at,updated_at)
        VALUES ('retained-note',3,'Check the observatory supplies','done',4,1000,?,1000,2000)`,
          )
          .run(receipt);
        old
          .prepare(
            `INSERT INTO note_agent_handoffs(entry_id,revision,conversation_id,state,payload_json)
        VALUES ('retained-note',3,'example-chat','ready',?)`,
          )
          .run(payload);
      } finally {
        old.close();
      }
      const db = upgrade();
      try {
        expect(
          db
            .prepare("SELECT name FROM pragma_index_info('idx_documents_source_created_revision')")
            .all(),
        ).toEqual([
          { name: "source_id" },
          { name: "source_created_at" },
          { name: "id" },
          { name: "content_hash" },
        ]);
        expect(db.prepare("PRAGMA user_version").get()).toEqual({
          user_version: LATEST_SCHEMA_VERSION,
        });
        expect(
          db
            .prepare(
              "SELECT revision,state,attempts,receipt_json FROM note_agent_runs WHERE entry_id='retained-note'",
            )
            .get(),
        ).toEqual({ revision: 3, state: "done", attempts: 4, receipt_json: receipt });
        expect(
          db
            .prepare(
              "SELECT state,payload_json FROM note_agent_handoffs WHERE conversation_id='example-chat'",
            )
            .get(),
        ).toEqual({ state: "ready", payload_json: payload });
        expect(
          db.prepare("SELECT from_owner,text FROM note_entries WHERE id='retained-note'").get(),
        ).toEqual({ from_owner: 1, text: "Check the observatory supplies" });
        expect(
          db.prepare("SELECT accepted FROM open_loops WHERE id='retained-task'").get(),
        ).toEqual({
          accepted: 1,
        });
        expect(
          db
            .prepare(
              "SELECT revision,target_id FROM knowledge_revision_dependencies WHERE node_id='example-page'",
            )
            .all(),
        ).toEqual([{ revision: 1, target_id: "example-document" }]);
        expect(
          db
            .prepare("SELECT COUNT(*) AS n FROM knowledge_revisions WHERE node_id='example-page'")
            .get(),
        ).toEqual({ n: 2 });
      } finally {
        db.close();
      }
      const reopened = upgrade();
      try {
        expect(
          reopened
            .prepare(
              "SELECT payload_json FROM note_agent_handoffs WHERE conversation_id='example-chat'",
            )
            .get(),
        ).toEqual({ payload_json: payload });
      } finally {
        reopened.close();
      }
    },
  );
});
