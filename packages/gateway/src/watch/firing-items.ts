// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a firing's items say, read when somebody is about to look at them.
 *
 * A firing records which items it was reached through — an id, the document,
 * an instant — and never their words. Everything that shows a firing to a
 * person or briefs an agent about one wants the same two things beside those
 * facts: who wrote the item, and the opening of what they wrote. Both are read
 * here from the corpus as it stands now, so an item deleted or emptied since
 * the firing shows as an item with no words rather than as a stale quotation.
 *
 * The excerpt is of the item's own words. The document around it is a day of
 * a conversation, and its opening lines are somebody else's message.
 */

import { itemAuthorResolver } from "./item-author.js";
import {
  itemRowIn,
  itemRowsInSource,
  itemWords,
  readItemizedBody,
  type ItemizedBody,
  type StoredItemRow,
} from "./item-reads.js";
import type { FiringItem } from "@omnesis/watch";
import type { Db } from "../data/types.js";

/** One item of a firing, with what a reader needs to recognise it. */
export interface FiringItemSummary {
  readonly id: string;
  /** The document that holds the item now, else the one the firing recorded. */
  readonly docId: string;
  readonly at: string;
  /** The name shown for who wrote it; null when nobody did or nobody is named. */
  readonly author: string | null;
  /** The opening of the item's own words; empty when it or its words are gone. */
  readonly excerpt: string;
  /**
   * The title of the document that holds the item now, when it is found: the
   * document a firing recorded may have been replaced since, and its title
   * with it.
   */
  readonly title?: string;
}

/**
 * Reads summaries for a list of firing items, one per item, in order.
 *
 * May answer asynchronously so a host can serve it off the main thread.
 */
export type FiringItemReader = (
  items: readonly FiringItem[],
  options?: FiringItemReadOptions,
) => FiringItemSummary[] | Promise<FiringItemSummary[]>;

export interface FiringItemReadOptions {
  /** The most characters of an item's words to return. */
  readonly excerptChars?: number;
  /** A private Answer is authorized only for the recorded document. */
  readonly originalDocumentOnly?: boolean;
}

/** How much of an item's words a list of firings shows. */
export const FIRING_ITEM_EXCERPT_CHARS = 200;

/**
 * The most items one call reads, and the most document bodies it opens for
 * them. Items past either bound come back with no author and no excerpt, the
 * way an item that is gone does.
 */
export const MAX_FIRING_ITEMS_READ = 200;
export const MAX_FIRING_ITEM_BODIES_READ = 50;

/**
 * The opening of some words, on one line, cut at a whole character.
 *
 * Whitespace is collapsed because the words are shown inline — in a banner, a
 * row of a ledger — where a message's own line breaks would break the row.
 */
export function excerptOf(words: string, maxChars: number): string {
  const line = words.replace(/\s+/g, " ").trim();
  if (maxChars <= 0) return "";
  if (line.length <= maxChars) return line;
  let cut = maxChars - 1;
  // Never between the halves of a surrogate pair.
  const last = line.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return `${line.slice(0, cut).trimEnd()}…`;
}

/** Read summaries for `items` from the corpus as it stands. */
export function readFiringItemSummaries(
  db: Db,
  items: readonly FiringItem[],
  options: FiringItemReadOptions = {},
): FiringItemSummary[] {
  const excerptChars = options.excerptChars ?? FIRING_ITEM_EXCERPT_CHARS;
  const authors = itemAuthorResolver(db);
  const bodies = new Map<string, ItemizedBody | null>();
  const bodyOf = (documentId: string): ItemizedBody | null => {
    const cached = bodies.get(documentId);
    if (cached !== undefined) return cached;
    if (bodies.size >= MAX_FIRING_ITEM_BODIES_READ) return null;
    const body = readItemizedBody(db, documentId);
    bodies.set(documentId, body);
    return body;
  };
  const wordsIn = (row: StoredItemRow): string | null => {
    const body = bodyOf(row.documentId);
    const entry = body?.layout.find((candidate) => candidate[0] === row.itemId);
    return body && entry ? itemWords(body, entry) : null;
  };
  const streamOf = db.prepare<[string], { source_id: string; stream_id: string }>(
    "SELECT source_id, stream_id FROM documents WHERE id = ?",
  );

  /**
   * The stored item and its words: where the firing found it, else where it
   * moved within the same source and device stream. The stream comes from the
   * recorded document while it exists, else from the firing itself; a firing
   * that names neither is not followed, since an item id says nothing about
   * which account's item it is.
   */
  const locate = (item: FiringItem): { row: StoredItemRow; words: string | null } | null => {
    const own = itemRowIn(db, item.docId, item.id);
    if (options.originalDocumentOnly && own?.atMs !== Date.parse(item.at)) return null;
    if (own) return { row: own, words: wordsIn(own) };
    if (options.originalDocumentOnly) return null;
    // A source that splits a long day into parts moves an item between them
    // without changing it, and one that re-keys a day replaces its document.
    const home = streamOf.get(item.docId);
    const sourceId = home?.source_id ?? item.sourceId;
    const streamId = home?.stream_id ?? item.streamId;
    if (sourceId === undefined || streamId === undefined) return null;
    const [moved] = itemRowsInSource(db, sourceId, streamId, item.id);
    return moved ? { row: moved, words: wordsIn(moved) } : null;
  };

  const titleOf = db.prepare<[string], { title: string | null }>(
    "SELECT title FROM documents WHERE id = ?",
  );

  return items.map((item, index) => {
    const found = index < MAX_FIRING_ITEMS_READ ? locate(item) : null;
    const title = found ? titleOf.get(found.row.documentId)?.title?.trim() : undefined;
    return {
      id: item.id,
      docId: found?.row.documentId ?? item.docId,
      at: item.at,
      author: found ? (authors(found.row.author)?.name ?? null) : null,
      excerpt: found?.words ? excerptOf(found.words, excerptChars) : "",
      ...(title ? { title } : {}),
    };
  });
}

/**
 * The item a tap on a firing's notification should open: the most recently
 * written one, which is the one that completed whatever the watch waited for.
 */
export function leadFiringItem<T extends { readonly at: string }>(items: readonly T[]): T | null {
  let lead: T | null = null;
  for (const item of items) {
    if (lead === null || item.at >= lead.at) lead = item;
  }
  return lead;
}
