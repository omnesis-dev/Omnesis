// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOCUMENT_CONTINUATION_MAX_PARTS, continuationExternalIds } from "@omnesis/types";
import type { DocumentInput } from "@omnesis/types";

/**
 * The record a file source keeps of the files that are not one ordinary
 * document, by file id: how many documents a file's text took when more than
 * one, or {@link MULTIPART_TOO_LARGE} for a file too large to read. A source
 * that never reads an unchanged file again has no other memory of a file's
 * further documents, so this is what names them when the file is deleted or
 * listed as present.
 */
export type MultipartRecord = Record<string, number>;

/** In a {@link MultipartRecord}: a file larger than the source reads. */
export const MULTIPART_TOO_LARGE = 0;

/** What reading one listed file came to. */
export type MultipartFileOutcome =
  /** The file's documents: one, or the parts of a text too long for one. */
  | { kind: "documents"; fileId: string; documents: DocumentInput[] }
  /** Larger than the source reads; nothing was read. */
  | { kind: "too-large"; fileId: string }
  /**
   * Not a file the source indexes, or one with no text to index. `failed`
   * when it could not be downloaded or read, so whether it holds any is not
   * known.
   */
  | { kind: "none"; fileId?: string; failed?: boolean };

/**
 * A cursor's record as a working copy, keeping only the entries that read
 * cleanly: a whole count from 2 to {@link DOCUMENT_CONTINUATION_MAX_PARTS},
 * or the too-large marker. A corrupt count is dropped here, before anything
 * is sized by it.
 */
export function readMultipartRecord(stored: unknown): MultipartRecord {
  const out: MultipartRecord = {};
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return out;
  for (const [fileId, parts] of Object.entries(stored)) {
    if (
      parts === MULTIPART_TOO_LARGE ||
      (typeof parts === "number" &&
        Number.isSafeInteger(parts) &&
        parts >= 2 &&
        parts <= DOCUMENT_CONTINUATION_MAX_PARTS)
    ) {
      out[fileId] = parts;
    }
  }
  return out;
}

/** How many documents the record says a file is stored as; a file too large to read has none. */
export function storedPartCount(record: MultipartRecord, fileId: string): number {
  if (!Object.hasOwn(record, fileId)) return 1;
  return record[fileId] ?? 1;
}

/** Every document id the files stand for: a file's own, then its further documents'. */
export function multipartDocumentIds(fileIds: Iterable<string>, record: MultipartRecord): string[] {
  const ids: string[] = [];
  for (const fileId of fileIds) {
    ids.push(...continuationExternalIds(fileId, Math.max(1, storedPartCount(record, fileId))));
  }
  return ids;
}

/** How many files the record names as too large to read. */
export function tooLargeFileCount(record: MultipartRecord): number {
  let count = 0;
  for (const parts of Object.values(record)) if (parts === MULTIPART_TOO_LARGE) count += 1;
  return count;
}

/**
 * Fold what a page's files came to into the documents to send, the stored
 * documents that no longer exist, and the record.
 *
 * A file read again as fewer documents than before needs nothing named: its
 * documents declare how many there now are (one that fits declares part 1 of
 * 1), and the gateway retires the stored ones past that. A file that became too large to read is written as
 * nothing, so nothing would tell the gateway; it keeps its first document, as
 * a one-document file does, and its later ones are named for deletion here,
 * since the record keeps no count for it from now on. A file read as nothing
 * keeps its count: its documents are still stored until the file is deleted.
 * At most `maxRecordedSkips` too-large files are recorded; past that the
 * count reported to the operator is a floor.
 */
export function settleMultipartOutcomes(
  outcomes: readonly MultipartFileOutcome[],
  record: MultipartRecord,
  maxRecordedSkips: number,
): { documents: DocumentInput[]; deletedExternalIds: string[] } {
  const documents: DocumentInput[] = [];
  const deletedExternalIds: string[] = [];
  let recordedSkips = tooLargeFileCount(record);
  const dropLaterParts = (fileId: string): void => {
    const stored = storedPartCount(record, fileId);
    if (stored > 1) deletedExternalIds.push(...continuationExternalIds(fileId, stored).slice(1));
  };
  for (const outcome of outcomes) {
    if (outcome.fileId === undefined) continue;
    const { fileId } = outcome;
    if (outcome.kind === "documents") {
      const parts = outcome.documents.length;
      if (parts > DOCUMENT_CONTINUATION_MAX_PARTS) {
        throw new RangeError(`${fileId} was read as ${parts} documents`);
      }
      documents.push(...outcome.documents);
      if (record[fileId] === MULTIPART_TOO_LARGE) recordedSkips -= 1;
      if (parts > 1) record[fileId] = parts;
      else delete record[fileId];
    } else if (outcome.kind === "too-large") {
      if (record[fileId] === MULTIPART_TOO_LARGE) continue;
      dropLaterParts(fileId);
      if (recordedSkips < maxRecordedSkips) {
        record[fileId] = MULTIPART_TOO_LARGE;
        recordedSkips += 1;
      } else {
        delete record[fileId];
      }
    } else if (record[fileId] === MULTIPART_TOO_LARGE) {
      delete record[fileId];
      recordedSkips -= 1;
    }
  }
  return { documents, deletedExternalIds };
}

/**
 * The most encoded bytes of documents one sync page carries by default.
 *
 * A page is sent to the gateway as one JSON body, which is built as one
 * string, and V8 refuses a string past about 512 Mi characters. Long texts
 * now come back as many documents each, so a listing page of large files
 * could exceed that and never commit. This is far below it, and below what is
 * reasonable to hold and send at once.
 */
export const DEFAULT_PAGE_DOCUMENT_BYTES = 32 * 1024 * 1024;

/**
 * The bytes `value` takes encoded as JSON, as UTF-8: what it adds to a
 * request body built with `JSON.stringify`. UTF-8 never takes fewer bytes
 * than a string has UTF-16 units, so this also bounds the body's length as a
 * string.
 */
export function encodedJsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  return json === undefined ? 0 : Buffer.byteLength(json, "utf8");
}

/** The encoded bytes the documents a file came to add to a page. */
export function multipartOutcomeBytes(outcome: MultipartFileOutcome): number {
  if (outcome.kind !== "documents") return 0;
  let bytes = 0;
  // One separating comma per document in the page's array.
  for (const document of outcome.documents) bytes += encodedJsonBytes(document) + 1;
  return bytes;
}

/**
 * Read `items` in order, `concurrency` at a time, until what has been read
 * would take the page past `maxBytes`.
 *
 * The first item is always kept, so a page always makes progress. Reading
 * stops at the first item that does not fit; it and everything after it are
 * left for the next page, and reads already in flight for them are
 * discarded. `taken` is how many items, from the start, `outcomes` holds.
 * A failed read rejects only when it is reached in order, so a read the page
 * would not have kept never fails it.
 */
export async function readWithinBudget<I, O>(
  items: readonly I[],
  read: (item: I) => Promise<O>,
  sizeOf: (outcome: O) => number,
  options: { maxBytes: number; concurrency: number },
): Promise<{ outcomes: O[]; taken: number }> {
  const concurrency = Math.max(1, options.concurrency);
  type Settled = { ok: true; value: O } | { ok: false; error: unknown };
  const inFlight: Promise<Settled>[] = [];
  let next = 0;
  const launch = (): void => {
    while (next < items.length && inFlight.length < concurrency) {
      const item = items[next] as I;
      next += 1;
      // Settled at once, so a read that fails while an earlier one is
      // awaited is never an unhandled rejection.
      inFlight.push(
        read(item).then(
          (value): Settled => ({ ok: true, value }),
          (error: unknown): Settled => ({ ok: false, error }),
        ),
      );
    }
  };
  const outcomes: O[] = [];
  let used = 0;
  launch();
  while (inFlight.length > 0) {
    const settled = await (inFlight.shift() as Promise<Settled>);
    if (!settled.ok) throw settled.error;
    const size = sizeOf(settled.value);
    if (outcomes.length > 0 && used + size > options.maxBytes) break;
    outcomes.push(settled.value);
    used += size;
    launch();
  }
  return { outcomes, taken: outcomes.length };
}
