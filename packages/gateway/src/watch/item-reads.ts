// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The reads the Watch host makes of stored document items.
 *
 * Each is addressed by a key an index serves — a document's own items by the
 * table's primary key, an item wherever it sits by `idx_document_items_item` —
 * so a read costs what it returns and never the size of the table.
 *
 * A read that finds an item among a source's documents joins `documents` with
 * `CROSS JOIN`, which SQLite takes as an instruction to keep the left table
 * outermost. Left to choose, the planner can start from the source's documents
 * through a `documents` index on `source_id` and probe each for the item: one
 * seek per document the source holds, for every item looked up, so for a
 * source with thousands of documents each lookup costs milliseconds. Starting
 * from the item index, a lookup costs one seek per copy of the item.
 */

import type { Db } from "../data/types.js";

/** One row of `document_items`, as stored. */
export interface StoredItemRow {
  readonly documentId: string;
  readonly itemId: string;
  readonly atMs: number;
  /** The author's canonical JSON, or null for an item nobody wrote. */
  readonly author: string | null;
  /** The flag bit mask; see `decodeItemFlags`. */
  readonly flags: number;
  readonly parentItemId: string | null;
  readonly parentExternalId: string | null;
  readonly fingerprint: string;
}

interface Row {
  document_id: string;
  item_id: string;
  at_ms: number;
  author: string | null;
  flags: number;
  parent_item_id: string | null;
  parent_external_id: string | null;
  fingerprint: string;
}

const COLUMNS =
  "i.document_id, i.item_id, i.at_ms, i.author, i.flags, i.parent_item_id, i.parent_external_id, i.fingerprint";

function asStored(row: Row): StoredItemRow {
  return {
    documentId: row.document_id,
    itemId: row.item_id,
    atMs: row.at_ms,
    author: row.author,
    flags: row.flags,
    parentItemId: row.parent_item_id,
    parentExternalId: row.parent_external_id,
    fingerprint: row.fingerprint,
  };
}

/** One item of one document, or null when the document does not hold it. */
export function itemRowIn(db: Db, documentId: string, itemId: string): StoredItemRow | null {
  const row = db
    .prepare<[string, string], Row>(
      `SELECT ${COLUMNS} FROM document_items AS i WHERE i.document_id = ? AND i.item_id = ?`,
    )
    .get(documentId, itemId);
  return row ? asStored(row) : null;
}

/**
 * The statements behind {@link itemRowsInSource}, in any stream and in one.
 * Exported so a test can hold their plans: a seek on `idx_document_items_item`
 * first, then one on the documents' primary key per copy found.
 */
export const ITEM_ROWS_IN_SOURCE_SQL = `SELECT ${COLUMNS} FROM document_items AS i
   CROSS JOIN documents AS d ON d.id = i.document_id
        WHERE i.item_id = ? AND d.source_id = ?
        ORDER BY i.document_id`;
export const ITEM_ROWS_IN_STREAM_SQL = `SELECT ${COLUMNS} FROM document_items AS i
   CROSS JOIN documents AS d ON d.id = i.document_id
        WHERE i.item_id = ? AND d.source_id = ? AND d.stream_id = ?
        ORDER BY i.document_id`;

/**
 * Every stored copy of an item id among one source's documents — in one
 * device stream, or in any when `streamId` is null.
 *
 * An item id is unique among a source's documents, so this is ordinarily one
 * row: the document that holds the item now, which is not the one that held it
 * before when a source moved it between the parts of a split day. Several
 * copies come lowest document id first.
 */
export function itemRowsInSource(
  db: Db,
  sourceId: string,
  streamId: string | null,
  itemId: string,
): StoredItemRow[] {
  if (streamId === null) {
    return db
      .prepare<[string, string], Row>(ITEM_ROWS_IN_SOURCE_SQL)
      .all(itemId, sourceId)
      .map(asStored);
  }
  return db
    .prepare<[string, string, string], Row>(ITEM_ROWS_IN_STREAM_SQL)
    .all(itemId, sourceId, streamId)
    .map(asStored);
}

/** Item ids per statement in {@link itemHoldersInSource}, which bounds the JSON one statement parses. */
const HOLDERS_CHUNK = 5_000;

/**
 * The statement behind {@link itemHoldersInSource}. Exported so a test can hold
 * its plan: the wanted ids outermost, then a seek on `idx_document_items_item`
 * and one on the documents' primary key per id.
 */
export const ITEM_HOLDERS_SQL = `SELECT i.item_id, i.document_id
     FROM json_each(?) AS wanted
    CROSS JOIN document_items AS i ON i.item_id = wanted.value
    CROSS JOIN documents AS d ON d.id = i.document_id
    WHERE d.source_id = ? AND d.stream_id = ?`;

/**
 * For each of these item ids, the documents of one source and device stream
 * that hold it, lowest document id first: {@link itemRowsInSource} for many
 * items at once, reading only the document ids. Items no document holds are
 * absent from the map.
 *
 * One statement per few thousand items rather than one per item, because the
 * ledger asks this of every item a deleted document held, and a long
 * conversation holds tens of thousands.
 */
export function itemHoldersInSource(
  db: Db,
  sourceId: string,
  streamId: string,
  itemIds: readonly string[],
): Map<string, string[]> {
  const holders = new Map<string, string[]>();
  const statement = db.prepare<[string, string, string], { item_id: string; document_id: string }>(
    ITEM_HOLDERS_SQL,
  );
  for (let offset = 0; offset < itemIds.length; offset += HOLDERS_CHUNK) {
    const chunk = JSON.stringify(itemIds.slice(offset, offset + HOLDERS_CHUNK));
    for (const row of statement.all(chunk, sourceId, streamId)) {
      const held = holders.get(row.item_id);
      if (held) held.push(row.document_id);
      else holders.set(row.item_id, [row.document_id]);
    }
  }
  for (const held of holders.values()) if (held.length > 1) held.sort();
  return holders;
}

/** `[itemId, start, end, textStart, textEnd]`, the text range `null` when absent. */
export type ItemLayoutEntry = [string, number, number, number | null, number | null];

/** A document's body and where its items sit in it. */
export interface ItemizedBody {
  readonly documentId: string;
  readonly sourceId: string;
  readonly streamId: string;
  readonly content: string;
  /** In body order. */
  readonly layout: readonly ItemLayoutEntry[];
}

/**
 * A document's body with its item layout, or null when the document is gone,
 * declares no items, or its layout describes a body it no longer has — in
 * which case no offset can be trusted.
 */
export function readItemizedBody(db: Db, documentId: string): ItemizedBody | null {
  const row = db
    .prepare<
      [string],
      {
        source_id: string;
        stream_id: string;
        content: string;
        content_hash: string;
        layout_hash: string;
        layout: string;
      }
    >(
      `SELECT d.source_id, d.stream_id, d.content, d.content_hash,
              l.content_hash AS layout_hash, l.layout
         FROM documents AS d
         JOIN document_item_layouts AS l ON l.document_id = d.id
        WHERE d.id = ?`,
    )
    .get(documentId);
  if (!row || row.layout_hash !== row.content_hash) return null;
  let layout: ItemLayoutEntry[];
  try {
    layout = JSON.parse(row.layout) as ItemLayoutEntry[];
  } catch {
    return null;
  }
  if (!Array.isArray(layout)) return null;
  return {
    documentId,
    sourceId: row.source_id,
    streamId: row.stream_id,
    content: row.content,
    layout,
  };
}

/** The author's own words of one laid-out item; empty when it has none. */
export function itemWords(body: ItemizedBody, entry: ItemLayoutEntry): string {
  const [, , , textStart, textEnd] = entry;
  if (textStart === null || textEnd === null) return "";
  return body.content.slice(textStart, textEnd);
}
