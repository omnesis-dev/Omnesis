// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a document looked like when a sync deleted it, for readers that must
 * hear about the deletion after the row is gone.
 *
 * A deletion is the one document change nothing could learn of afterwards. An
 * upsert leaves a row behind, so a reader that missed the bus event finds it
 * again by `updated_at`; a delete leaves nothing, and the `document_people`
 * rows that said who it was from cascade away with it. So the deleting
 * transaction writes down what a consumer filters on — the source, the title,
 * the metadata, the people — before it removes the row. Never the body.
 *
 * Written only by the two item-level deletes (`deleteDocuments`,
 * `deleteDocumentsByIds`): a source saying one of its items is gone. Removing
 * a source, wiping a stream for a resync or dropping a provider are the owner
 * rearranging the corpus, not the world changing, and recording every row of
 * those would hand a reader a hundred thousand deletions that are not news.
 *
 * Bounded by age rather than by a consumer's acknowledgement, so a gateway
 * with no reader at all does not grow the table without limit: each append
 * prunes what is older than the retention. A reader keeps its own cursor on
 * `seq`.
 */

import type { Db } from "./types.js";

/** How long a deletion stays on record for a reader that has not caught up. */
export const DOCUMENT_DELETION_RETENTION_MS = 7 * 24 * 60 * 60_000;

export function createDocumentDeletionsTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_deletions (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      content_hash TEXT,
      metadata TEXT NOT NULL,
      source_created_at TEXT,
      people TEXT NOT NULL,
      deleted_at INTEGER NOT NULL
    )
  `);
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_document_deletions_deleted_at ON document_deletions(deleted_at)",
  );
}

/**
 * Put the documents a `WHERE` names on record, inside the transaction that is
 * about to delete them.
 *
 * One `INSERT … SELECT`, so the cost is the batch's and nothing is read into
 * the writer's memory. The people are the canonical ones, following the merge
 * chain exactly as a live read does, because a consumer keys on canonical ids
 * and an id that was merged away would match nothing.
 */
export function recordDocumentDeletions(
  db: Db,
  where: string,
  params: readonly unknown[],
  now: number,
): void {
  db.prepare("DELETE FROM document_deletions WHERE deleted_at < ?").run(
    now - DOCUMENT_DELETION_RETENTION_MS,
  );
  db.prepare(
    `INSERT INTO document_deletions
       (document_id, provider_id, source_id, title, content_hash, metadata,
        source_created_at, people, deleted_at)
     SELECT d.id, d.provider_id, d.source_id, COALESCE(d.title, ''), d.content_hash,
            COALESCE(d.metadata, '{}'), d.source_created_at,
            COALESCE(
              (SELECT json_group_array(json_object(
                        'personId', COALESCE(p.merged_into, p.id),
                        'role', dp.role,
                        'isSelf', COALESCE(canon.is_self, p.is_self)))
                 FROM document_people dp
                 JOIN people p ON p.id = dp.person_id
                 LEFT JOIN people canon ON canon.id = p.merged_into
                WHERE dp.document_id = d.id),
              '[]'),
            ?
       FROM documents d
      WHERE ${where}`,
  ).run(now, ...params);
}

export interface DocumentDeletion {
  readonly seq: number;
  readonly documentId: string;
  readonly providerId: string;
  readonly sourceId: string;
  readonly title: string;
  readonly contentHash: string | null;
  readonly metadata: string;
  readonly sourceCreatedAt: string | null;
  readonly people: { personId: string | null; role: string; isSelf: boolean }[];
  readonly deletedAt: number;
}

interface Row {
  seq: number;
  document_id: string;
  provider_id: string;
  source_id: string;
  title: string;
  content_hash: string | null;
  metadata: string;
  source_created_at: string | null;
  people: string;
  deleted_at: number;
}

/** The newest deletion on record, or 0 when there is none: where a new reader starts. */
export function newestDocumentDeletionSeq(db: Db): number {
  return (
    db.prepare<[], { seq: number | null }>("SELECT MAX(seq) AS seq FROM document_deletions").get()
      ?.seq ?? 0
  );
}

/** Deletions after `afterSeq`, oldest first. */
export function readDocumentDeletions(db: Db, afterSeq: number, limit: number): DocumentDeletion[] {
  return db
    .prepare<[number, number], Row>(
      `SELECT seq, document_id, provider_id, source_id, title, content_hash, metadata,
              source_created_at, people, deleted_at
         FROM document_deletions WHERE seq > ? ORDER BY seq ASC LIMIT ?`,
    )
    .all(afterSeq, limit)
    .map((row) => ({
      seq: row.seq,
      documentId: row.document_id,
      providerId: row.provider_id,
      sourceId: row.source_id,
      title: row.title,
      contentHash: row.content_hash,
      metadata: row.metadata,
      sourceCreatedAt: row.source_created_at,
      people: parsePeople(row.people),
      deletedAt: row.deleted_at,
    }));
}

function parsePeople(value: string): DocumentDeletion["people"] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      const person = entry as { personId?: unknown; role?: unknown; isSelf?: unknown };
      if (typeof person.role !== "string" || person.role === "") return [];
      return [
        {
          personId: typeof person.personId === "string" ? person.personId : null,
          role: person.role,
          isSelf: person.isSelf === true || person.isSelf === 1,
        },
      ];
    });
  } catch {
    return [];
  }
}
