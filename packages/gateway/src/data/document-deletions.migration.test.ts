// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDocumentDeletionsTable } from "./document-deletions.js";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { runSchemaSetup } from "./schema.js";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => db.close());

function migration() {
  const found = KEYED_MIGRATIONS.filter((m) => m.key === "2026-12-02-document-deletions");
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe("document deletions migration", () => {
  it("is registered once without invalidating source cursors", () => {
    expect(migration().invalidatesSourceCursors).toBe(false);
  });

  it("is part of a fresh schema", () => {
    runSchemaSetup(db);
    const columns = db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('document_deletions')")
      .all()
      .map((row) => row.name);
    expect(columns).toEqual([
      "seq",
      "document_id",
      "provider_id",
      "source_id",
      "title",
      "content_hash",
      "metadata",
      "source_created_at",
      "people",
      "deleted_at",
    ]);
  });

  it("keeps the rows of a database that already made the table under the same key", () => {
    // A database that ran this change before it carried a key already has the
    // table and its rows; running the keyed step again must leave both alone.
    createDocumentDeletionsTable(db);
    db.prepare(
      `INSERT INTO document_deletions
         (document_id, provider_id, source_id, title, metadata, people, deleted_at)
       VALUES ('doc-1', 'example', 'example:one', 'Quarterly review', '{}', '[]', 1)`,
    ).run();
    migration().up(db);
    migration().up(db);
    expect(db.prepare("SELECT document_id, title FROM document_deletions").all()).toEqual([
      { document_id: "doc-1", title: "Quarterly review" },
    ]);
  });
});
