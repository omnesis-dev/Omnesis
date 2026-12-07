// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { KEYED_MIGRATIONS, runMigrations } from "./migrations.js";
import { runSchemaSetup } from "./schema.js";
import type { Db } from "./types.js";

const KEY = "2026-12-07-watch-activity-by-watch";
const INDEXES = [
  "idx_mcp_events_watch",
  "idx_access_audit_events_watch_calls_by_watch",
  "idx_access_audit_events_watch_decisions_by_watch",
];

const present = (db: Db): string[] =>
  INDEXES.filter(
    (name) =>
      db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name) !==
      undefined,
  );

/** A database at the head of the chain as a build before this migration left it. */
function beforeTheMigration(): Db {
  const db = new Database(":memory:") as unknown as Db;
  runSchemaSetup(db);
  runMigrations(db);
  for (const name of INDEXES) db.exec(`DROP INDEX IF EXISTS ${name}`);
  db.prepare("DELETE FROM applied_migrations WHERE key = ?").run(KEY);
  expect(present(db)).toEqual([]);
  return db;
}

describe("the watch activity by watch migration", () => {
  test("is on the keyed list", () => {
    expect(KEYED_MIGRATIONS.some((migration) => migration.key === KEY)).toBe(true);
  });

  test("adds the indexes to a database without them, once", () => {
    const db = beforeTheMigration();
    try {
      runMigrations(db);
      expect(present(db)).toEqual(INDEXES);
      runMigrations(db);
      const applied = db
        .prepare<[string], { n: number }>(
          "SELECT COUNT(*) AS n FROM applied_migrations WHERE key = ?",
        )
        .get(KEY)!.n;
      expect(applied).toBe(1);
      // Run on its own twice, it changes nothing.
      const migration = KEYED_MIGRATIONS.find((candidate) => candidate.key === KEY)!;
      migration.up(db);
      migration.up(db);
      expect(present(db)).toEqual(INDEXES);
    } finally {
      db.close();
    }
  });
});
