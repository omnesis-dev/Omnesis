// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Items: the separately authored pieces a document's body is made of.
 *
 * A source that renders many things into one document — a day of a chat, a
 * day of notes, a session of turns — declares where each one sits in the body
 * and who wrote it. The body stays the single copy of the words; an item is a
 * pointer into it plus the facts the body cannot carry reliably: a stable id,
 * its own time, its author, what it answers.
 *
 * Declaring items is optional, per document. A document without them behaves
 * exactly as it always has.
 */

import { PERSON_IDENTIFIER_KINDS } from "./document.js";
import type { PersonIdentifier } from "./document.js";

/** The version of the {@link DocumentItems} shape this build writes. */
export const DOCUMENT_ITEMS_VERSION = 1;

/** Upper bounds a declaration must respect; the gateway refuses anything past them. */
export const DOCUMENT_ITEM_LIMITS = {
  /** Items in one document. A source with more starts a continuation document. */
  items: 20_000,
  idChars: 256,
  nameChars: 256,
  fingerprintChars: 64,
  identifiers: 8,
  identifierChars: 320,
  externalIdChars: 1024,
} as const;

/**
 * Facts about an item that the source knows and the text does not state.
 *
 * - `fromSelf`: the account's owner wrote it.
 * - `mentionsSelf`: it addresses the owner by a platform mention.
 * - `repliesToSelf`: its parent was written by the owner.
 * - `automated`: a bot, an integration or an agent wrote it, not a person.
 * - `edited`: its words were changed after it was first written.
 * - `system`: the platform wrote it (someone joined, a call was missed);
 *   it has no author's words.
 */
export const DOCUMENT_ITEM_FLAGS = [
  "fromSelf",
  "mentionsSelf",
  "repliesToSelf",
  "automated",
  "edited",
  "system",
] as const;

export type DocumentItemFlag = (typeof DOCUMENT_ITEM_FLAGS)[number];

/**
 * Who wrote an item, as the source knows them.
 *
 * A source knows its own platform's handles, never an Omnesis person, so the
 * author is named by identifiers of the same kinds a document's `people`
 * carry. The gateway resolves them to a person when it reads the item.
 */
export interface DocumentItemAuthor {
  /** The name the body shows for this author, when the source has one. */
  name?: string;
  identifiers?: PersonIdentifier[];
  /** The author is the account's owner. */
  isSelf?: boolean;
  /** Omitted means a person. An `agent` is software and never resolves to one. */
  kind?: "person" | "agent";
}

/** The item an item answers or belongs under. */
export interface DocumentItemParent {
  /** The parent's {@link DocumentItem.id}. */
  id: string;
  /**
   * The `externalId` of the document that holds the parent, when it is not
   * this one: a reply written the day after the message it answers.
   */
  externalId?: string;
}

/** One item of a document. Offsets are UTF-16 code units into `content`. */
export interface DocumentItem {
  /**
   * The source's own id for the item, stable for as long as the item exists
   * and unique among every item the source produces, across its documents.
   */
  id: string;
  /** When the item was written, ISO 8601. */
  at: string;
  author?: DocumentItemAuthor;
  flags?: DocumentItemFlag[];
  parent?: DocumentItemParent;
  /** Everything the body shows for the item: its heading, words, markers. */
  start: number;
  end: number;
  /**
   * The author's own words inside `[start, end)`, without the time, the name,
   * reaction or edit markers. Omitted when the item has no words.
   */
  textStart?: number;
  textEnd?: number;
  /**
   * The words were spoken, and are the transcript of a recording: a voice
   * note. Absent for words that were written. It is a field of its own rather
   * than a {@link DocumentItemFlag} because a gateway drops a declaration that
   * holds a flag it does not know, and ignores a field it does not know.
   */
  transcribed?: true;
  /**
   * An opaque value that changes exactly when the item's words change. It is
   * only ever compared with an earlier value for the same item.
   */
  fingerprint: string;
}

/** What a document says about its items. */
export interface DocumentItems {
  version: typeof DOCUMENT_ITEMS_VERSION;
  /** In body order: each item starts at or after the end of the one before. */
  items: DocumentItem[];
}

/**
 * This document is one part of something too large for a single body.
 *
 * A source that reaches a size limit keeps writing into a further document
 * instead of dropping what does not fit. Part 1 keeps the `externalId` the
 * whole thing would have had; later parts take their own. Every part names
 * that first id as `of` and says how many parts there are now, so the gateway
 * can remove a part that no longer exists when the whole shrinks.
 *
 * A source that splits declares a whole that fits in one document as part 1
 * of 1: that is what tells the gateway the whole is complete in one document
 * now, so any later parts it stored go. A document that declares no
 * continuation comes from a producer that does not split, and the gateway
 * leaves the later parts stored under its id as they are.
 */
export interface DocumentContinuation {
  /** The `externalId` of part 1. */
  of: string;
  /** This part's position, from 1. */
  part: number;
  /** How many parts there are. */
  parts: number;
}

/** The most parts one thing may be split into. */
export const DOCUMENT_CONTINUATION_MAX_PARTS = 1_000;

/** Whether a continuation declares a whole complete in one document: part 1 of 1. */
export function continuationDeclaresWhole(continuation: DocumentContinuation): boolean {
  return continuation.parts === 1;
}

/** The `externalId` of a part: part 1 is the base id itself. */
export function continuationExternalId(base: string, part: number): string {
  return part <= 1 ? base : `${base}#part-${part}`;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Whether cutting `content` at `offset` would separate the two halves of one character. */
function splitsSurrogatePair(content: string, offset: number): boolean {
  if (offset <= 0 || offset >= content.length) return false;
  return (
    isHighSurrogate(content.charCodeAt(offset - 1)) && isLowSurrogate(content.charCodeAt(offset))
  );
}

function isOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function authorProblem(author: unknown): string | null {
  if (typeof author !== "object" || author === null || Array.isArray(author)) {
    return "author is not an object";
  }
  const a = author as Record<string, unknown>;
  if (a.name !== undefined && !isBoundedString(a.name, DOCUMENT_ITEM_LIMITS.nameChars)) {
    return "author.name is empty or too long";
  }
  if (a.isSelf !== undefined && typeof a.isSelf !== "boolean") return "author.isSelf is not a flag";
  if (a.kind !== undefined && a.kind !== "person" && a.kind !== "agent") {
    return "author.kind is not person or agent";
  }
  if (a.identifiers !== undefined) {
    if (!Array.isArray(a.identifiers) || a.identifiers.length > DOCUMENT_ITEM_LIMITS.identifiers) {
      return "author.identifiers is not a short list";
    }
    for (const identifier of a.identifiers) {
      if (typeof identifier !== "object" || identifier === null) {
        return "author.identifiers holds a non-object";
      }
      const { kind, value } = identifier as Record<string, unknown>;
      if (!(PERSON_IDENTIFIER_KINDS as readonly unknown[]).includes(kind)) {
        return "author.identifiers holds an unknown kind";
      }
      if (!isBoundedString(value, DOCUMENT_ITEM_LIMITS.identifierChars)) {
        return "author.identifiers holds an empty or oversized value";
      }
    }
  }
  return null;
}

/**
 * Check an item declaration against the body it points into.
 *
 * Returns `null` when it is sound, otherwise one sentence naming the first
 * thing wrong. Pure and allocation-light: it runs on every document that
 * declares items, on both sides of the wire.
 */
export function documentItemsProblem(content: string, declaration: unknown): string | null {
  if (typeof declaration !== "object" || declaration === null || Array.isArray(declaration)) {
    return "items is not an object";
  }
  const { version, items } = declaration as Record<string, unknown>;
  if (version !== DOCUMENT_ITEMS_VERSION) return `items.version is not ${DOCUMENT_ITEMS_VERSION}`;
  if (!Array.isArray(items)) return "items.items is not a list";
  if (items.length > DOCUMENT_ITEM_LIMITS.items) {
    return `items.items holds more than ${DOCUMENT_ITEM_LIMITS.items} items`;
  }
  const seen = new Set<string>();
  let previousEnd = 0;
  for (let index = 0; index < items.length; index += 1) {
    const raw: unknown = items[index];
    const where = `item ${index}`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return `${where} is not an object`;
    }
    const item = raw as Record<string, unknown>;
    if (!isBoundedString(item.id, DOCUMENT_ITEM_LIMITS.idChars)) {
      return `${where} has an empty or oversized id`;
    }
    if (seen.has(item.id)) return `${where} repeats the id of an earlier item`;
    seen.add(item.id);
    if (typeof item.at !== "string" || Number.isNaN(Date.parse(item.at))) {
      return `${where} has no readable time`;
    }
    if (!isBoundedString(item.fingerprint, DOCUMENT_ITEM_LIMITS.fingerprintChars)) {
      return `${where} has an empty or oversized fingerprint`;
    }
    const { start, end, textStart, textEnd } = item;
    if (!isOffset(start) || !isOffset(end) || start >= end || end > content.length) {
      return `${where} has a range outside the body`;
    }
    if (start < previousEnd) return `${where} starts before the previous item ends`;
    previousEnd = end;
    if (splitsSurrogatePair(content, start) || splitsSurrogatePair(content, end)) {
      return `${where} has a range that splits a character`;
    }
    if ((textStart === undefined) !== (textEnd === undefined)) {
      return `${where} has half a text range`;
    }
    if (textStart !== undefined) {
      if (
        !isOffset(textStart) ||
        !isOffset(textEnd) ||
        textStart < start ||
        textEnd > end ||
        textStart > textEnd
      ) {
        return `${where} has a text range outside its own range`;
      }
      if (splitsSurrogatePair(content, textStart) || splitsSurrogatePair(content, textEnd)) {
        return `${where} has a text range that splits a character`;
      }
    }
    if (item.flags !== undefined) {
      if (
        !Array.isArray(item.flags) ||
        item.flags.some((flag) => !(DOCUMENT_ITEM_FLAGS as readonly unknown[]).includes(flag))
      ) {
        return `${where} has an unknown flag`;
      }
    }
    if (item.transcribed !== undefined && item.transcribed !== true) {
      return `${where} has a transcribed mark that is not true`;
    }
    if (item.author !== undefined) {
      const problem = authorProblem(item.author);
      if (problem) return `${where}: ${problem}`;
    }
    if (item.parent !== undefined) {
      if (typeof item.parent !== "object" || item.parent === null) {
        return `${where} has a parent that is not an object`;
      }
      const parent = item.parent as Record<string, unknown>;
      if (!isBoundedString(parent.id, DOCUMENT_ITEM_LIMITS.idChars)) {
        return `${where} has a parent with an empty or oversized id`;
      }
      if (
        parent.externalId !== undefined &&
        !isBoundedString(parent.externalId, DOCUMENT_ITEM_LIMITS.externalIdChars)
      ) {
        return `${where} has a parent with an empty or oversized document id`;
      }
      if (parent.externalId === undefined && parent.id === item.id) {
        return `${where} names itself as its parent`;
      }
    }
  }
  return null;
}

/** Check a continuation declaration. Returns `null` when sound. */
export function documentContinuationProblem(
  externalId: string,
  continuation: unknown,
): string | null {
  if (typeof continuation !== "object" || continuation === null || Array.isArray(continuation)) {
    return "continuation is not an object";
  }
  const { of, part, parts } = continuation as Record<string, unknown>;
  if (!isBoundedString(of, DOCUMENT_ITEM_LIMITS.externalIdChars)) {
    return "continuation.of is empty or too long";
  }
  if (
    typeof part !== "number" ||
    typeof parts !== "number" ||
    !Number.isInteger(part) ||
    !Number.isInteger(parts) ||
    part < 1 ||
    part > parts ||
    parts > DOCUMENT_CONTINUATION_MAX_PARTS
  ) {
    return "continuation.part is not a position within continuation.parts";
  }
  if (externalId !== continuationExternalId(of, part)) {
    return "continuation does not match the document's externalId";
  }
  return null;
}

/**
 * A 106-bit fingerprint of a string, as 27 hex-ish characters.
 *
 * Not cryptographic and not meant to be: it tells an edited item from an
 * unedited one, and it has to run wherever a source renders, including
 * runtimes without a crypto module.
 */
export function itemFingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
    h3 = Math.imul(h3 ^ code, 2246822507);
    h4 = Math.imul(h4 ^ code, 3266489909);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
  h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909);
  const part = (value: number): string => (value >>> 0).toString(36).padStart(7, "0");
  return `${part(h1)}${part(h2)}${part(h3)}${part(h4)}`.slice(0, 27);
}

/** The facts of an item a renderer supplies; the writer works out the ranges. */
export interface DocumentItemFacts {
  id: string;
  /** ISO 8601, or epoch milliseconds. */
  at: string | number;
  author?: DocumentItemAuthor;
  flags?: readonly DocumentItemFlag[];
  parent?: DocumentItemParent;
  /**
   * What the fingerprint is taken over when it should not be the item's
   * words: a call's duration and outcome, say.
   */
  fingerprintOf?: string;
}

/** Writes one item's rendering. See {@link ItemizedText.item}. */
export interface ItemWriter {
  /** Text that is part of the item but not the author's words: time, name, markers. */
  append(text: string): this;
  /** The author's words. Calls must be contiguous: nothing appended between two of them. */
  text(text: string): this;
  /**
   * The author's words where they were spoken and this is their transcript.
   * Part of the same run as {@link text}, and marks the item `transcribed`.
   */
  transcript(text: string): this;
}

/**
 * Builds a body and its item declaration together, so the offsets cannot
 * drift from the text they describe.
 *
 * A renderer appends the body in order. Text outside any item (a title, a
 * totals line, a separator) goes through {@link append}; each item goes
 * through {@link item}, which records where it landed.
 */
export class ItemizedText {
  private readonly pieces: string[] = [];
  private length = 0;
  private readonly declared: DocumentItem[] = [];
  private readonly ids = new Set<string>();

  /** Append text that belongs to no item. */
  append(text: string): this {
    this.pieces.push(text);
    this.length += text.length;
    return this;
  }

  /** How long the body is so far, in UTF-16 code units. */
  get size(): number {
    return this.length;
  }

  /** How many items have been written. */
  get count(): number {
    return this.declared.length;
  }

  /**
   * Append one item. `write` receives a writer and appends the item's whole
   * rendering through it. An item whose rendering is empty is not declared,
   * and its id stays free. The writer is only valid during the call.
   */
  item(facts: DocumentItemFacts, write: (writer: ItemWriter) => void): this {
    if (this.ids.has(facts.id)) {
      throw new Error(`Item id written twice in one document: ${facts.id}`);
    }
    const start = this.length;
    let textStart: number | undefined;
    let textEnd: number | undefined;
    const words: string[] = [];
    let transcribed = false;
    const writer: ItemWriter = {
      append: (text) => {
        this.append(text);
        return writer;
      },
      text: (text) => {
        // An empty run holds no words: it neither opens a text range nor
        // counts as a second one.
        if (text.length === 0) return writer;
        if (textEnd !== undefined && textEnd !== this.length) {
          throw new Error(`Item ${facts.id} has two separate runs of text`);
        }
        textStart ??= this.length;
        this.append(text);
        textEnd = this.length;
        words.push(text);
        return writer;
      },
      transcript: (text) => {
        if (text.length > 0) transcribed = true;
        return writer.text(text);
      },
    };
    write(writer);
    const end = this.length;
    if (end === start) return this;
    this.ids.add(facts.id);
    const at = typeof facts.at === "number" ? new Date(facts.at).toISOString() : facts.at;
    const item: DocumentItem = {
      id: facts.id,
      at,
      start,
      end,
      fingerprint: itemFingerprint(facts.fingerprintOf ?? words.join("")),
    };
    if (facts.author) item.author = facts.author;
    if (facts.flags && facts.flags.length > 0) item.flags = [...new Set(facts.flags)];
    if (facts.parent) item.parent = facts.parent;
    if (textStart !== undefined && textEnd !== undefined) {
      item.textStart = textStart;
      item.textEnd = textEnd;
    }
    if (transcribed) item.transcribed = true;
    this.declared.push(item);
    return this;
  }

  /** The finished body and the declaration that describes it. */
  finish(): { content: string; items: DocumentItems } {
    return {
      content: this.pieces.join(""),
      items: { version: DOCUMENT_ITEMS_VERSION, items: this.declared },
    };
  }
}

/** One unit a body is assembled from when it may need more than one document. */
export interface ItemizedBlock {
  /** Absent for text that belongs to no item, such as a separator line. */
  facts?: DocumentItemFacts;
  /** Renders the block. For an item, exactly what {@link ItemizedText.item} takes. */
  write: (writer: ItemWriter) => void;
}

/** One document's worth of a split body. */
export interface ItemizedPart {
  content: string;
  items: DocumentItems;
  /** Part 1 of 1 when everything fits in one document. */
  continuation: DocumentContinuation;
  externalId: string;
}

/**
 * Render blocks into as many documents as the size limit requires.
 *
 * Blocks are never cut: a part ends before the block that would take it past
 * `maxChars` (one oversized block still gets a part to itself) or past the
 * number of items one document may declare. Every part
 * starts with `header(part, parts)` and blocks are joined by `separator`.
 * When everything fits, the result is one part with the content the source
 * produced before it could split, declared part 1 of 1.
 */
export function renderItemizedParts(options: {
  externalId: string;
  maxChars: number;
  separator: string;
  header: (part: number, parts: number) => string;
  footer?: (part: number, parts: number) => string;
  blocks: readonly ItemizedBlock[];
}): ItemizedPart[] {
  const { externalId, maxChars, separator, header, footer, blocks } = options;
  const ids = new Set<string>();
  for (const block of blocks) {
    if (!block.facts) continue;
    // One part's writer only sees its own items, so an id repeated in two
    // parts has to be caught across the whole.
    if (ids.has(block.facts.id)) {
      throw new Error(`Item id written twice in one document: ${block.facts.id}`);
    }
    ids.add(block.facts.id);
  }
  const sizes = blocks.map((block) => {
    let size = 0;
    const add = (text: string): ItemWriter => {
      size += text.length;
      return measure;
    };
    const measure: ItemWriter = { append: add, text: add, transcript: add };
    block.write(measure);
    return size;
  });
  const overheadOf = (part: number, parts: number): number =>
    header(part, parts).length + (footer ? footer(part, parts).length : 0);
  const whole =
    sizes.reduce((total, size) => total + size, 0) +
    separator.length * Math.max(0, blocks.length - 1);
  const groups: number[][] = [[]];
  if (overheadOf(1, 1) + whole <= maxChars && ids.size <= DOCUMENT_ITEM_LIMITS.items) {
    // Sized with the header a single document really gets, so a body that
    // fits one document is never split by the allowance made for more.
    groups[0] = blocks.map((_, index) => index);
  } else {
    // The part count is not known until the blocks are grouped. A header's
    // length depends on it only through its digits, so sizing with the
    // largest allowed count never underestimates.
    const overhead = (part: number): number => overheadOf(part, DOCUMENT_CONTINUATION_MAX_PARTS);
    let used = overhead(1);
    let items = 0;
    blocks.forEach((block, index) => {
      const size = sizes[index] ?? 0;
      const declares = block.facts ? 1 : 0;
      let group = groups[groups.length - 1] as number[];
      const cost = size + (group.length > 0 ? separator.length : 0);
      if (
        group.length > 0 &&
        (used + cost > maxChars || items + declares > DOCUMENT_ITEM_LIMITS.items)
      ) {
        group = [];
        groups.push(group);
        used = overhead(groups.length) + size;
        items = declares;
      } else {
        used += cost;
        items += declares;
      }
      group.push(index);
    });
  }
  if (groups.length > DOCUMENT_CONTINUATION_MAX_PARTS) {
    throw new Error(
      `${externalId} needs ${groups.length} documents, more than the ${DOCUMENT_CONTINUATION_MAX_PARTS} one thing may be split into`,
    );
  }
  const parts = groups.length;
  return groups.map((group, groupIndex) => {
    const part = groupIndex + 1;
    const out = new ItemizedText();
    out.append(header(part, parts));
    group.forEach((blockIndex, position) => {
      const block = blocks[blockIndex] as ItemizedBlock;
      if (position > 0) out.append(separator);
      if (block.facts) out.item(block.facts, block.write);
      else {
        const add = (text: string): ItemWriter => {
          out.append(text);
          return plain;
        };
        const plain: ItemWriter = { append: add, text: add, transcript: add };
        block.write(plain);
      }
    });
    if (footer) out.append(footer(part, parts));
    const finished = out.finish();
    return {
      ...finished,
      externalId: continuationExternalId(externalId, part),
      continuation: { of: externalId, part, parts },
    };
  });
}

/** The share of a part's limit, from its end, searched for a paragraph or line break to cut at. */
const TEXT_BREAK_WINDOW = 0.5;
/** The share searched for a space when the window holds no line break. */
const TEXT_SPACE_WINDOW = 0.25;

/**
 * Cut `text` into pieces of at most `maxChars` UTF-16 code units that join
 * back to exactly `text`.
 *
 * A piece ends after the last paragraph break in the second half of its
 * limit; failing that after the last line break there; failing that after
 * the last space or tab in its final quarter; and only then at the limit
 * itself, one unit earlier when the limit falls between the two halves of
 * one character. A text within the limit is returned whole.
 */
export function splitTextAtBoundaries(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new Error(`A text cannot be split into pieces of ${maxChars} characters`);
  }
  const pieces: string[] = [];
  let start = 0;
  while (text.length - start > maxChars) {
    const limit = start + maxChars;
    const breakFloor = limit - Math.floor(maxChars * TEXT_BREAK_WINDOW);
    const window = text.slice(breakFloor, limit);
    let cut = -1;
    const paragraph = window.lastIndexOf("\n\n");
    if (paragraph >= 0) cut = breakFloor + paragraph + 2;
    if (cut < 0) {
      const line = window.lastIndexOf("\n");
      if (line >= 0) cut = breakFloor + line + 1;
    }
    if (cut < 0) {
      const spaceFloor = limit - Math.floor(maxChars * TEXT_SPACE_WINDOW);
      const tail = text.slice(spaceFloor, limit);
      const space = Math.max(tail.lastIndexOf(" "), tail.lastIndexOf("\t"));
      if (space >= 0) cut = spaceFloor + space + 1;
    }
    if (cut < 0) {
      cut = splitsSurrogatePair(text, limit) ? limit - 1 : limit;
      // A limit of one unit cannot hold a two-unit character; it goes whole.
      if (cut <= start) cut = limit + 1;
    }
    pieces.push(text.slice(start, cut));
    start = cut;
  }
  if (start < text.length || pieces.length === 0) pieces.push(text.slice(start));
  return pieces;
}

/** One document's worth of a split text. */
export interface TextPart {
  externalId: string;
  content: string;
  /** Part 1 of 1 when the body fits in one document. */
  continuation: DocumentContinuation;
  /** This part's position, from 1, and how many there are. */
  part: number;
  parts: number;
}

/**
 * Render one long text into as many documents as the size limit requires.
 *
 * `maxChars` bounds the share of `body` one part carries; `header` and
 * `footer` are added around it and are not counted. The body is cut by
 * {@link splitTextAtBoundaries}; the blank space a cut falls after is not
 * kept at the end of that part, nor the line breaks at the start of the next,
 * and a piece that held nothing else makes no part. A body within
 * the limit yields one part declared part 1 of 1, `header(1, 1) + body +
 * footer(1, 1)`: the content the source produced before it could split.
 */
export function renderTextParts(options: {
  externalId: string;
  maxChars: number;
  body: string;
  header: (part: number, parts: number) => string;
  footer?: (part: number, parts: number) => string;
}): TextPart[] {
  const { externalId, maxChars, body, header, footer } = options;
  let pieces = splitTextAtBoundaries(body, maxChars);
  if (pieces.length > 1) {
    const last = pieces.length - 1;
    pieces = pieces
      .map((piece, index) => {
        let from = 0;
        let to = piece.length;
        if (index > 0) while (from < to && isLineBreak(piece.charCodeAt(from))) from += 1;
        if (index < last) while (to > from && isBlank(piece.charCodeAt(to - 1))) to -= 1;
        return piece.slice(from, to);
      })
      .filter((piece) => piece.length > 0);
    if (pieces.length === 0) pieces = [""];
  }
  if (pieces.length > DOCUMENT_CONTINUATION_MAX_PARTS) {
    throw new Error(
      `${externalId} needs ${pieces.length} documents, more than the ${DOCUMENT_CONTINUATION_MAX_PARTS} one thing may be split into`,
    );
  }
  const parts = pieces.length;
  return pieces.map((piece, index) => {
    const part = index + 1;
    return {
      externalId: continuationExternalId(externalId, part),
      content: `${header(part, parts)}${piece}${footer ? footer(part, parts) : ""}`,
      part,
      parts,
      continuation: { of: externalId, part, parts },
    };
  });
}

function isLineBreak(code: number): boolean {
  return code === 0x0a || code === 0x0d;
}

function isBlank(code: number): boolean {
  return isLineBreak(code) || code === 0x20 || code === 0x09;
}

/**
 * Every `externalId` a whole of `parts` documents is stored under: the base
 * id, then one per later part. A source names all of them wherever it names
 * the whole: a snapshot, an exists-check, a deletion. A count below 2 names
 * the base id alone. A count that is not a safe integer, or is above
 * {@link DOCUMENT_CONTINUATION_MAX_PARTS}, is refused before anything is
 * allocated: it can only come from corrupt state.
 */
export function continuationExternalIds(base: string, parts: number): string[] {
  if (!Number.isSafeInteger(parts) || parts > DOCUMENT_CONTINUATION_MAX_PARTS) {
    throw new Error(
      `${base} cannot have ${parts} parts: a whole has at most ${DOCUMENT_CONTINUATION_MAX_PARTS}`,
    );
  }
  const ids = [base];
  for (let part = 2; part <= parts; part += 1) ids.push(continuationExternalId(base, part));
  return ids;
}
