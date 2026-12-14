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

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const CLOCK = String.raw`\d{1,2}:\d{2}(?::\d{2})?(?:[  ]?[AaPp][Mm])?`;
const INSTANT = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?`;
const TIME = `(?:${INSTANT}|${CLOCK})`;

const attributionPatterns = new Map();

/**
 * Matches a line that opens with a time and then `name` and a colon, the way
 * chat sources head a message: `[07:10] Maya: `, `**07:10** Maya: `,
 * `**2026-05-21T08:00:00.000Z** Maya: `, each optionally indented and, for a
 * threaded reply, led by `↳`. Groups: 1 the reply arrow, 2–4 the time.
 */
function attributionPattern(name) {
  let pattern = attributionPatterns.get(name);
  if (!pattern) {
    pattern = new RegExp(
      `^[ \\t]*(↳[ \\t]*)?(?:\\*\\*(${TIME})\\*\\*|\\[(${TIME})\\]|(${TIME}))[ \\t]+${escapeRegExp(name)}:[ \\t]?`,
    );
    attributionPatterns.set(name, pattern);
  }
  return pattern;
}

/**
 * True when the time a source wrote can be the instant `atMs`. A full
 * timestamp with its zone must name the same minute. A wall-clock time
 * carries no zone, and zones sit a multiple of fifteen minutes from UTC, so
 * it must agree with the instant's minutes to that multiple.
 */
function timeDenotesInstant(token, atMs) {
  if (!Number.isFinite(atMs)) return false;
  const zoned = /T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(token);
  if (zoned) {
    const written = Date.parse(token);
    return Number.isFinite(written) && Math.floor(written / 60_000) === Math.floor(atMs / 60_000);
  }
  const clock = /(\d{1,2}):(\d{2})(?!\d)/.exec(token.includes("T") ? token.split("T")[1] : token);
  if (!clock) return false;
  const minutes = Number(clock[2]);
  if (minutes > 59) return false;
  return (minutes - new Date(atMs).getUTCMinutes()) % 15 === 0;
}

/** The length of the quote lines (`> …`) that open `raw` and end before `limit`. */
function leadingQuoteLength(raw, limit) {
  let length = 0;
  while (raw.startsWith(">", length)) {
    const lineEnd = raw.indexOf("\n", length);
    if (lineEnd === -1 || lineEnd + 1 > limit) break;
    length = lineEnd + 1;
  }
  return length;
}

/**
 * Keeps the first line of `text` a paragraph when markdown would read its
 * opening characters as a heading, a quote, a list or an indented code block.
 * Used for words a source wrote after a name on the same line, where they
 * were inline text.
 */
function asInlineStart(text) {
  const unindented = text.replace(/^[ \t]+/, "");
  if (/^(?:#{1,6}(?:[ \t]|$)|>|[-+*](?:[ \t]|$))/.test(unindented)) return `\\${unindented}`;
  const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(unindented);
  if (ordered) return `${ordered[1]}\\${ordered[2]}${unindented.slice(ordered[0].length)}`;
  return unindented;
}

/** The text a source wrote around an item's words: its heading, markers, placeholders. */
export function textAroundWords(content, item) {
  if (item.textStart == null || item.textEnd == null) return content.slice(item.start, item.end);
  return content.slice(item.start, item.textStart) + content.slice(item.textEnd, item.end);
}

const FIRST_TIME = new RegExp(TIME);

/**
 * What an item's block shows of the body, as markdown source, and what that
 * text already says about the item:
 *
 * - `quote`: the quote lines the source put first (the message a reply
 *   answers), or `""`.
 * - `body`: the rest of the item's range, exactly as the source wrote it,
 *   media placeholders, reactions and edit markers included.
 * - `attributed`: true when the source's own "time name:" heading was taken
 *   out of `body`, because it restates the item's author and time and the
 *   block shows those itself. It is taken out only when it names the author
 *   verbatim and a time that can be the item's; otherwise `body` keeps the
 *   source's line whole.
 * - `namesAuthor`, `namesTime`: whether `body` still states the author's name
 *   and the item's time, so the block need not say them again.
 */
export function itemBody(content, item) {
  const raw = content.slice(item.start, item.end);
  const prefixLength = (item.textStart ?? item.end) - item.start;
  const quoteLength = leadingQuoteLength(raw, prefixLength);
  const quote = raw.slice(0, quoteLength);
  const rest = raw.slice(quoteLength);
  const name = typeof item.author?.name === "string" ? item.author.name : "";
  const atMs = Date.parse(item.at);
  if (name !== "" && !(item.flags ?? []).includes("system")) {
    const match = attributionPattern(name).exec(rest);
    if (
      match &&
      match[0].length <= prefixLength - quoteLength &&
      (match[1] === undefined || item.parent != null) &&
      timeDenotesInstant(match[2] ?? match[3] ?? match[4], atMs)
    ) {
      return {
        quote,
        body: asInlineStart(rest.slice(match[0].length)),
        attributed: true,
        namesAuthor: false,
        namesTime: false,
      };
    }
  }
  const around = textAroundWords(content, item).slice(quoteLength);
  const written = FIRST_TIME.exec(around);
  return {
    quote,
    body: rest,
    attributed: false,
    namesAuthor: name !== "" && around.includes(name),
    namesTime: written !== null && timeDenotesInstant(written[0], atMs),
  };
}

/**
 * Where an item's parent is, given the document's items by id:
 *
 * - `{ kind: "local", item }`: an item of this document.
 * - `{ kind: "document", documentId, itemId, title, at }`: an item of
 *   another document the reader may open.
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
