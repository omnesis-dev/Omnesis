// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One item's words and what surrounds them, read for a Watch item node.
 *
 * The journal carries an item's facts and never its text, so a lexical arm, a
 * semantic score and a judge all read the words here, fenced by the item's
 * fingerprint: the words returned are the ones the event was written about, or
 * nothing is returned. An item edited since or removed since reads as gone;
 * one in a body stored without a layout that places it reads as unavailable
 * for now, so a node waits for it.
 *
 * The item is looked for in the document the event names first, then in the
 * source's other documents by its id, because a source that splits a long day
 * into parts moves an item between them without changing it.
 */

import { ITEM_WORDS_UNAVAILABLE } from "@omnesis/watch";
import { itemAuthorResolver, type ItemAuthorResolver } from "./item-author.js";
import {
  itemRowIn,
  itemRowsInSource,
  itemWords,
  readItemizedBody,
  type ItemizedBody,
  type StoredItemRow,
} from "./item-reads.js";
import type { ItemContextEntry, ItemTextReading, ItemTextRequest } from "@omnesis/watch";
import type { Db } from "../data/types.js";

/**
 * The most characters of one item — its words, then its context — a Watch
 * judge is shown. Matches the cap on a document's body excerpt, so an item
 * costs a judge no more than a document does.
 */
export const WATCH_ITEM_EVIDENCE_CHARS = 8_000;

/** Earlier items read as context, however short they are. */
const MAX_EARLIER_ITEMS = 12;

interface Located {
  readonly row: StoredItemRow;
  readonly body: ItemizedBody;
  readonly index: number;
}

/** Which words of which item are wanted: the item, and the fingerprint that names its words. */
export interface ItemWordsRequest {
  readonly sourceId: string;
  /** The device stream within the source, when the item's event names one. */
  readonly streamId?: string;
  /** The document the item was last seen in. */
  readonly documentId: string;
  readonly itemId: string;
  readonly fingerprint: string;
}

/**
 * The stored item a request names, with the body that holds it now; null when
 * the item or its words are gone; {@link ITEM_WORDS_UNAVAILABLE} when they
 * cannot be read now and nothing says they are gone.
 *
 * Gone is a stored item with other words, or no stored item while the
 * document the request names is deleted or declares items that leave it out.
 * A document stored with no declaration says nothing about its items: a
 * replica that does not declare them re-sent it, and one that does may
 * restore them unchanged.
 */
function locate(db: Db, wanted: ItemWordsRequest): Located | null | typeof ITEM_WORDS_UNAVAILABLE {
  const candidates: StoredItemRow[] = [];
  const own = itemRowIn(db, wanted.documentId, wanted.itemId);
  if (own) candidates.push(own);
  else {
    // An item id is unique only within a source's device stream: two phones
    // can each hold an item with the same id and words, among different
    // neighbours. A request whose stream is unknown — its document gone and
    // its event naming none — is not followed.
    const streamId =
      db
        .prepare<[string], { stream_id: string }>("SELECT stream_id FROM documents WHERE id = ?")
        .get(wanted.documentId)?.stream_id ?? wanted.streamId;
    if (streamId !== undefined) {
      candidates.push(...itemRowsInSource(db, wanted.sourceId, streamId, wanted.itemId));
    }
  }
  let unplaced = false;
  for (const row of candidates) {
    if (row.fingerprint !== wanted.fingerprint) continue;
    const body = readItemizedBody(db, row.documentId);
    const index = body ? body.layout.findIndex((entry) => entry[0] === row.itemId) : -1;
    if (body && index >= 0) return { row, body, index };
    unplaced = true;
  }
  if (unplaced) return ITEM_WORDS_UNAVAILABLE;
  if (candidates.length > 0) return null;
  const named = db
    .prepare<[string], { declared: number }>(
      `SELECT EXISTS (SELECT 1 FROM document_item_layouts WHERE document_id = d.id) AS declared
         FROM documents AS d WHERE d.id = ?`,
    )
    .get(wanted.documentId);
  return named?.declared === 0 ? ITEM_WORDS_UNAVAILABLE : null;
}

function contextEntry(
  relation: ItemContextEntry["relation"],
  row: StoredItemRow,
  text: string,
  authors: ItemAuthorResolver,
): ItemContextEntry {
  return {
    relation,
    author: authors(row.author)?.name ?? null,
    at: new Date(row.atMs).toISOString(),
    text,
  };
}

/** The item an item answers, wherever in the source it is stored. */
function parentEntry(
  db: Db,
  located: Located,
  authors: ItemAuthorResolver,
): { entry: ItemContextEntry; itemId: string } | null {
  const parentId = located.row.parentItemId;
  if (parentId === null) return null;
  const inSameBody = located.body.layout.find((entry) => entry[0] === parentId);
  if (inSameBody) {
    const row = itemRowIn(db, located.body.documentId, parentId);
    const text = itemWords(located.body, inSameBody);
    return row && text
      ? { entry: contextEntry("parent", row, text, authors), itemId: parentId }
      : null;
  }
  for (const row of itemRowsInSource(db, located.body.sourceId, located.body.streamId, parentId)) {
    const body = readItemizedBody(db, row.documentId);
    const entry = body?.layout.find((candidate) => candidate[0] === parentId);
    if (!body || !entry) continue;
    const text = itemWords(body, entry);
    if (text) return { entry: contextEntry("parent", row, text, authors), itemId: parentId };
  }
  return null;
}

/**
 * Read an item's own words and its context, or null when the item or the
 * words its fingerprint names are gone.
 *
 * Context is the item it answers, then the items just before it in the same
 * document, nearest first, until `contextChars` is spent; it is returned
 * oldest first. An item without words of its own is never context.
 */
export function readWatchItemText(db: Db, request: ItemTextRequest): ItemTextReading {
  const { event } = request;
  const located = locate(db, {
    sourceId: event.sourceId,
    ...(event.streamId === undefined ? {} : { streamId: event.streamId }),
    documentId: event.docId,
    itemId: event.item.id,
    fingerprint: event.item.fingerprint,
  });
  if (located === null || located === ITEM_WORDS_UNAVAILABLE) return located;
  const authors = itemAuthorResolver(db);
  const text = itemWords(located.body, located.body.layout[located.index]!);

  let remaining = Math.max(0, Math.floor(request.contextChars));
  const context: ItemContextEntry[] = [];
  const take = (entry: ItemContextEntry): void => {
    const clipped = entry.text.length > remaining ? entry.text.slice(0, remaining) : entry.text;
    remaining -= clipped.length;
    context.push({ ...entry, text: clipped });
  };

  const parent = parentEntry(db, located, authors);
  if (parent && remaining > 0) take(parent.entry);

  let earlier = 0;
  for (let i = located.index - 1; i >= 0 && remaining > 0 && earlier < MAX_EARLIER_ITEMS; i -= 1) {
    const entry = located.body.layout[i]!;
    if (entry[0] === parent?.itemId) continue;
    const words = itemWords(located.body, entry);
    if (!words) continue;
    const row = itemRowIn(db, located.body.documentId, entry[0]);
    if (!row) continue;
    take(contextEntry("before", row, words, authors));
    earlier += 1;
  }

  // Oldest first; a parent and an earlier item written in the same instant
  // keep the parent ahead.
  const ordered = context
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => a.entry.at.localeCompare(b.entry.at) || a.order - b.order)
    .map(({ entry }) => entry);
  return { text, context: ordered };
}

/**
 * An item's own words alone — what a semantic score is taken of — or null
 * when the item or the words its fingerprint names are gone. Empty for an
 * item that has no words of its own.
 */
export function readWatchItemWords(db: Db, request: ItemWordsRequest): string | null {
  const located = locate(db, request);
  return located === null || located === ITEM_WORDS_UNAVAILABLE
    ? null
    : itemWords(located.body, located.body.layout[located.index]!);
}
