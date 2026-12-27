// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  incomingState,
  readStoredReading,
  readingExternalId,
  readingIsWeaker,
} from "./document-content-state.js";
import type { DocumentInput } from "@omnesis/types";
import type { Db } from "./types.js";

/**
 * What a content pass may write.
 *
 * A pass adds what the source's ordinary syncs left out; it never rewrites
 * what they stored. So a document of a pass is written when the store holds
 * none under its id, or holds one that says less of the same file, and a file
 * attached to another item only while that item is stored. An item the owner
 * deleted is refused by the writer like any other write.
 */

/**
 * The documents of a pass's page that may be written, judged on the reader
 * handle. The parts of a split text go or stay with their first part. A part
 * completes the text its first part began when an earlier request stored that
 * one, whether the first part comes again with it or not: a text cut off
 * between two requests is finished when its page is sent again, also where it
 * takes the place of a weaker reading that had as many parts.
 */
export function admitContentPassDocuments(
  db: Db,
  documents: readonly DocumentInput[],
  streamId: string,
): DocumentInput[] {
  const wholes = new Map<string, { admitted: boolean; sameText: boolean }>();
  const inPage = new Map(documents.map((document) => [document.externalId, document]));
  return documents.filter((document) => {
    const whole = readingExternalId(document);
    const laterPart = whole !== document.externalId;
    const first = inPage.get(whole);
    if (!first) return laterPart && completesStoredWhole(db, document, whole, streamId);
    let judged = wholes.get(whole);
    if (judged === undefined) {
      const stored = readStoredReading(db, first, whole, streamId);
      judged = {
        admitted: stored === null || readingIsWeaker(stored.state, incomingState(first)),
        sameText:
          stored !== null &&
          stored.extractedContentHash !== null &&
          stored.extractedContentHash === first.extractedContentHash,
      };
      wholes.set(whole, judged);
    }
    return (
      judged.admitted ||
      (laterPart && judged.sameText && completesStoredWhole(db, document, whole, streamId))
    );
  });
}

function completesStoredWhole(
  db: Db,
  document: DocumentInput,
  whole: string,
  streamId: string,
): boolean {
  const stored = db
    .prepare<[string, string, string], { parts: number }>(
      `SELECT parts FROM document_continuations
        WHERE source_id = ? AND stream_id = ? AND base_external_id = ? AND part = 1`,
    )
    .get(document.sourceId, streamId, whole);
  if (stored === undefined || stored.parts !== document.continuation?.parts) return false;
  const part = readStoredReading(db, document, document.externalId, streamId);
  if (part === null) return true;
  // The first part was replaced by a better reading in an earlier request, and
  // this place still holds what the one before it said.
  const state = incomingState(document);
  const first = readStoredReading(db, document, whole, streamId);
  return (
    readingIsWeaker(part.state, state) && first !== null && !readingIsWeaker(first.state, state)
  );
}

/** Split a page into the documents whose parent item is stored, or that have none, and the others. */
export function splitByStoredParent<T extends DocumentInput>(
  db: Db,
  documents: readonly T[],
  streams: Readonly<Record<string, string>> | undefined,
): { kept: T[]; orphaned: Array<{ sourceId: string; externalId: string }> } {
  const parentStored = db.prepare(
    `SELECT 1 FROM documents
      WHERE provider_id = ? AND source_id = ? AND external_id = ? AND stream_id = ?`,
  );
  const known = new Map<string, boolean>();
  const kept: T[] = [];
  const orphaned: Array<{ sourceId: string; externalId: string }> = [];
  for (const document of documents) {
    const parent = document.metadata.extra?.parentExternalId;
    if (typeof parent !== "string" || parent === document.externalId) {
      kept.push(document);
      continue;
    }
    const key = `${document.sourceId}\u0000${parent}`;
    let stored = known.get(key);
    if (stored === undefined) {
      stored =
        parentStored.get(
          document.providerId,
          document.sourceId,
          parent,
          streams?.[document.sourceId] ?? "",
        ) !== undefined;
      known.set(key, stored);
    }
    if (stored) kept.push(document);
    else orphaned.push({ sourceId: document.sourceId, externalId: document.externalId });
  }
  return { kept, orphaned };
}
