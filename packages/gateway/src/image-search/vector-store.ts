// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The image index's tables, in the preview store's file.
 *
 * They live beside the pictures because their lifetime is the pictures':
 * triggers drop a picture's vectors when it is deleted or replaced, whichever
 * connection does it, so no delete path has to know about vectors.
 *
 * The tables are created where missing and leave the file's `user_version`
 * alone: a build that knows nothing of them still opens the store, and its
 * deletes still fire the triggers.
 *
 * Vectors are kept per model, one signed byte per dimension. The model is the
 * assignment that made them, so two models' vectors are never compared.
 */

import type Database from "better-sqlite3";

type Db = Database.Database;

export function ensureImageIndexSchema(db: Db): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS document_previews_newest
      ON document_previews (captured_at, document_id, etag);
    CREATE INDEX IF NOT EXISTS document_previews_usage
      ON document_previews (source_id, document_id, byte_length);
    CREATE TABLE IF NOT EXISTS image_vectors (
      model TEXT NOT NULL,
      document_id TEXT NOT NULL,
      etag TEXT NOT NULL,
      vector BLOB NOT NULL,
      PRIMARY KEY (model, document_id)
    );
    CREATE INDEX IF NOT EXISTS image_vectors_document ON image_vectors (document_id);
    CREATE INDEX IF NOT EXISTS image_vectors_content ON image_vectors (model, etag);
    CREATE TABLE IF NOT EXISTS image_vector_failures (
      model TEXT NOT NULL,
      document_id TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      PRIMARY KEY (model, document_id)
    );
    CREATE INDEX IF NOT EXISTS image_vector_failures_document
      ON image_vector_failures (document_id);
    CREATE TABLE IF NOT EXISTS image_index_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS image_vectors_preview_deleted
      AFTER DELETE ON document_previews BEGIN
        DELETE FROM image_vectors WHERE document_id = old.document_id;
        DELETE FROM image_vector_failures WHERE document_id = old.document_id;
      END;
    CREATE TRIGGER IF NOT EXISTS image_vectors_preview_replaced
      AFTER UPDATE OF etag ON document_previews WHEN old.etag IS NOT new.etag BEGIN
        DELETE FROM image_vectors WHERE document_id = old.document_id;
        DELETE FROM image_vector_failures WHERE document_id = old.document_id;
      END;
  `);
}

/** One signed byte per dimension, scaled so the largest value uses the whole range. */
export function quantize(vector: Float32Array): Int8Array {
  let largest = 0;
  for (const value of vector) largest = Math.max(largest, Math.abs(value));
  const scale = largest === 0 ? 0 : 127 / largest;
  return Int8Array.from(vector, (value) => Math.round(value * scale));
}
