// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import {
  packedPictureDocumentIds,
  pictureDocumentsAmong,
  unpackDocumentIds,
} from "./picture-documents.js";
import { runSchemaSetup } from "./schema.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
});
afterEach(() => db.close());

function put(id: string, metadata: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO documents
       (id, provider_id, source_id, external_id, title, content, content_hash, metadata,
        source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'p', 's:1', ?, 't', 'c', 'h', ?, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
  ).run(id, id, JSON.stringify(metadata));
}

const pictures = () => unpackDocumentIds(packedPictureDocumentIds(db)).sort();

test("lists photos, screenshots and image files, and nothing that only has a picture", () => {
  expect(pictures()).toEqual([]);
  put("photo", { documentType: "photo" });
  put("screenshot", { documentType: "screenshot" });
  put("attachment", { documentType: "attachment", extra: { mimeType: "IMAGE/PNG" } });
  put("pdf", { documentType: "file", extra: { mimeType: "application/pdf" } });
  put("video", { documentType: "attachment", extra: { mimeType: "video/mp4" } });
  put("page", { documentType: "web-page" });
  put("bare", {});
  expect(pictures()).toEqual(["attachment", "photo", "screenshot"]);
  expect(pictureDocumentsAmong(db, ["photo", "pdf", "gone"])).toEqual(new Set(["photo"]));
  db.prepare("DELETE FROM documents WHERE id = 'photo'").run();
  expect(pictures()).toEqual(["attachment", "screenshot"]);
});

test("an installation that lacks the index gets it, and the migration may run twice", () => {
  put("photo", { documentType: "photo" });
  db.exec("DROP INDEX idx_documents_pictures");
  const { up } = KEYED_MIGRATIONS.find(({ key }) => key === "2026-12-28-picture-documents")!;
  up(db);
  up(db);
  expect(pictures()).toEqual(["photo"]);
});
