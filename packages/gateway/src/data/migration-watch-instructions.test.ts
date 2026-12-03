// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { createWatchInstructionsTable } from "./migration-watch-instructions.js";
import { runSchemaSetup } from "./schema.js";

let db: Database.Database;

function columns(table: string): string[] {
  return db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((row) => row.name);
}

beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => db.close());

describe("watch instructions", () => {
  it("is registered once without invalidating source cursors", () => {
    expect(
      KEYED_MIGRATIONS.filter((migration) => migration.key === "2026-12-03-watch-instructions"),
    ).toEqual([
      expect.objectContaining({
        invalidatesSourceCursors: false,
        up: createWatchInstructionsTable,
      }),
    ]);
  });

  it("is skipped until the access tables exist, then made once", () => {
    createWatchInstructionsTable(db);
    expect(columns("watch_instructions")).toEqual([]);
    db.exec("CREATE TABLE access_grants (id TEXT PRIMARY KEY)");
    createWatchInstructionsTable(db);
    createWatchInstructionsTable(db);
    expect(columns("watch_instructions")).toEqual([
      "watch_id",
      "access_grant_id",
      "instructions",
      "prefer",
      "change_id",
      "change_instructions",
      "change_prefer",
      "change_requested_at",
      "created_at",
      "updated_at",
    ]);
  });

  it("is part of a fresh schema, and accepts only the two preferences", () => {
    runSchemaSetup(db);
    db.pragma("foreign_keys = OFF");
    const insert = db.prepare(
      `INSERT INTO watch_instructions (watch_id, access_grant_id, prefer, created_at, updated_at)
       VALUES (?, 'grant-a', ?, 1, 1)`,
    );
    insert.run("watch-1", "fresh_run");
    insert.run("watch-2", "same_conversation");
    insert.run("watch-3", null);
    expect(() => insert.run("watch-4", "whenever")).toThrow(/CHECK/);
  });
});
