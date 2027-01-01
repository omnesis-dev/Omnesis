// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { constants, closeSync, lstatSync, openSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import CipherDatabase from "better-sqlite3-multiple-ciphers";
import { isDeviceKind } from "@omnesis/types";
import { windowsPrivateInputIdentitySync, fsyncFileSync, assertNever } from "@omnesis/core";
import {
  openEncryptedSqlite,
  sqliteFileLooksPlaintext,
  type EncryptedSqliteDatabase,
} from "../sqlite-encryption.js";
import { migrateKnowledgeCues } from "../brain/knowledge/cue-index.js";
import { qualifyLegacyPassages } from "../data/keyed-migrations.js";
import { runSchemaSetup } from "../data/schema.js";
import { runPostMigrationSchemaSetup } from "../data/post-migration-schema.js";
import { LATEST_SCHEMA_VERSION, runMigrations } from "../data/migrations.js";
import { seedSourceStats } from "../data/repositories/DocumentRepository.js";
import { endOpenAnswerTasks } from "../privacy/store-mutations.js";
import { desktopRestoreReviewedTables, desktopRestoreTablePolicy } from "./authority-policy.js";
import { restorePendingOwnerChecks } from "./knowledge-owners.js";
import { invalidateDiscardedRoutes } from "./knowledge-routes.js";

import { classifyRestoreFailure, type RestoreFailureCode } from "./failure.js";
import { reconcileRestoredRetirements } from "./retirement.js";
import type { Db } from "../data/types.js";

// Restore also opens databases from before each addition. Keep the declarations
// in KEYED_MIGRATIONS literal so release tools can read them from any revision.
const OBSERVATION_GENERATION_KEY = "2026-12-30-observation-source-generation";
const OBSERVATION_PAIR_KEY = "2026-12-30-observation-temporal-pair";
const MORNING_DELIVERY_KEY = "2026-12-30-morning-delivery";
const ANNOTATION_RECEIPTS_KEY = "2026-12-30-annotation-receipts";
const QUOTE_POSITIONS_KEY = "2026-12-30-knowledge-quote-positions";

type Row = Record<string, unknown>;
interface Column {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
}
export interface RestoredMainDatabase {
  recordings: number;
  sourcesPaused: number;
  foreignDevicesRetained: number;
  targetDevicesPreserved: number;
  targetLabs: { brain: boolean; tasks: boolean; watches: boolean };
}

export type RestoredMainSource =
  | { sourcePath: string; sourceKey: Buffer; sourceImage?: never }
  | { sourcePath?: never; sourceKey?: never; sourceImage: Buffer };
export interface RestoredMainInspection {
  schemaVersion: number;
  sources: number;
  documents: number;
  devices: number;
  legacy: boolean;
}
export function inspectRestoredMainDatabase(input: RestoredMainSource): RestoredMainInspection {
  const identity = input.sourcePath ? privateRegularFile(input.sourcePath) : null;
  let source: EncryptedSqliteDatabase | undefined;
  try {
    source = openSource(input);
    validateInput(source, "source");
    if (source.pragma("user_version", { simple: true }) !== LATEST_SCHEMA_VERSION)
      throw new Error("Unsupported backup schema");
    const count = (table: "sources" | "documents" | "devices") =>
      Number(source!.prepare(`SELECT count(*) FROM ${table}`).pluck().get());
    const result = {
      schemaVersion: LATEST_SCHEMA_VERSION,
      sources: count("sources"),
      documents: count("documents"),
      devices: count("devices"),
      legacy: input.sourceImage !== undefined,
    };
    if (input.sourcePath && identity !== privateRegularFile(input.sourcePath))
      throw new Error("Changed backup input");
    return result;
  } finally {
    source?.close();
  }
}

/** Run only in the restore worker. Neither input database is ever mutated. */
export type RestoredMainDatabaseOptions = {
  targetPath: string;
  destinationPath: string;
  targetKey: Buffer;
  destinationKey: Buffer;
  /**
   * Whose devices, sign-ins and permissions the restored library has. They are the replaced
   * library's. With "backup", a backup of that same library supplies them when it is damaged.
   */
  authority?: RestoreAuthority;
} & RestoredMainSource;
export type RestoreAuthority = "library" | "backup";

export function reconcileRestoredMainDatabase(
  options: RestoredMainDatabaseOptions,
): RestoredMainDatabase {
  if (
    options.targetKey.length !== 32 ||
    options.destinationKey.length !== 32 ||
    (options.sourceKey !== undefined && options.sourceKey.length !== 32)
  )
    throw new Error("The restore storage keys are unavailable");
  if (
    options.sourceImage &&
    (options.sourceImage.length > 64 * 1024 * 1024 ||
      !options.sourceImage.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")))
  )
    throw new Error("This legacy database is not supported for an encrypted memory-only restore");
  const sourceIdentity = options.sourcePath ? privateRegularFile(options.sourcePath) : null;
  let targetIdentity: string | null = privateRegularFile(options.targetPath);
  let source: EncryptedSqliteDatabase | undefined;
  let target: EncryptedSqliteDatabase | undefined;
  let output: EncryptedSqliteDatabase | undefined;
  let created = false;
  let completed = false;
  try {
    source = openSource(options);
    validateInput(source, "source");
    try {
      target = openLibrary(options);
    } catch (error) {
      if (options.authority !== "backup" || classifyRestoreFailure(error) !== "library-damaged")
        throw error;
      target = openSource(options);
      targetIdentity = null;
    }
    // This first adapter refuses older schemas before mutation. Migrations must
    // be added explicitly; opening the backup never invokes its SQL triggers.
    if (
      source.pragma("user_version", { simple: true }) !== LATEST_SCHEMA_VERSION ||
      target.pragma("user_version", { simple: true }) !== LATEST_SCHEMA_VERSION
    )
      throw new Error("Restore requires a backup compatible with this gateway database schema");
    const fd = openSync(
      options.destinationPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    closeSync(fd);
    created = true;
    output = openEncryptedSqlite(options.destinationPath, {
      key: options.destinationKey,
      migratePlaintext: false,
    });
    const db = output as unknown as Db;
    runSchemaSetup(db);
    runMigrations(db);
    runPostMigrationSchemaSetup(db);
    output.pragma("foreign_keys = OFF");
    output.pragma("journal_mode = DELETE");
    // Reconstruct only this unpublished destination in one durable transaction.
    // Migrations remain outside; nested trusted schema/table transactions use savepoints.
    const restored = output
      .transaction(
        (
          source: EncryptedSqliteDatabase,
          target: EncryptedSqliteDatabase,
          output: EncryptedSqliteDatabase,
        ) => {
          // Copy rows into our schema, never the foreign sqlite_master program.
          // Suppress even trusted write producers while replaying historical records.
          const triggers = output
            .prepare<[], { name: string; sql: string }>(
              "SELECT name,sql FROM sqlite_master WHERE type='trigger'",
            )
            .all();
          for (const trigger of triggers) output.exec(`DROP TRIGGER ${identifier(trigger.name)}`);
          const tables = desktopRestoreReviewedTables();
          for (const name of tables) output.exec(`DELETE FROM ${identifier(name)}`);
          for (const name of tables) {
            const policy = desktopRestoreTablePolicy(name);
            switch (policy) {
              case "keep-target":
                copyRows(target, output, name);
                break;
              case "import-data":
              case "pause-data":
              case "pause-sources":
              case "review-memberships":
                copyRows(source, output, name);
                break;
              case "discard-work":
              case "rebuild-derived":
              case "reconcile-devices":
              case "reconcile-retirements":
                break;
              default:
                assertNever(policy);
            }
          }
          // The output's migrations ran on an empty database. Apply the
          // passage check to imported legacy proofs before restoring triggers.
          if (
            !source.prepare("SELECT 1 FROM applied_migrations WHERE key=?").get(QUOTE_POSITIONS_KEY)
          )
            qualifyLegacyPassages(db);
          const reviewTime = Date.now();
          const backup = source as unknown as Db;
          restorePendingOwnerChecks(backup, db, reviewTime);
          invalidateDiscardedRoutes(backup, db);
          const devices = reconcileDevices(source, target, output);
          reconcileRestoredRetirements(source, target, output);
          const sourcesPaused = output.prepare("UPDATE sources SET enabled=0").run().changes;
          output.exec("UPDATE knowledge_candidates SET decision_pending=0, reconsider_at=NULL");
          output.exec(
            "UPDATE note_agent_runs SET state='skipped',baseline=1,pending_mutations=0 WHERE state IN ('pending','running')",
          );
          output
            .prepare(
              `INSERT INTO note_agent_runs(entry_id,input_text,state,run_after,created_at,updated_at,baseline)
      SELECT n.id,n.text,'skipped',?,?,?,1 FROM note_entries n
      WHERE n.from_owner=1 AND NOT EXISTS(SELECT 1 FROM note_agent_runs r WHERE r.entry_id=n.id)`,
            )
            .run(reviewTime, reviewTime, reviewTime);
          output
            .prepare(
              "INSERT INTO note_agent_meta(key,value) VALUES('scanned',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run(new Date(reviewTime).toISOString());
          output.exec(
            "UPDATE voice_note_transcriptions SET next_attempt_at='9999-12-31T23:59:59.999Z'",
          );
          // History can include retained documents and completed results, but
          // a backup must not initiate external lookups, OCR or transcription.
          // The temporary encrypted staging area belongs to the old installation.
          output.exec(`UPDATE note_share_items SET secret=NULL, pending=0,
            result=COALESCE(result,'{"status":"unavailable","text":""}')
            WHERE pending<>0 OR dirty<>0 OR secret IS NOT NULL`);
          output.exec("UPDATE subscriptions SET status='paused' WHERE status='active'");
          // Only honour a deletion for a missing share child. Never let an
          // imported cleanup marker target a surviving item or arbitrary path.
          output.exec(`DELETE FROM note_share_removed
            WHERE length(item_key) <> 36 OR item_key GLOB '*[^a-f0-9-]*'
              OR item_key NOT GLOB '????????-????-????-????-????????????'
              OR day NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
              OR EXISTS (SELECT 1 FROM note_share_items i WHERE i.item_key=note_share_removed.item_key)`);
          output.exec(
            "UPDATE cognition_runs SET status='failed',failure_code='restored_history',last_error=NULL WHERE status IN ('pending','running')",
          );
          const targetLabs = { brain: false, tasks: false, watches: false };
          for (const row of target
            .prepare<[], { id: string; enabled: number }>("SELECT id,enabled FROM lab_features")
            .all()) {
            if (row.id === "brain" || row.id === "tasks" || row.id === "watches")
              targetLabs[row.id] = row.enabled === 1;
          }
          // Restored records are reviewed before any autonomous processing. The
          // caller retains prior target opt-ins in the confirmation/recovery journal.
          output.exec("UPDATE lab_features SET enabled=0");
          for (const trigger of triggers) output.exec(trigger.sql);
          // Reinstall safe singleton/cache seeds without replaying any foreign DDL.
          runSchemaSetup(db);
          // Rebuild local epoch seeds and invalidate imported conversation seals with
          // trusted revision/invalidation triggers active; no foreign proof is reused.
          runPostMigrationSchemaSetup(db);
          // Node inserts ran without triggers and the target has already run
          // the cue migration. Queue fresh local tickets after reconstruction.
          // The Brain builds the derived terms only when enabled again.
          migrateKnowledgeCues(db);
          // What reads the library's size right after the restore must find all of it.
          seedSourceStats(db);
          // An answer still open was drafted from the library being replaced.
          endOpenAnswerTasks(db, reviewTime);
          // A kept firing may cite a document the backup does not hold. Its delete
          // guard blocks that firing, as it does for any deleted document.
          output.exec(
            "DELETE FROM subscription_firing_evidence WHERE document_id NOT IN (SELECT id FROM documents)",
          );
          const foreignKeys = output.pragma("foreign_key_check");
          if (
            !Array.isArray(foreignKeys) ||
            foreignKeys.length !== 0 ||
            output.pragma("integrity_check", { simple: true }) !== "ok"
          )
            throw new Error("The restored database does not satisfy its storage constraints");
          if (
            (options.sourcePath !== undefined &&
              sourceIdentity !== privateRegularFile(options.sourcePath)) ||
            (targetIdentity !== null && targetIdentity !== privateRegularFile(options.targetPath))
          )
            throw new Error("The library changed while its restore was being prepared");
          const recordings = Number(
            output.prepare("SELECT count(*) FROM recording_sessions").pluck().get(),
          );
          return { sourcesPaused, ...devices, targetLabs, recordings };
        },
      )
      .immediate(source, target, output);
    output.close();
    output = undefined;
    fsyncFileSync(options.destinationPath);
    if (sqliteFileLooksPlaintext(options.destinationPath))
      throw new Error("The restored database was not protected");
    completed = true;
    return restored;
  } catch (cause) {
    throw new Error(
      "The backup data could not be reconciled with this installation's library authority",
      { cause },
    );
  } finally {
    output?.close();
    target?.close();
    source?.close();
    // A caller publishes only an explicitly returned result. On failure this
    // incomplete destination is private staging, never a replacement library.
    if (created && !completed) {
      for (const suffix of ["", "-wal", "-shm", "-journal"])
        rmSync(`${options.destinationPath}${suffix}`, { force: true });
    }
  }
}

const priorBrainColumns = new Map([
  ["observations", { column: "temporal_pair_json", key: OBSERVATION_PAIR_KEY }],
  ["observation_citations", { column: "source_generation", key: OBSERVATION_GENERATION_KEY }],
  ["doc_annotations", { column: "verification_receipt", key: ANNOTATION_RECEIPTS_KEY }],
  ["person_annotations", { column: "verification_receipt", key: ANNOTATION_RECEIPTS_KEY }],
]);

function validateInput(db: EncryptedSqliteDatabase, side: "source" | "target"): void {
  const missingColumnKeys: string[] = [];
  const definitions = db
    .prepare<[], { name: string; sql: string | null }>(
      "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  // Do not activate a foreign virtual module through PRAGMA or SELECT. This
  // schema has ordinary tables only; hidden/generated columns also need review.
  for (const definition of definitions) {
    if (!definition.sql || !/^\s*CREATE\s+TABLE\s/iu.test(definition.sql))
      throw new Error("The backup contains an unsupported table implementation");
    const fields = db
      .prepare<[], { name: string; hidden: number }>(
        `PRAGMA table_xinfo(${identifier(definition.name)})`,
      )
      .all();
    if (fields.some((field) => field.hidden !== 0))
      throw new Error("The backup contains generated or hidden columns");
    // Only the backup supplies these rows. Validate their migration stamps
    // during preview and before staging, after checking every table definition.
    const prior = side === "source" ? priorBrainColumns.get(definition.name) : undefined;
    if (prior && !fields.some((field) => field.name === prior.column))
      missingColumnKeys.push(prior.key);
  }
  const tables = definitions.map(({ name }) => name);
  for (const name of tables) desktopRestoreTablePolicy(name);
  const expected = desktopRestoreReviewedTables();
  const present = new Set(tables);
  const missing = expected.filter((name) => !present.has(name));
  if (missing.length || missingColumnKeys.length) {
    if (!olderBrainSchema(db, missing, missingColumnKeys))
      throw new Error("The backup database schema is incomplete");
    // A recognized predecessor needs an upgrade. Reporting damage here
    // would let the backup replace this readable library's device grants.
    if (side === "target")
      throw new Error("Restore requires a backup compatible with this gateway database schema");
  }
  if (db.pragma("integrity_check", { simple: true }) !== "ok")
    throw new Error("The backup database is damaged");
}

/** Source backups can predate the overview shortlist and morning
 * ledger independently. Missing stamped tables still indicate damage.
 * The receiving library always needs its full schema. */
function olderBrainSchema(
  db: EncryptedSqliteDatabase,
  missing: string[],
  missingColumnKeys: string[],
): boolean {
  if (missing.includes("applied_migrations")) return false;
  const applied = db.prepare("SELECT 1 FROM applied_migrations WHERE key=?");
  if (missingColumnKeys.some((key) => applied.get(key))) return false;
  const earlier = missing.filter((table) => {
    if (table === "knowledge_root_changes")
      return !!applied.get("2026-12-29-knowledge-root-changes");
    if (table === "morning_brief_deliveries") return !!applied.get(MORNING_DELIVERY_KEY);
    return true;
  });
  return !earlier.length || olderCueSchema(db, earlier);
}

/** Only two older shapes are accepted. Neither contributes derived rows.
 * A missing owner map on a compact database is damage, even if somebody
 * removed its migration stamp. Never relax the target's schema check. */
function olderCueSchema(db: EncryptedSqliteDatabase, missing: string[]): boolean {
  const owners = "knowledge_cue_owners";
  if (missing.length === 1 && missing[0] === owners) {
    const applied = db.prepare("SELECT 1 FROM applied_migrations WHERE key=?");
    return (
      !!applied.get("2026-12-27-knowledge-reconciliation-cues") &&
      !applied.get("2026-12-28-knowledge-compact-cues") &&
      columns(db, "knowledge_cues")
        .map((c) => c.name + " " + c.type)
        .join(",") === "term TEXT,node_id TEXT"
    );
  }
  const cues = new Set([
    owners,
    "knowledge_cues",
    "knowledge_cue_pending",
    "knowledge_routing_hints",
  ]);
  return (
    missing.length === cues.size &&
    missing.every((name) => cues.has(name)) &&
    !db
      .prepare(
        "SELECT 1 FROM applied_migrations WHERE key IN ('2026-12-27-knowledge-reconciliation-cues','2026-12-27-knowledge-claim-routes','2026-12-27-knowledge-answer-routes','2026-12-28-knowledge-answer-witnesses','2026-12-28-knowledge-answer-source-seeks','2026-12-28-knowledge-compact-cues','2026-12-29-knowledge-route-revision')",
      )
      .get()
  );
}

function copyRows(
  source: EncryptedSqliteDatabase,
  output: EncryptedSqliteDatabase,
  table: string,
): void {
  const actual = columns(source, table);
  // validateInput has already rejected all but the unstamped predecessor.
  if (table === "morning_brief_deliveries" && actual.length === 0) return;
  // Each approved predecessor lacks one nullable field. Never infer
  // approval, original generation or paired calendar entries during restore.
  const optional = priorBrainColumns.get(table);
  const beforeField = optional && !actual.some((c) => c.name === optional.column);
  const expected = columns(output, table).filter((c) => !beforeField || c.name !== optional.column);
  if (
    JSON.stringify(expected.map(({ name }) => name).sort()) !==
    JSON.stringify(actual.map(({ name }) => name).sort())
  )
    throw new Error("The backup database columns need a reviewed migration");
  const names = expected.map(({ name }) => identifier(name)).join(",");
  const insert = output.prepare(
    `INSERT INTO ${identifier(table)} (${names}) VALUES (${expected.map(() => "?").join(",")})`,
  );
  const copy = output.transaction(() => {
    for (const row of source
      .prepare(`SELECT ${names} FROM ${identifier(table)}`)
      .iterate() as Iterable<Row>)
      insert.run(...expected.map(({ name }) => row[name]));
  });
  copy();
}
function reconcileDevices(
  source: EncryptedSqliteDatabase,
  target: EncryptedSqliteDatabase,
  output: EncryptedSqliteDatabase,
): { foreignDevicesRetained: number; targetDevicesPreserved: number } {
  copyRows(target, output, "devices");
  const existing = new Set(
    output
      .prepare<[], { id: string }>("SELECT id FROM devices")
      .all()
      .map(({ id }) => id),
  );
  const names = new Set(
    output
      .prepare<[], { name: string }>("SELECT name FROM devices")
      .all()
      .map(({ name }) => name),
  );
  const fields = columns(output, "devices");
  const insert = output.prepare(
    `INSERT INTO devices (${fields.map(({ name }) => identifier(name)).join(",")}) VALUES (${fields.map(() => "?").join(",")})`,
  );
  let foreignDevicesRetained = 0;
  let nextLabel = 1;
  for (const row of source
    .prepare("SELECT id,name,kind,paired_at,self_emails,self_phones FROM devices")
    .iterate() as Iterable<Row>) {
    if (typeof row.id !== "string" || existing.has(row.id)) continue;
    if (typeof row.kind !== "string" || !isDeviceKind(row.kind))
      throw new Error("The backup device kind is unsupported");
    const original = typeof row.name === "string" ? row.name.slice(0, 96) : "device";
    let name: string;
    do {
      name = `Restored device ${nextLabel++}: ${original}`;
    } while (names.has(name));
    names.add(name);
    const safe: Row = {
      id: row.id,
      name,
      kind: row.kind,
      paired_at: row.paired_at,
      self_emails: row.self_emails,
      self_phones: row.self_phones,
      capabilities: "{}",
      revoked_at: Date.now(),
    };
    insert.run(...fields.map((field) => safe[field.name] ?? null));
    foreignDevicesRetained++;
  }
  return { foreignDevicesRetained, targetDevicesPreserved: existing.size };
}
function columns(db: EncryptedSqliteDatabase, name: string): Column[] {
  return db.prepare<[], Column>(`PRAGMA table_info(${identifier(name)})`).all();
}
function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
// Windows uses native owner/DACL and no-reparse proof. These snapshots bracket
// SQLite access; they do not hold a file handle throughout the SQLite operation.
function privateRegularFile(path: string): string {
  if (process.platform === "win32") return windowsPrivateInputIdentitySync(path);
  const file = lstatSync(path, { bigint: true });
  if (
    !file.isFile() ||
    file.isSymbolicLink() ||
    file.nlink !== 1n ||
    (file.mode & 0o077n) !== 0n ||
    (process.getuid && file.uid !== BigInt(process.getuid())) ||
    realpathSync(path) !== resolve(path)
  )
    throw new Error("The restore input must be a private owned regular file");
  return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
}

/** Opens the library being replaced, and tells damage in it from damage in the backup. */
function openLibrary({
  targetPath,
  targetKey,
}: RestoredMainDatabaseOptions): EncryptedSqliteDatabase {
  let library: EncryptedSqliteDatabase | undefined;
  try {
    library = openEncryptedSqlite(targetPath, {
      key: targetKey,
      readonly: true,
      fileMustExist: true,
      migratePlaintext: false,
    });
    library.pragma("trusted_schema = OFF");
    validateInput(library, "target");
    return library;
  } catch (cause) {
    library?.close();
    if (!UNREADABLE.has(classifyRestoreFailure(cause))) throw cause;
    throw new Error("The library being replaced is damaged", { cause });
  }
}
const UNREADABLE: ReadonlySet<RestoreFailureCode> = new Set([
  "integrity",
  "incomplete-schema",
  "sqlite-corrupt",
  "sqlite-notadb",
]);

function openSource(input: RestoredMainSource): EncryptedSqliteDatabase {
  if (
    input.sourceImage &&
    (input.sourceImage.length > 64 * 1024 * 1024 ||
      !input.sourceImage.subarray(0, 16).equals(Buffer.from("SQLite format 3\0")))
  )
    throw new Error("Unsupported legacy restore image");
  const db = input.sourcePath
    ? openEncryptedSqlite(input.sourcePath, {
        key: input.sourceKey,
        readonly: true,
        fileMustExist: true,
        migratePlaintext: false,
      })
    : new CipherDatabase(input.sourceImage, { readonly: true });
  try {
    db.pragma("trusted_schema = OFF");
    db.pragma("temp_store = MEMORY");
    db.pragma("query_only = ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
