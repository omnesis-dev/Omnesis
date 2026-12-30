// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDocumentItemTables } from "./document-items.js";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { runSchemaSetup } from "./schema.js";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => db.close());

function migration(key = "2026-12-14-document-items") {
  const found = KEYED_MIGRATIONS.filter((m) => m.key === key);
  expect(found).toHaveLength(1);
  return found[0]!;
}

function columns(table: string): string[] {
  return db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((row) => row.name);
}

function indexes(table: string): string[] {
  return db
    .prepare<[string], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name LIKE 'idx_%' ORDER BY name",
    )
    .all(table)
    .map((row) => row.name);
}

const TRANSCRIBED = "2026-12-30-document-item-transcribed";

describe("document items migration", () => {
  it("is registered once without invalidating source cursors", () => {
    expect(migration().invalidatesSourceCursors).toBe(false);
    expect(migration(TRANSCRIBED).invalidatesSourceCursors).toBe(false);
  });

  it("is part of a fresh schema", () => {
    runSchemaSetup(db);
    expect(columns("document_items")).toEqual([
      "document_id",
      "item_id",
      "at_ms",
      "author",
      "flags",
      "parent_item_id",
      "parent_external_id",
      "fingerprint",
      "row_hash",
      "transcribed",
    ]);
    expect(columns("document_item_layouts")).toEqual([
      "document_id",
      "content_hash",
      "items_hash",
      "item_count",
      "layout",
      "changed_at",
    ]);
    expect(columns("document_continuations")).toEqual([
      "document_id",
      "provider_id",
      "source_id",
      "stream_id",
      "base_external_id",
      "part",
      "parts",
    ]);
    expect(indexes("document_items")).toEqual([
      "idx_document_items_item",
      "idx_document_items_parent",
    ]);
    expect(indexes("document_continuations")).toEqual(["idx_document_continuations_base"]);
  });

  it("ties every table to its document, so deleting the document removes the rows", () => {
    runSchemaSetup(db);
    for (const table of ["document_items", "document_item_layouts", "document_continuations"]) {
      expect(
        db
          .prepare<[string], { table: string; from: string; to: string; on_delete: string }>(
            'SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list(?)',
          )
          .all(table),
      ).toEqual([{ table: "documents", from: "document_id", to: "id", on_delete: "CASCADE" }]);
    }
  });

  it("creates the same tables on a database that predates them", () => {
    runSchemaSetup(db);
    const shape = () =>
      db
        .prepare<[], { name: string; sql: string }>(
          `SELECT name, sql FROM sqlite_master
            WHERE tbl_name IN ('document_items', 'document_item_layouts', 'document_continuations')
            ORDER BY name`,
        )
        .all();
    const fresh = shape();
    db.exec(
      "DROP TABLE document_items; DROP TABLE document_item_layouts; DROP TABLE document_continuations",
    );
    expect(shape()).toEqual([]);
    migration().up(db);
    migration(TRANSCRIBED).up(db);
    expect(shape()).toEqual(fresh);
  });

  it("adds the transcribed mark to stored rows as not set, once, and only where the table exists", () => {
    expect(() => migration(TRANSCRIBED).up(db)).not.toThrow();
    db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY)");
    db.exec("INSERT INTO documents VALUES ('doc-1')");
    createDocumentItemTables(db);
    db.prepare(
      `INSERT INTO document_items (document_id, item_id, at_ms, fingerprint, row_hash)
       VALUES ('doc-1', 'm1', 1, 'f', 'h')`,
    ).run();
    migration(TRANSCRIBED).up(db);
    migration(TRANSCRIBED).up(db);
    expect(db.prepare("SELECT item_id, row_hash, transcribed FROM document_items").all()).toEqual([
      { item_id: "m1", row_hash: "h", transcribed: 0 },
    ]);
  });

  it("keeps the rows of a database that already has the tables", () => {
    db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY)");
    db.exec("INSERT INTO documents VALUES ('doc-1')");
    createDocumentItemTables(db);
    db.prepare(
      `INSERT INTO document_items (document_id, item_id, at_ms, fingerprint, row_hash)
       VALUES ('doc-1', 'm1', 1, 'f', 'h')`,
    ).run();
    db.prepare(
      `INSERT INTO document_item_layouts
         (document_id, content_hash, items_hash, item_count, layout, changed_at)
       VALUES ('doc-1', 'c', 'i', 1, '[["m1",0,1,null,null]]', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO document_continuations
         (document_id, provider_id, source_id, stream_id, base_external_id, part, parts)
       VALUES ('doc-1', 'example', 'example:one', '', 'day', 1, 2)`,
    ).run();
    migration().up(db);
    migration().up(db);
    expect(db.prepare("SELECT document_id, item_id FROM document_items").all()).toEqual([
      { document_id: "doc-1", item_id: "m1" },
    ]);
    expect(db.prepare("SELECT item_count FROM document_item_layouts").all()).toEqual([
      { item_count: 1 },
    ]);
    expect(db.prepare("SELECT part, parts FROM document_continuations").all()).toEqual([
      { part: 1, parts: 2 },
    ]);
  });
});
