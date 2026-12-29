// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { readSamePictureLinks, setSamePictureLinks } from "./same-picture-links.js";
import { runSchemaSetup } from "./schema.js";

const NOW = "2026-03-04T09:00:00.000Z";
let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  for (const id of ["chat", "email", "photo"]) {
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
         metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'p', 's', ?, ?, '', ?, '{}', ?, ?, ?, ?)`,
    ).run(id, id, id, id, NOW, NOW, NOW, NOW);
  }
});
afterEach(() => db.close());

const links = () =>
  Object.fromEntries(
    [...readSamePictureLinks(db, ["chat", "email", "photo"])].map(([id, to]) => [id, to.sort()]),
  );
const rows = () =>
  db.prepare("SELECT COUNT(*) AS n FROM document_links WHERE link_type = 'same-picture'").get();

test("a pair has one row, read from either end", () => {
  setSamePictureLinks(db, [{ documentId: "chat", others: ["photo"] }]);
  expect(links()).toEqual({ chat: ["photo"], photo: ["chat"] });
  // Working out the other end as well adds nothing.
  setSamePictureLinks(db, [{ documentId: "photo", others: ["chat"] }]);
  expect(rows()).toEqual({ n: 1 });
  expect(db.prepare("SELECT provenance_kind AS kind FROM document_links").get()).toEqual({
    kind: "cross-source-derived",
  });
});

test("a document ends with exactly the links given, whichever end wrote the earlier ones", () => {
  setSamePictureLinks(db, [
    { documentId: "chat", others: ["photo"] },
    { documentId: "email", others: ["chat", "photo"] },
  ]);
  setSamePictureLinks(db, [{ documentId: "photo", others: [] }]);
  expect(links()).toEqual({ chat: ["email"], email: ["chat"] });
});

test("links of other kinds are left alone, and a deleted document gets none", () => {
  db.prepare(
    `INSERT INTO document_links
       (source_doc_id, link_type, raw_target, normalized_target, target_doc_id, created_at)
     VALUES ('photo', 'url', 'x', 'x', 'chat', ?)`,
  ).run(NOW);
  setSamePictureLinks(db, [{ documentId: "photo", others: ["chat", "gone"] }]);
  setSamePictureLinks(db, [{ documentId: "gone", others: ["chat"] }]);
  expect(links()).toEqual({ chat: ["photo"], photo: ["chat"] });
  setSamePictureLinks(db, [{ documentId: "photo", others: [] }]);
  expect(db.prepare("SELECT link_type AS type FROM document_links").all()).toEqual([
    { type: "url" },
  ]);
});
