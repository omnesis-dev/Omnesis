// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The names a record's mentions carry, kept beside the corpus so a search of
 * the filter's people picker can rule a person out without opening their
 * records. Only that: whoever is not ruled out is named from the records.
 *
 * `document_filter_names` has a row for a record of a source whose people can
 * be filtered on, numbered like its filter rows (`filter-values.ts`) by its
 * rowid in `documents`. A missing row means "not known", never "no names".
 *
 * Triggers drop a record's row when its metadata changes or it is deleted.
 * They are plain SQL, so they hold for a write by a build that does not know
 * the table, and a row that is there is always current. The row is written
 * with the record's filter rows, by the write that stores a page or by the
 * background drain. Records stored before the table existed are filled in by
 * a pass of their own rather than queued for the drain, because an account's
 * filter rows are not used while any of its records is queued.
 */

import { canonicalFilterIdentifier } from "@omnesis/core";
import { sourceTypeOf } from "@omnesis/types";
import { filterFieldsFor } from "./filter-fields.js";
import type { Db } from "../data/types.js";

/** The triggers name only columns every version of `documents` has. */
export function createDocumentFilterNamesTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_filter_names (
      seq INTEGER PRIMARY KEY,
      -- What mentionNames() made of the record's metadata; '' for no names.
      names TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS document_filter_names_document_update
      AFTER UPDATE OF metadata ON documents WHEN OLD.metadata IS NOT NEW.metadata BEGIN
      DELETE FROM document_filter_names WHERE seq = NEW.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS document_filter_names_document_delete
      AFTER DELETE ON documents BEGIN
      DELETE FROM document_filter_names WHERE seq = OLD.rowid;
    END;
  `);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A name that is only an address or a number, which names nobody. */
function isBareIdentifier(name: string): boolean {
  return (
    (name.includes("@") && canonicalFilterIdentifier("email", name) !== null) ||
    (/\d/u.test(name) && canonicalFilterIdentifier("phone", name) !== null)
  );
}

/**
 * The names a record's mentions carry, lowercased and one per line, whatever
 * kind of record it is. Text found in one of those names is always found in
 * the result, so a search missing here is missing from every one of them; the
 * reverse need not hold. A name that is itself an address or a number is left
 * out: the picker never takes one as somebody's name.
 */
export function mentionNames(parsed: unknown): string {
  if (!isObject(parsed) || !Array.isArray(parsed.people)) return "";
  const names = new Set<string>();
  for (const mention of parsed.people as unknown[]) {
    if (!isObject(mention) || typeof mention.name !== "string") continue;
    const name = mention.name.trim();
    if (name !== "" && !isBareIdentifier(mention.name)) names.add(name.toLowerCase());
  }
  return [...names].join("\n");
}

function storedMentionNames(metadata: string): string {
  try {
    return mentionNames(JSON.parse(metadata));
  } catch {
    return "";
  }
}

/**
 * Stores what {@link mentionNames} made of a record's current metadata, or
 * drops it for `null`, on statements prepared once.
 */
export function recordNamesWriter(db: Db): (documentId: string, names: string | null) => void {
  const put = db.prepare<[string, string]>(
    `INSERT INTO document_filter_names (seq, names) SELECT rowid, ? FROM documents WHERE id = ?
     ON CONFLICT(seq) DO UPDATE SET names = excluded.names WHERE names IS NOT excluded.names`,
  );
  const drop = db.prepare<[string]>(
    "DELETE FROM document_filter_names WHERE seq = (SELECT rowid FROM documents WHERE id = ?)",
  );
  return (documentId, names) => {
    if (names === null) drop.run(documentId);
    else put.run(names, documentId);
  };
}

// ── Names of records stored before the names were kept ──────────────────────

/** The names of one record that has none stored, read on a reader. */
export interface FilterNameWork {
  seq: number;
  documentId: string;
  names: string;
}

/** Records one step of the names pass looks at, and the most it reads the metadata of. */
export const FILTER_NAME_PASS_SCAN = 5_000;

/**
 * Read the names of the next records that have filter rows but no stored
 * names, in record order after `after`. Looking at a record that has them is
 * one seek, so a pass over an account that is done reads no metadata.
 * `next` is where to go on, `null` once every record has been looked at.
 */
export function readFilterNameWork(
  db: Db,
  after: number,
  limit: number,
): { work: FilterNameWork[]; next: number | null } {
  const records = db
    .prepare<[number, number], { seq: number; source_id: string; named: number }>(
      `SELECT r.seq, r.source_id, n.seq IS NOT NULL AS named
         FROM document_filter_records r LEFT JOIN document_filter_names n ON n.seq = r.seq
        WHERE r.seq > ? ORDER BY r.seq LIMIT ?`,
    )
    .all(after, FILTER_NAME_PASS_SCAN);
  const read = db.prepare<[number], { id: string; metadata: string }>(
    "SELECT id, metadata FROM documents WHERE rowid = ?",
  );
  const people = new Map<string, boolean>();
  const declaresPeople = (sourceId: string): boolean => {
    let declared = people.get(sourceId);
    if (declared === undefined) {
      const fields = filterFieldsFor(db, sourceTypeOf(sourceId));
      declared = fields.state === "declared" && fields.person?.state === "ready";
      people.set(sourceId, declared);
    }
    return declared;
  };
  const work: FilterNameWork[] = [];
  const batch = Math.max(1, Math.floor(limit));
  for (const record of records) {
    if (record.named) continue;
    if (!declaresPeople(record.source_id)) continue;
    if (work.length === batch) return { work, next: work[work.length - 1]!.seq };
    const row = read.get(record.seq);
    if (!row) continue;
    work.push({
      seq: record.seq,
      documentId: row.id,
      names: storedMentionNames(row.metadata),
    });
  }
  return {
    work,
    next: records.length < FILTER_NAME_PASS_SCAN ? null : records[records.length - 1]!.seq,
  };
}

/**
 * Store names read by {@link readFilterNameWork}. A record changed since it
 * was read is either queued, and gets its names when it is cut again, or was
 * cut again already and keeps the names it was given then; a deleted one is
 * passed over. Stops between slices once `shouldYield` says so and returns
 * what it did not reach.
 */
export function applyFilterNameWork(
  db: Db,
  work: readonly FilterNameWork[],
  shouldYield: () => boolean = () => false,
): { applied: number; remaining: FilterNameWork[] } {
  const store = db.prepare<[string, number, string]>(
    `INSERT INTO document_filter_names (seq, names)
     SELECT d.rowid, ? FROM documents d
      WHERE d.rowid = ? AND d.id = ?
        AND NOT EXISTS (SELECT 1 FROM document_filter_value_queue q WHERE q.document_id = d.id)
     ON CONFLICT(seq) DO NOTHING`,
  );
  let applied = 0;
  let offset = 0;
  while (offset < work.length) {
    if (offset > 0 && shouldYield()) break;
    db.transaction(() => {
      const first = offset;
      while (offset < work.length && offset < first + 50) {
        if (offset > first && shouldYield()) break;
        const item = work[offset++]!;
        applied += store.run(item.names, item.seq, item.documentId).changes;
      }
    })();
  }
  return { applied, remaining: work.slice(offset) };
}
