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

import { isDeepStrictEqual } from "node:util";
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

/** What only a reading of the content can say, so it stays with the stored content. */
const CONTENT_METADATA = [
  "contentState",
  "lowSignal",
  "people",
  "selfAuthoredText",
  "vocabularyText",
];
const CONTENT_EXTRAS = ["links", "ocr", "ocrIncomplete", "ocrPageCount", "pages", "truncated"];

export interface KeptReading {
  document: DocumentInput;
  partitionKey: string;
  sourceUrl: string | null;
  sourceVersion: number;
  now: string;
  /** False where the hosts of a replica settle between them whose details stay. */
  updateDetails: boolean;
}

/** A stored document whose details a set-aside reading changed. */
export interface RefreshedDocument {
  id: string;
  externalId: string;
  metadata: string;
  sourceVersion: number;
}

/**
 * Keep the content of a stored reading and take the rest from the weaker one:
 * the partition and the folder the item sits in, its title, its link and the
 * other details its source gave. Filters decide what a reader may see from
 * those, so they follow the item even when its content could not be read. The
 * parts of a split text all follow the first part of what arrived.
 */
export function refreshStoredReading(
  db: Db,
  stored: StoredReading,
  kept: KeptReading,
): RefreshedDocument[] {
  const { document, partitionKey } = kept;
  if (!kept.updateDetails || readingExternalId(document) !== document.externalId) {
    db.prepare(
      `UPDATE documents SET partition_key = ? WHERE partition_key IS NOT ? AND id IN (${READING_IDS})`,
    ).run(partitionKey, partitionKey, stored.id, stored.id);
    return [];
  }
  const rows = db
    .prepare<
      [string, string],
      {
        id: string;
        external_id: string;
        title: string;
        metadata: string;
        source_url: string | null;
        partition_key: string;
        source_version: number;
      }
    >(
      `SELECT id, external_id, title, metadata, source_url, partition_key, source_version
         FROM documents WHERE id IN (${READING_IDS})`,
    )
    .all(stored.id, stored.id);
  const title = rows.find((row) => row.id === stored.id)?.title ?? document.title;
  const move = db.prepare(
    "UPDATE documents SET partition_key = ?, source_version = ? WHERE id = ?",
  );
  // The markers of work whose inputs these are; the content did not change.
  const rewrite = db.prepare(
    `UPDATE documents SET
       partition_key = ?, source_version = ?, title = ?, metadata = ?, source_url = ?,
       updated_at = ?, links_extracted_at = NULL, vocabulary_processed_at = NULL,
       vocabulary_revision = vocabulary_revision + 1
     WHERE id = ?`,
  );
  const refreshed: RefreshedDocument[] = [];
  for (const row of rows) {
    const sourceVersion = Math.max(row.source_version, kept.sourceVersion);
    // A later part is titled after the whole.
    const newTitle = row.title.startsWith(title)
      ? document.title + row.title.slice(title.length)
      : row.title;
    const before = parseMetadata(row.metadata) as Record<string, unknown>;
    const after = detailsFrom(before, document.metadata as unknown as Record<string, unknown>);
    const unchanged =
      newTitle === row.title &&
      kept.sourceUrl === row.source_url &&
      isDeepStrictEqual(after, before);
    if (unchanged) {
      if (row.partition_key === partitionKey && row.source_version === sourceVersion) continue;
      move.run(partitionKey, sourceVersion, row.id);
    } else {
      rewrite.run(
        partitionKey,
        sourceVersion,
        newTitle,
        JSON.stringify(after),
        kept.sourceUrl,
        kept.now,
        row.id,
      );
    }
    refreshed.push({
      id: row.id,
      externalId: row.external_id,
      metadata: unchanged ? row.metadata : JSON.stringify(after),
      sourceVersion,
    });
  }
  return refreshed;
}

/** The ids of a stored reading: its own document's, and those of every part of a split text. */
const READING_IDS = `
  SELECT ? UNION
  SELECT part.document_id FROM document_continuations own
    JOIN document_continuations part
      ON part.source_id = own.source_id AND part.stream_id = own.stream_id
     AND part.base_external_id = own.base_external_id
   WHERE own.document_id = ?`;

/** Stored metadata with the details of an incoming one, without what speaks for the content. */
function detailsFrom(
  stored: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const { extra, ...details } = withoutKeys(incoming, CONTENT_METADATA);
  const merged: Record<string, unknown> = { ...stored, ...details };
  if (extra !== null && typeof extra === "object") {
    merged.extra = {
      ...(stored.extra as Record<string, unknown> | undefined),
      ...withoutKeys(extra as Record<string, unknown>, CONTENT_EXTRAS),
    };
  }
  return merged;
}

/** A copy without `keys`, nor any key whose value JSON would leave out. */
function withoutKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([key, value]) => value !== undefined && !keys.includes(key)),
  );
}
