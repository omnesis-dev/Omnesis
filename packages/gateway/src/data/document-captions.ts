// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Descriptions of pictures, written by the `image-captioner` model.
 *
 * A description belongs to the gateway, not to the source: it sits in its own
 * table beside the document, so a source that sends the document again leaves
 * it alone, and writing one changes nothing the source, the Brain or a client
 * reads as an edit of the document.
 *
 * `picture_etag` names the exact picture that was described. When the picture
 * changes, the text is emptied rather than the row deleted: `changed_at` moves
 * forward, which is how the index learns to drop the words. An empty text is
 * no description to every reader.
 */

import { CAPTION_LABEL, type DocumentCaption } from "@omnesis/types";
import { labFeatureEnabled } from "../lab/store.js";
import type { Db } from "./types.js";

export function createDocumentCaptionsTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_captions (
      document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      picture_etag TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      changed_at INTEGER NOT NULL
    ) WITHOUT ROWID
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_document_captions_changed
      ON document_captions(changed_at, document_id)
  `);
}

export interface DocumentCaptionWrite {
  documentId: string;
  text: string;
  pictureEtag: string;
  model: string;
  promptVersion: number;
  /** ISO time the model wrote it. */
  createdAt: string;
}

/** A stored row; an empty `text` is a description hidden because its picture changed. */
export interface StoredDocumentCaption extends DocumentCaption {
  documentId: string;
  pictureEtag: string;
}

/** Later than every change so far, so a reader that has passed the last one sees this one too. */
const NEXT_CHANGE =
  "MAX(CAST(unixepoch('subsec') * 1000 AS INTEGER), 1 + COALESCE((SELECT MAX(changed_at) FROM document_captions), 0))";

/** Keep a description. False when the document has gone. */
export function setDocumentCaption(db: Db, caption: DocumentCaptionWrite): boolean {
  return (
    db
      .prepare(
        `INSERT INTO document_captions
           (document_id, text, picture_etag, model, prompt_version, created_at, changed_at)
         SELECT id, ?, ?, ?, ?, ?, ${NEXT_CHANGE} FROM documents WHERE id = ?
         ON CONFLICT(document_id) DO UPDATE SET
           text = excluded.text,
           picture_etag = excluded.picture_etag,
           model = excluded.model,
           prompt_version = excluded.prompt_version,
           created_at = excluded.created_at,
           changed_at = excluded.changed_at`,
      )
      .run(
        caption.text,
        caption.pictureEtag,
        caption.model,
        caption.promptVersion,
        caption.createdAt,
        caption.documentId,
      ).changes > 0
  );
}

/**
 * Empty the descriptions of pictures that have since been replaced. Each entry
 * names the picture its document has now; a description of that picture stays.
 */
export function hideReplacedCaptions(
  db: Db,
  pictures: ReadonlyArray<{ documentId: string; etag: string }>,
): void {
  const hide = db.prepare(
    `UPDATE document_captions SET text = '', changed_at = ${NEXT_CHANGE}
      WHERE document_id = ? AND picture_etag <> ? AND text <> ''`,
  );
  db.transaction(() => {
    for (const { documentId, etag } of pictures) hide.run(documentId, etag);
  })();
}

/**
 * Have the index read a page of descriptions again, after what readers are
 * given changed. The last document of the page, or null when none is left.
 */
export function touchDocumentCaptions(db: Db, after: string, limit: number): string | null {
  const ids = db
    .prepare<[string, number], { id: string }>(
      `SELECT document_id AS id FROM document_captions
        WHERE document_id > ? ORDER BY document_id LIMIT ?`,
    )
    .all(after, limit);
  const touch = db.prepare(
    `UPDATE document_captions SET changed_at = ${NEXT_CHANGE}
      WHERE document_id = ? AND text <> ''`,
  );
  db.transaction(() => {
    for (const { id } of ids) touch.run(id);
  })();
  return ids.length < limit ? null : ids.at(-1)!.id;
}

interface CaptionRow {
  document_id: string;
  text: string;
  picture_etag: string;
  model: string;
  created_at: string;
}

/** The stored rows of `documentIds`, hidden ones included. */
export function readStoredCaptions(
  db: Db,
  documentIds: readonly string[],
): Map<string, StoredDocumentCaption> {
  const out = new Map<string, StoredDocumentCaption>();
  for (let i = 0; i < documentIds.length; i += 500) {
    const page = documentIds.slice(i, i + 500);
    const rows = db
      .prepare<string[], CaptionRow>(
        `SELECT document_id, text, picture_etag, model, created_at FROM document_captions
          WHERE document_id IN (${page.map(() => "?").join(",")})`,
      )
      .all(...page);
    for (const row of rows) {
      out.set(row.document_id, {
        documentId: row.document_id,
        text: row.text,
        pictureEtag: row.picture_etag,
        model: row.model,
        createdAt: row.created_at,
      });
    }
  }
  return out;
}

/** The descriptions readers are given, by document id: none while Image Understanding is off. */
export function readDocumentCaptions(
  db: Db,
  documentIds: readonly string[],
): Map<string, DocumentCaption> {
  const out = new Map<string, DocumentCaption>();
  if (documentIds.length === 0 || !labFeatureEnabled(db, "imageUnderstanding")) return out;
  for (const [id, { text, model, createdAt }] of readStoredCaptions(db, documentIds)) {
    if (text !== "") out.set(id, { text, model, createdAt });
  }
  return out;
}

export function readDocumentCaption(db: Db, documentId: string): DocumentCaption | undefined {
  return readDocumentCaptions(db, [documentId]).get(documentId);
}

/** Check a batch in the caller's snapshot without loading description text.
 * Even hidden rows exclude automatic links, but only visible descriptions
 * suppress the device's own line in the document body. */
export function readCaptionVisibility(db: Db, documentIds: Iterable<string>): Map<string, boolean> {
  const enabled = labFeatureEnabled(db, "imageUnderstanding");
  const read = db.prepare<[string], { bytes: number }>(
    "SELECT octet_length(text) bytes FROM document_captions WHERE document_id=?",
  );
  const states = new Map<string, boolean>();
  for (const id of new Set(documentIds)) {
    const row = read.get(id);
    if (row) states.set(id, enabled && row.bytes > 0);
  }
  return states;
}

/** Enough of a description to recognise the picture by. */
const DESCRIPTION_START_CHARS = 150;

/**
 * The descriptions as an agent reads them beside other documents, each opening
 * with the label that names its author. `start` keeps only the first words: a
 * linked document is a pointer, and its whole description is a read away.
 */
export function readLabelledDescriptions(
  db: Db,
  documentIds: readonly string[],
  extent: "whole" | "start",
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [id, { text }] of readDocumentCaptions(db, documentIds)) {
    const words = text.replace(/\s+/g, " ").trim();
    out.set(id, `${CAPTION_LABEL} ${extent === "whole" ? words : startOf(words)}`);
  }
  return out;
}

function startOf(words: string): string {
  if (words.length <= DESCRIPTION_START_CHARS) return words;
  const cut = words.slice(0, DESCRIPTION_START_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  // Languages written without spaces have no word to end on, only a character.
  const kept = lastSpace > DESCRIPTION_START_CHARS / 2 ? cut.slice(0, lastSpace) : cut;
  return `${kept.replace(/[\uD800-\uDBFF]$/, "")}…`;
}

export interface CaptionChange {
  documentId: string;
  changedAt: number;
}

/** Descriptions written or hidden after a position, oldest first, for the index to follow. */
export function listCaptionChanges(
  db: Db,
  after: { changedAt: number; documentId: string } | null,
  limit: number,
): CaptionChange[] {
  return db
    .prepare<[number, string, number], CaptionChange>(
      `SELECT document_id AS documentId, changed_at AS changedAt FROM document_captions
        WHERE (changed_at, document_id) > (?, ?)
        ORDER BY changed_at, document_id LIMIT ?`,
    )
    .all(after?.changedAt ?? 0, after?.documentId ?? "", limit);
}
