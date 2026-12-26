// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How much of an item's content a document holds, and which of two readings
 * of one item stays.
 *
 * A source reads its items again for many reasons, and a later read can bring
 * less than an earlier one did: no OCR model answers, a file is gone from the
 * server, a listing arrives before the bodies. What was read once is worth
 * more than a line saying it could not be read, so the weaker reading of an
 * unchanged item is set aside here, once, for every source.
 *
 * A source says how much it read in `metadata.contentState`. Rows and
 * collectors that do not carry it are read by what they always carried.
 */

import { documentContinuationProblem } from "@omnesis/types";
import type { DocumentInput, DocumentContentState } from "@omnesis/types";
import type Database from "better-sqlite3";

type Db = Database.Database;

const STRENGTH: Record<DocumentContentState | "full", number> = {
  pending: 0,
  description: 1,
  partial: 2,
  full: 3,
};

/** The two kinds of document whose content is a file's. */
const FILE_DOCUMENT_TYPES = new Set<unknown>(["attachment", "file"]);

interface ReadableMetadata {
  contentState?: unknown;
  documentType?: unknown;
  lowSignal?: unknown;
  extra?: unknown;
}

/**
 * What a document says it holds. Without `contentState`: a text whose OCR did
 * not finish is partial, and a file marked `lowSignal` that carries no hash of
 * extracted text is a description, since every extracted text has one.
 */
export function documentContentState(
  metadata: ReadableMetadata,
  extractedContentHash: string | null | undefined,
): DocumentContentState | "full" {
  const declared = metadata.contentState;
  if (declared === "pending" || declared === "description" || declared === "partial") {
    return declared;
  }
  if ((metadata.extra as { ocrIncomplete?: unknown } | undefined)?.ocrIncomplete === true) {
    return "partial";
  }
  if (
    metadata.lowSignal === true &&
    !extractedContentHash &&
    FILE_DOCUMENT_TYPES.has(metadata.documentType)
  ) {
    return "description";
  }
  return "full";
}

/** The id whose stored row speaks for a document: its whole's, for a later part. */
export function readingExternalId(document: DocumentInput): string {
  const continuation = document.continuation;
  return continuation !== undefined &&
    documentContinuationProblem(document.externalId, continuation) === null
    ? continuation.of
    : document.externalId;
}

/** What a document that arrives says it holds. */
export function incomingState(document: DocumentInput): DocumentContentState | "full" {
  // Only a first part carries the hash of the extracted text, so a later part
  // without one says nothing by it.
  const laterPart = readingExternalId(document) !== document.externalId;
  return documentContentState(
    document.metadata,
    laterPart ? "part" : document.extractedContentHash,
  );
}

/** Whether one reading holds less of a file than another. */
export function readingIsWeaker(
  a: DocumentContentState | "full",
  b: DocumentContentState | "full",
): boolean {
  return STRENGTH[a] < STRENGTH[b];
}

export interface StoredReading {
  id: string;
  state: DocumentContentState | "full";
  sourceUpdatedAt: string;
  /** The hash of the file's whole extracted text; null where none was extracted. */
  extractedContentHash: string | null;
}

export function readStoredReading(
  db: Db,
  document: Pick<DocumentInput, "providerId" | "sourceId">,
  externalId: string,
  streamId: string,
): StoredReading | null {
  const row = db
    .prepare<
      [string, string, string, string],
      {
        id: string;
        metadata: string;
        extracted_content_hash: string | null;
        source_updated_at: string;
      }
    >(
      `SELECT id, metadata, extracted_content_hash, source_updated_at FROM documents
        WHERE provider_id = ? AND source_id = ? AND external_id = ? AND stream_id = ?`,
    )
    .get(document.providerId, document.sourceId, externalId, streamId);
  if (!row) return null;
  return {
    id: row.id,
    state: documentContentState(parseMetadata(row.metadata), row.extracted_content_hash),
    sourceUpdatedAt: row.source_updated_at,
    extractedContentHash: row.extracted_content_hash,
  };
}

function parseMetadata(raw: string): ReadableMetadata {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The stored reading a document must not replace, or null when it may be
 * written: the stored one holds more of the same content.
 *
 * The content is the same when the item's date is, and always for an
 * attachment, whose id is worked out from the file. A `pending` document
 * brings no content at all, so its date does not matter. The parts of a split
 * text are judged by their first part, so a shorter reading neither replaces
 * nor adds to nor retires any part of a longer one.
 *
 * Only a document that says it is weak costs a lookup.
 */
export function strongerStoredReading(
  db: Db,
  document: DocumentInput,
  streamId: string,
): StoredReading | null {
  const state = incomingState(document);
  if (state === "full") return null;
  const stored = readStoredReading(db, document, readingExternalId(document), streamId);
  if (!stored || !readingIsWeaker(state, stored.state)) return null;
  const sameContent =
    state === "pending" ||
    document.metadata.documentType === "attachment" ||
    stored.sourceUpdatedAt === document.sourceUpdatedAt;
  return sameContent ? stored : null;
}

/**
 * Record where an item sits now, for one whose reading was set aside: its
 * stored documents, every part of them, move to the partition it was read in.
 */
export function moveStoredReading(db: Db, documentId: string, partitionKey: string): void {
  db.prepare(
    `UPDATE documents SET partition_key = $partition
      WHERE partition_key IS NOT $partition
        AND (id = $id OR id IN (
          SELECT part.document_id FROM document_continuations own
            JOIN document_continuations part
              ON part.source_id = own.source_id AND part.stream_id = own.stream_id
             AND part.base_external_id = own.base_external_id
           WHERE own.document_id = $id))`,
  ).run({ partition: partitionKey, id: documentId });
}
