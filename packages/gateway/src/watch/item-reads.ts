// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The reads the Watch host makes of stored document items.
 *
 * Each is addressed by a key an index serves — a document's own items by the
 * table's primary key, an item wherever it sits by `idx_document_items_item` —
 * so a read costs what it returns and never the size of the table.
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
 * Every stored copy of an item id among one source's documents — in one
 * device stream, or in any when `streamId` is null.
 *
 * An item id is unique among a source's documents, so this is ordinarily one
 * row: the document that holds the item now, which is not the one that held it
 * before when a source moved it between the parts of a split day.
 */
export function itemRowsInSource(
  db: Db,
  sourceId: string,
  streamId: string | null,
  itemId: string,
): StoredItemRow[] {
  if (streamId === null) {
    return db
      .prepare<[string, string], Row>(
        `SELECT ${COLUMNS} FROM document_items AS i
           JOIN documents AS d ON d.id = i.document_id
          WHERE i.item_id = ? AND d.source_id = ?`,
      )
      .all(itemId, sourceId)
      .map(asStored);
  }
  return db
    .prepare<[string, string, string], Row>(
      `SELECT ${COLUMNS} FROM document_items AS i
         JOIN documents AS d ON d.id = i.document_id
        WHERE i.item_id = ? AND d.source_id = ? AND d.stream_id = ?`,
    )
    .all(itemId, sourceId, streamId)
    .map(asStored);
}

/**
 * Up to two stored items with an id, in any source: enough to tell whether the
 * id names exactly one item, served by `idx_document_items_item`.
 */
export function itemRowsAnywhere(db: Db, itemId: string): StoredItemRow[] {
  return db
    .prepare<[string], Row>(
      `SELECT ${COLUMNS} FROM document_items AS i WHERE i.item_id = ? LIMIT 2`,
    )
    .all(itemId)
    .map(asStored);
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
