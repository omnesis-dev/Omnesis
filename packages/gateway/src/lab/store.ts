// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { experimentalEnabled } from "@omnesis/core";
import type Database from "better-sqlite3";

export type { LabFeatureId } from "./catalog.js";
import type { LabFeatureId } from "./catalog.js";
export type LabFlags = Record<LabFeatureId, boolean>;
/** Ids the table admits for features that are no longer experiments; nothing reads their rows. */
type RetiredLabFeatureId = "sourceFilters" | "signInAnywhere";

export function createLabTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS lab_features (
    id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings', 'realtimeCalling', 'sourceFilters', 'signInAnywhere', 'imageUnderstanding')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
  )`);
}

export function addRealtimeCallingLabFeature(db: Database.Database): void {
  addLabFeatureId(db, "realtimeCalling");
}

export function addSourceFiltersLabFeature(db: Database.Database): void {
  addLabFeatureId(db, "sourceFilters");
}

export function addSignInAnywhereLabFeature(db: Database.Database): void {
  addLabFeatureId(db, "signInAnywhere");
}

export function addImageUnderstandingLabFeature(db: Database.Database): void {
  addLabFeatureId(db, "imageUnderstanding");
}

/**
 * Widen only the feature-id constraint. Keeping the original table definition,
 * writable columns and dependent objects preserves schema another keyed
 * migration may already have installed. No table references lab_features.
 */
function addLabFeatureId(db: Database.Database, id: LabFeatureId | RetiredLabFeatureId): void {
  const table = db
    .prepare<[], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lab_features'",
    )
    .get();
  if (!table) {
    createLabTable(db);
    return;
  }
  const featureCheck = /CHECK\s*\(\s*(?:id|"id"|`id`|\[id\])\s+IN\s*\(([^)]*)\)\s*\)/i;
  const constraint = featureCheck.exec(table.sql);
  if (!constraint) throw new Error("Lab feature-id constraint is not recognized");
  if (new RegExp(`(?:^|,)\\s*'${id}'\\s*(?:,|$)`).test(constraint[1]!)) return;
  const widened = table.sql.replace(featureCheck, (check, ids: string) =>
    check.replace(ids, `${ids}, '${id}'`),
  );
  const tableName =
    /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:lab_features|"lab_features"|`lab_features`|\[lab_features\])(?=\s|\()/i;
  if (!tableName.test(widened)) throw new Error("Lab table definition is not recognized");
  const create = widened.replace(tableName, "CREATE TABLE lab_features_widened");
  const objects = db
    .prepare<[], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE tbl_name = 'lab_features' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name",
    )
    .all();
  // Generated columns remain in CREATE TABLE, but SQLite computes them rather
  // than accepting an INSERT value. Quote every writable column from the DB.
  const columns = db
    .prepare<[], { name: string; hidden: number }>("PRAGMA table_xinfo(lab_features)")
    .all()
    .filter((column) => column.hidden === 0)
    .map((column) => `"${column.name.replaceAll('"', '""')}"`)
    .join(", ");
  db.transaction(() => {
    db.exec(create);
    db.exec(`INSERT INTO lab_features_widened (${columns}) SELECT ${columns} FROM lab_features`);
    db.exec("DROP TABLE lab_features");
    db.exec("ALTER TABLE lab_features_widened RENAME TO lab_features");
    for (const object of objects) db.exec(object.sql);
  })();
}

/**
 * Admit the `recordings` experiment into an existing `lab_features` table,
 * whose CHECK named only the first three, and opt in an install that has
 * already recorded a conversation. No table references `lab_features`, so the
 * rebuild runs inside the migration's transaction.
 */
export function addRecordingsLabFeature(db: Database.Database): void {
  const table = db
    .prepare<[], { sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lab_features'",
    )
    .get();
  if (table && !table.sql.includes("'recordings'")) {
    db.exec("ALTER TABLE lab_features RENAME TO lab_features_old");
    createLabTable(db);
    db.exec("INSERT INTO lab_features (id, enabled) SELECT id, enabled FROM lab_features_old");
    db.exec("DROP TABLE lab_features_old");
  } else if (!table) {
    createLabTable(db);
  }
  const recorded =
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recording_sessions'")
      .get() !== undefined &&
    db.prepare("SELECT 1 FROM recording_sessions LIMIT 1").get() !== undefined;
  if (recorded) initializeLabFlags(db, { recordings: true });
}

/** Insert once: subsequent restarts must preserve explicit opt-outs. */
export function initializeLabFlags(
  db: Database.Database,
  flags: Partial<Record<LabFeatureId | RetiredLabFeatureId, boolean>>,
): void {
  const insert = db.prepare("INSERT OR IGNORE INTO lab_features (id, enabled) VALUES (?, ?)");
  db.transaction(() => {
    for (const [id, enabled] of Object.entries(flags)) insert.run(id, Number(enabled));
  })();
}

export function setLabFlag(db: Database.Database, id: LabFeatureId, enabled: boolean): void {
  db.prepare(
    "INSERT INTO lab_features (id, enabled) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled",
  ).run(id, Number(enabled));
}

export function labOptIns(db: Database.Database): LabFlags {
  const flags: LabFlags = {
    brain: false,
    tasks: false,
    watches: false,
    recordings: false,
    realtimeCalling: false,
    imageUnderstanding: false,
  };
  for (const row of db
    .prepare<[], { id: LabFeatureId; enabled: number }>("SELECT id, enabled FROM lab_features")
    .all())
    if (Object.hasOwn(flags, row.id)) flags[row.id] = row.enabled === 1;
  return flags;
}

/** Effective flags require the environment gate as well as a saved opt-in. */
export function labFeatureEnabled(db: Database.Database, id: LabFeatureId): boolean {
  if (!experimentalEnabled()) return false;
  return (
    db
      .prepare<[string], { enabled: number }>("SELECT enabled FROM lab_features WHERE id = ?")
      .get(id)?.enabled === 1
  );
}

export function labFlags(db: Database.Database): LabFlags {
  const enabled = experimentalEnabled();
  const flags = labOptIns(db);
  return {
    brain: enabled && flags.brain,
    tasks: enabled && flags.tasks,
    watches: enabled && flags.watches,
    recordings: enabled && flags.recordings,
    realtimeCalling: enabled && flags.realtimeCalling,
    imageUnderstanding: enabled && flags.imageUnderstanding,
  };
}
