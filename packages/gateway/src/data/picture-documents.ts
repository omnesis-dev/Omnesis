// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which documents are pictures: a photo or a screenshot, or a file whose type
 * is an image. A web page or a video has a picture too, but is not one.
 */

import type { Db } from "./types.js";

/** One text for the index and every query, so the index can serve each of them. */
const IS_PICTURE = `(json_extract(metadata, '$.documentType') IN ('photo', 'screenshot')
  OR json_extract(metadata, '$.extra.mimeType') LIKE 'image/%')`;

/** Holds the ids of the pictures and nothing else, so listing them reads no document. */
export function createPictureDocumentIndex(db: Db): void {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_documents_pictures ON documents(id) WHERE ${IS_PICTURE}`);
}

/** Those of `ids` that are pictures. */
export function pictureDocumentsAmong(db: Db, ids: readonly string[]): Set<string> {
  return new Set(
    db
      .prepare<string[], { id: string }>(
        `SELECT id FROM documents
          WHERE id IN (${ids.map(() => "?").join(",")}) AND ${IS_PICTURE}`,
      )
      .all(...ids)
      .map(({ id }) => id),
  );
}

/**
 * Every picture, as one string of ids that {@link unpackDocumentIds} splits.
 * A library can hold a hundred thousand of them, and one string crosses the
 * threads between the corpus and the search index far faster than a list.
 */
export function packedPictureDocumentIds(db: Db): string {
  return (
    db
      .prepare<[], { ids: string | null }>(
        `SELECT group_concat(id, char(10)) AS ids
           FROM documents INDEXED BY idx_documents_pictures WHERE ${IS_PICTURE}`,
      )
      .get()?.ids ?? ""
  );
}

export function unpackDocumentIds(packed: string): string[] {
  return packed === "" ? [] : packed.split("\n");
}

/** {@link pictureDocumentsAmong} as a list, which crosses threads. */
export function listPictureDocumentsAmong(db: Db, ids: readonly string[]): string[] {
  return [...pictureDocumentsAmong(db, ids)];
}

/** How many of `ids` are pictures. */
export function countPictureDocuments(db: Db, ids: readonly string[]): number {
  return pictureDocumentsAmong(db, ids).size;
}

/** Served by the io worker; see `scheduler/io-read-ports.ts`. */
export const PICTURE_DOCUMENT_READS = {
  packedPictureDocumentIds,
  countPictureDocuments,
  listPictureDocumentsAmong,
};
