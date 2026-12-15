// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A document's body cut along its items (one message, note, turn or call
// each), and the addresses that point at one item. Free of Preact and the DOM.
//
// `GET /documents/:id` serves `items` beside `content`: each item names the
// UTF-16 range of `content` it occupies (`start`/`end`) and, inside it, the
// range of the author's own words (`textStart`/`textEnd`). Everything here
// treats that list as untrusted: a list that does not describe `content`
// yields `null`, and the caller shows the body whole.

/** The address of a document, or of one item in it. */
export function documentPath(documentId, itemId = null) {
  const path = `/portal/doc/${encodeURIComponent(documentId)}`;
  return itemId == null || itemId === "" ? path : `${path}?item=${encodeURIComponent(itemId)}`;
}

/** The item a document address points at, from its query string. */
export function itemIdFromSearch(search) {
  const itemId = new URLSearchParams(search).get("item");
  return itemId === null || itemId === "" ? null : itemId;
}

/** The DOM id of an item's block: no whitespace, whatever the source's id holds. */
export function itemAnchorId(itemId) {
  return `doc-item-${encodeURIComponent(itemId)}`;
}

const isOffset = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;

/** True when `offset` falls between the two halves of a surrogate pair. */
function splitsSurrogatePair(content, offset) {
  if (offset <= 0 || offset >= content.length) return false;
  const before = content.charCodeAt(offset - 1);
  const after = content.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function itemDescribesContent(content, item, floor, seen) {
  if (item === null || typeof item !== "object") return false;
  if (typeof item.id !== "string" || item.id === "" || seen.has(item.id)) return false;
  if (!isOffset(item.start, content.length) || !isOffset(item.end, content.length)) return false;
  if (item.start < floor || item.end < item.start) return false;
  if (splitsSurrogatePair(content, item.start) || splitsSurrogatePair(content, item.end)) {
    return false;
  }
  const hasTextStart = item.textStart !== undefined && item.textStart !== null;
  const hasTextEnd = item.textEnd !== undefined && item.textEnd !== null;
  if (hasTextStart !== hasTextEnd) return false;
  if (hasTextStart) {
    if (!isOffset(item.textStart, content.length) || !isOffset(item.textEnd, content.length)) {
      return false;
    }
    if (item.textStart < item.start || item.textEnd > item.end) return false;
    if (item.textEnd < item.textStart) return false;
    if (
      splitsSurrogatePair(content, item.textStart) ||
      splitsSurrogatePair(content, item.textEnd)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * `content` as a sequence of segments in body order: `{ kind: "text", text }`
 * for what lies outside every item (a title, a part header, a total) and
 * `{ kind: "items", items }` for a run of items with nothing but whitespace
 * between them.
 *
 * `null` when there are no items, or when the list does not describe
 * `content`: an offset out of range or inside a surrogate pair, items out of
 * order or overlapping, a words range outside its item, a repeated or
 * missing id.
 */
export function segmentDocument(content, items) {
  if (typeof content !== "string" || !Array.isArray(items) || items.length === 0) return null;
  const seen = new Set();
  const segments = [];
  let run = null;
  let cursor = 0;
  for (const item of items) {
    if (!itemDescribesContent(content, item, cursor, seen)) return null;
    seen.add(item.id);
    const between = content.slice(cursor, item.start);
    if (between.trim() !== "") {
      segments.push({ kind: "text", text: between });
      run = null;
    }
    if (run === null) {
      run = { kind: "items", items: [] };
      segments.push(run);
    }
    run.items.push(item);
    cursor = item.end;
  }
  const rest = content.slice(cursor);
  if (rest.trim() !== "") segments.push({ kind: "text", text: rest });
  return segments;
}

/** The words a known item noun has catalog sentences for; `entry` is the generic one. */
const ITEM_NOUNS = new Set(["message", "call", "voicemail", "turn", "comment", "entry"]);

/**
 * The catalog suffix for what the document's source calls one item
 * (`itemNoun` on the document): the noun itself when the catalogs have
 * sentences for it, `entry` when the server sent none or one they lack.
 */
export function itemNounKey(noun) {
  return typeof noun === "string" && ITEM_NOUNS.has(noun) ? noun : "entry";
}

/**
 * Keeps the first line of `text` a paragraph when markdown would read its
 * opening characters as a heading, a quote, a list or an indented code block.
 * Used for words that start partway through a line of the body, where they
 * are inline text.
 */
function asInlineStart(text) {
  const unindented = text.replace(/^[ \t]+/, "");
  if (/^(?:#{1,6}(?:[ \t]|$)|>|[-+*](?:[ \t]|$))/.test(unindented)) return `\\${unindented}`;
  const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(unindented);
  if (ordered) return `${ordered[1]}\\${ordered[2]}${unindented.slice(ordered[0].length)}`;
  return unindented;
}

const OPENING_FENCE = /(?:^|\n) {0,3}(`{3,}|~{3,})[^\n`]*\n$/;

/**
 * When the text before the words ends by opening a markdown code fence and
 * the text after them starts by closing it, the length of that closing line
 * in `after`; otherwise `null`. Words inside a fence are literal text.
 */
function closingFenceLength(before, after) {
  const opening = OPENING_FENCE.exec(before);
  if (!opening) return null;
  const mark = opening[1];
  const closing = new RegExp(`^\\n {0,3}${mark[0]}{${mark.length},}[ \\t]*(?:\\n|$)`).exec(after);
  return closing ? closing[0].length : null;
}

/** True when the item has words of its author's own. */
function hasWords(item) {
  return item.textStart != null && item.textEnd != null && item.textEnd > item.textStart;
}

/**
 * What an item's block shows of the body. The item's range holds, in order,
 * the lead (the source's own label and quote lines), the author's words, and
 * the trail (an edit marker, reactions, attachment markers).
 *
 * - `{ kind: "authored", words, literal, trail }` for an item with an author
 *   and words. The block names the author and time itself, so the lead, which
 *   restates them, is left out whole. `words` is markdown source, or literal
 *   text when `literal` (the source set them inside a code fence, whose
 *   closing line is not part of `trail`). `trail` is trimmed markdown source,
 *   `""` when the source wrote nothing after the words.
 * - `{ kind: "whole", text }` for an item with no author or no words (a
 *   system line, an attachment on its own, a call): its whole range as the
 *   source wrote it.
 *
 * The lead and trail are never read for what they say, only kept or left out.
 */
export function itemParts(content, item) {
  if (item.author == null || !hasWords(item)) {
    return { kind: "whole", text: content.slice(item.start, item.end) };
  }
  const words = content.slice(item.textStart, item.textEnd);
  const after = content.slice(item.textEnd, item.end);
  const closing = closingFenceLength(content.slice(item.start, item.textStart), after);
  if (closing !== null) {
    return { kind: "authored", words, literal: true, trail: after.slice(closing).trim() };
  }
  const startsLine = item.textStart === 0 || content[item.textStart - 1] === "\n";
  return {
    kind: "authored",
    words: startsLine ? words : asInlineStart(words),
    literal: false,
    trail: after.trim(),
  };
}

/** `text` on one line, cut to `maxChars` characters. Never cuts inside a character. */
export function excerptOf(text, maxChars = 140) {
  // Enough UTF-16 units to hold `maxChars` characters and show one was left out.
  let window = text.slice(0, maxChars * 8);
  const last = window.charCodeAt(window.length - 1);
  if (window.length < text.length && last >= 0xd800 && last <= 0xdbff) window = window.slice(0, -1);
  const points = Array.from(window.replace(/\s+/g, " ").trim());
  if (points.length <= maxChars && window.length === text.length) return points.join("");
  return `${points.slice(0, maxChars).join("").trimEnd()}…`;
}

/** The author's own words in an item, or `""` when it has none. */
export function itemWords(content, item) {
  return hasWords(item) ? content.slice(item.textStart, item.textEnd) : "";
}

/**
 * Where an item's parent is, given the document's items by id:
 *
 * - `{ kind: "local", item }`: an item of this document.
 * - `{ kind: "document", documentId, itemId, title, at, authorName }`: an
 *   item of another document the reader may open.
 * - `{ kind: "unknown" }`: the gateway names no document for it and this one
 *   does not hold it.
 * - `null`: the item answers nothing.
 */
export function resolveParent(item, itemsById, documentId) {
  const parent = item?.parent;
  if (parent == null || typeof parent.id !== "string") return null;
  const elsewhere =
    typeof parent.documentId === "string" &&
    parent.documentId !== "" &&
    parent.documentId !== documentId;
  if (elsewhere) {
    return {
      kind: "document",
      documentId: parent.documentId,
      itemId: parent.id,
      title: typeof parent.title === "string" ? parent.title : "",
      at: typeof parent.at === "string" ? parent.at : null,
      authorName: typeof parent.authorName === "string" ? parent.authorName : "",
    };
  }
  const local = itemsById.get(parent.id);
  return local && local !== item ? { kind: "local", item: local } : { kind: "unknown" };
}

/** True when every item was written on one calendar day of the reader's zone. */
export function itemsShareOneDay(items) {
  let day = null;
  for (const item of items) {
    const at = new Date(item.at);
    if (Number.isNaN(at.getTime())) continue;
    const key = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
    if (day === null) day = key;
    else if (day !== key) return false;
  }
  return true;
}

/**
 * The parts before and after this one among those the reader may open, from
 * the `continuation` a split document is served with. `null` when the
 * document is a whole on its own or the value is not a usable one.
 */
export function continuationNeighbours(continuation) {
  if (continuation === null || typeof continuation !== "object") return null;
  const { part, parts, documents } = continuation;
  if (!Number.isInteger(part) || !Number.isInteger(parts) || part < 1 || parts < 2 || part > parts) {
    return null;
  }
  const byPart = new Map();
  for (const entry of Array.isArray(documents) ? documents : []) {
    if (entry && typeof entry.id === "string" && Number.isInteger(entry.part)) {
      byPart.set(entry.part, entry.id);
    }
  }
  return {
    part,
    parts,
    previousId: byPart.get(part - 1) ?? null,
    nextId: byPart.get(part + 1) ?? null,
  };
}
