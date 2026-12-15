// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The items a watch firing was about, as the portal reads them.
 *
 * A watch on items fires for one message, note or turn rather than for the
 * document that holds it, and its firing names each one: the item's id, the
 * document it sits in and the item's own time. A gateway may also say who
 * wrote the item and quote a few of its words.
 *
 * Everything here takes raw JSON straight off the wire, so every reader is
 * defensive: an entry that cannot be linked to is dropped, and a field of the
 * wrong type reads as absent rather than throwing.
 */

import { documentPath } from "./document-items.js";
import { isPlainObject } from "./watch-dsl.js";

/**
 * A firing's `items` as a clean list, in the order the gateway sent them.
 *
 * An entry needs both ids to be worth a row: the item's id is what the link
 * points at and the document's id is where the link lands. One named twice is
 * kept once, since two rows opening the same item say nothing the first did
 * not.
 */
export function readWatchFiringItems(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const items = [];
  for (const raw of value) {
    if (!isPlainObject(raw)) continue;
    if (!nonEmptyString(raw.id) || !nonEmptyString(raw.docId)) continue;
    const identity = JSON.stringify([raw.docId, raw.id]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    items.push({
      id: raw.id,
      docId: raw.docId,
      at: nonEmptyString(raw.at) ? raw.at : null,
      author: trimmed(raw.author),
      excerpt: trimmed(raw.excerpt),
      // The title of the document that holds the item now, when the gateway read it.
      title: trimmed(raw.title),
    });
  }
  return items;
}

/** Where one item of a firing opens: its document, scrolled to the item. */
export function watchFiringItemHref(item) {
  return documentPath(item.docId, item.id);
}

/**
 * The documents of a firing that none of its items already links to.
 *
 * An item's link lands on its document, so a plain link to the same document
 * beside it would be the same destination twice, less precisely.
 */
export function documentsWithoutItems(documents, items) {
  const covered = new Set(items.map((item) => item.docId));
  return (Array.isArray(documents) ? documents : []).filter(
    (document) => isPlainObject(document) && !covered.has(document.id),
  );
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function trimmed(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}
