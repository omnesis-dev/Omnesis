// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { invalidateFilterIdentifierProjections } from "./migration-filter-identifier-projection.js";

test("is a permanent keyed migration that never resets source cursors", () => {
  expect(
    KEYED_MIGRATIONS.find(
      (migration) => migration.key === "2026-12-09-filter-identifier-projection",
    ),
  ).toMatchObject({ up: invalidateFilterIdentifierProjections, invalidatesSourceCursors: false });
});

test("only invalidates account headers, preserves stored content and cursors, and is idempotent", () => {
  const db = new Database(":memory:");
  try {
    // An earlier order may not yet have created the projection store.
    invalidateFilterIdentifierProjections(db);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([]);
    db.exec(`CREATE TABLE document_filter_value_sources (source_id TEXT PRIMARY KEY, declaration TEXT NOT NULL);
      CREATE TABLE documents (id TEXT PRIMARY KEY, content TEXT NOT NULL);
      CREATE TABLE sync_state (source_id TEXT PRIMARY KEY, cursor TEXT NOT NULL);
      INSERT INTO document_filter_value_sources VALUES ('ledger:demo', 'legacy-reader');
      INSERT INTO documents VALUES ('record-1', 'Workshop notes');
      INSERT INTO sync_state VALUES ('ledger:demo', '{"position":42}');`);
    const documents = db.prepare("SELECT * FROM documents").all();
    const cursors = db.prepare("SELECT * FROM sync_state").all();
    for (let i = 0; i < 2; i++) {
      invalidateFilterIdentifierProjections(db);
      expect(db.prepare("SELECT * FROM document_filter_value_sources").all()).toEqual([
        { source_id: "ledger:demo", declaration: "" },
      ]);
      expect(db.prepare("SELECT * FROM documents").all()).toEqual(documents);
      expect(db.prepare("SELECT * FROM sync_state").all()).toEqual(cursors);
    }
  } finally {
    db.close();
  }
});
