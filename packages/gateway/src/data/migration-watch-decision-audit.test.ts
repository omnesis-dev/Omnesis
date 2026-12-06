// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { KEYED_MIGRATIONS, runMigrations } from "./migrations.js";
import { runSchemaSetup } from "./schema.js";
import type { Db } from "./types.js";

const KEY = "2026-12-06-watch-decision-audit";
const INDEX = "idx_access_audit_events_watch_decisions";

const hasIndex = (db: Db): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(INDEX) !==
  undefined;

/** A database at the head of the chain as a build before this migration left it. */
function beforeTheMigration(): Db {
  const db = new Database(":memory:") as unknown as Db;
  runSchemaSetup(db);
  runMigrations(db);
  db.exec(`DROP INDEX IF EXISTS ${INDEX}`);
  db.prepare("DELETE FROM applied_migrations WHERE key = ?").run(KEY);
  expect(hasIndex(db)).toBe(false);
  return db;
}

describe("the watch decision audit migration", () => {
  test("is on the keyed list", () => {
    expect(KEYED_MIGRATIONS.some((migration) => migration.key === KEY)).toBe(true);
  });

  test("adds the index to a database without it, and a second run changes nothing", () => {
    const db = beforeTheMigration();
    try {
      runMigrations(db);
      expect(hasIndex(db)).toBe(true);
      runMigrations(db);
      expect(hasIndex(db)).toBe(true);
      const applied = db
        .prepare<[string], { n: number }>(
          "SELECT COUNT(*) AS n FROM applied_migrations WHERE key = ?",
        )
        .get(KEY)!.n;
      expect(applied).toBe(1);
    } finally {
      db.close();
    }
  });

  test("runs twice in a row on its own without failing", () => {
    const db = beforeTheMigration();
    try {
      const migration = KEYED_MIGRATIONS.find((candidate) => candidate.key === KEY)!;
      migration.up(db);
      migration.up(db);
      expect(hasIndex(db)).toBe(true);
    } finally {
      db.close();
    }
  });

  test("the Audit page's read of owner decisions goes through the index", () => {
    const db = beforeTheMigration();
    try {
      runMigrations(db);
      const plan = db
        .prepare<[], { detail: string }>(
          `EXPLAIN QUERY PLAN
           SELECT id FROM access_audit_events
            WHERE event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept')
            ORDER BY occurred_at DESC, id DESC LIMIT 20`,
        )
        .all()
        .map((row) => row.detail)
        .join(" | ");
      expect(plan).toContain(INDEX);
    } finally {
      db.close();
    }
  });
});
