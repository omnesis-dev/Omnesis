// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  deleteWholeDocumentsByIds,
  tombstoneDocuments,
} from "../data/repositories/DocumentRepository.js";
import {
  enqueueDocumentCascade,
  type AbsenceCascade,
} from "../data/repositories/AbsenceRepository.js";
import { baseExternalIds } from "../data/document-items.js";
import { isCanonicalRetentionDate } from "./retention-policy.js";
import type Database from "better-sqlite3";

export const STORAGE_RETENTION_BATCH_SIZE = 100;

/** Only indexed cursor keys cross the read-worker boundary. */
export interface StorageRetentionCandidate {
  id: string;
  source_created_at: string;
}

/** Current deletion/tombstone identity resolved only for one bounded writer page. */
interface CurrentStorageRetentionCandidate extends StorageRetentionCandidate {
  provider_id: string;
  source_id: string;
  stream_id: string;
  external_id: string;
  document_type: string | null;
}

export interface StorageRetentionDeleteResult {
  stale: boolean;
  deleted: number;
  cascade?: AbsenceCascade;
}

/**
 * Recheck a bounded page on the writer; whole-cutoff jobs authorize current eligible revisions.
 *
 * A later part of a split document is never a candidate while the document it
 * continues is stored: the whole is kept or removed by its first part's date.
 */
export function currentStorageRetentionCandidates(
  db: Database.Database,
  sourceId: string,
  before: string,
  candidates: readonly StorageRetentionCandidate[],
): CurrentStorageRetentionCandidate[] {
  const read = db.prepare<[string], CurrentStorageRetentionCandidate>(
    `SELECT id, provider_id, source_id, stream_id, external_id, source_created_at,
       json_extract(metadata, '$.documentType') AS document_type FROM documents WHERE id = ?`,
  );
  const continuesStoredDocument = db.prepare<[string], { found: number }>(
    `SELECT 1 AS found
       FROM document_continuations c
       JOIN documents base
         ON base.source_id = c.source_id AND base.stream_id = c.stream_id
        AND base.external_id = c.base_external_id
      WHERE c.document_id = ? AND c.part > 1`,
  );
  const ids = new Set<string>();
  const valid: CurrentStorageRetentionCandidate[] = [];
  for (const expected of candidates) {
    const current = read.get(expected.id);
    if (
      !current ||
      ids.has(current.id) ||
      current.source_id !== sourceId ||
      current.document_type === "contact" ||
      !isCanonicalRetentionDate(current.source_created_at) ||
      Date.parse(current.source_created_at) >= Date.parse(before) ||
      continuesStoredDocument.get(current.id) !== undefined
    )
      continue;
    ids.add(current.id);
    valid.push(current);
  }
  return valid;
}

/**
 * The shared deletion primitive: the candidates and every further part of the
 * split documents among them, normal derived bookkeeping, tombstones and
 * durable cascade. A tombstone on a split document's own id suppresses its
 * parts too.
 */
export function removeStorageRetentionCandidates(
  db: Database.Database,
  candidates: readonly CurrentStorageRetentionCandidate[],
  tombstone: boolean,
): StorageRetentionDeleteResult {
  // A later part whose first part is not stored is a candidate of its own;
  // its tombstone names the whole too, so the whole cannot return either.
  const tombstoneIds = tombstone
    ? candidates.map((row) =>
        baseExternalIds(db, row.source_id, row.stream_id, [row.external_id]).concat(
          row.external_id,
        ),
      )
    : [];
  const deletedIds = deleteWholeDocumentsByIds(
    db,
    candidates.map((row) => row.id),
  );
  if (tombstone) {
    candidates.forEach((row, index) =>
      tombstoneDocuments(
        db,
        row.provider_id,
        row.source_id,
        [...new Set(tombstoneIds[index])],
        new Map([[row.external_id, row.id]]),
        row.stream_id,
      ),
    );
  }
  const cascade = enqueueDocumentCascade(db, deletedIds);
  return { stale: false, deleted: deletedIds.length, ...(cascade ? { cascade } : {}) };
}
