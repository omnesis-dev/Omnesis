// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DocumentItem, LibraryDocument } from "./document-content.js";

// A document's body cut along its items: one message, call, turn or comment each. The library
// names the UTF-16 range of `content` each item occupies and, inside it, the author's own words.
// A list that does not describe the content is refused, and the body is then shown whole.

export type ItemContent =
  /** The words, and what the source wrote after them. The byline replaces what comes before. */
  | {
      readonly kind: "words";
      readonly words: string;
      readonly literal: boolean;
      readonly trail: string;
    }
  /** An item without an author or words of its own, as the source wrote it. */
  | { readonly kind: "whole"; readonly text: string };

export type Reply =
  | { readonly kind: "here"; readonly item: DocumentItem; readonly excerpt: string }
  | {
      readonly kind: "elsewhere";
      readonly documentId: string;
      readonly itemId: string;
      readonly title: string;
    }
  | { readonly kind: "unavailable" };

export type Segment =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "item";
      readonly item: DocumentItem;
      readonly content: ItemContent;
      readonly reply: Reply | undefined;
    };

const isOffset = (value: number, max: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= max;

/** True when `offset` falls between the two halves of one character. */
function splitsCharacter(content: string, offset: number): boolean {
  if (offset <= 0 || offset >= content.length) return false;
  const before = content.charCodeAt(offset - 1);
  const after = content.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function describesContent(content: string, item: DocumentItem, floor: number): boolean {
  const { start, end } = item;
  const { length } = content;
  if (!isOffset(start, length) || !isOffset(end, length) || start < floor || end < start) {
    return false;
  }
  const textStart = item.textStart ?? undefined;
  const textEnd = item.textEnd ?? undefined;
  if ((textStart === undefined) !== (textEnd === undefined)) return false;
  if (textStart !== undefined && textEnd !== undefined) {
    if (!isOffset(textStart, length) || !isOffset(textEnd, length)) return false;
    if (textStart < start || textEnd > end || textEnd < textStart) return false;
  }
  return ![start, end, textStart ?? start, textEnd ?? end].some((offset) =>
    splitsCharacter(content, offset),
  );
}

/** Keeps words that start partway through a line inline, whatever markdown would make of them. */
function asInlineStart(text: string): string {
  const plain = text.replace(/^[ \t]+/, "");
  if (/^(?:#{1,6}(?:[ \t]|$)|>|[-+*](?:[ \t]|$))/.test(plain)) return `\\${plain}`;
  const ordered = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(plain);
  return ordered ? `${ordered[1]}\\${ordered[2]}${plain.slice(ordered[0].length)}` : plain;
}

const OPENING_FENCE = /(?:^|\n) {0,3}(`{3,}|~{3,})[^\n`]*\n$/;

/** The length of the line that closes a code fence opened just before the words. */
function closingFence(before: string, after: string): number | undefined {
  const mark = OPENING_FENCE.exec(before)?.[1];
  if (!mark) return undefined;
  const closing = new RegExp(`^\\n {0,3}${mark[0]}{${mark.length},}[ \\t]*(?:\\n|$)`);
  return closing.exec(after)?.[0].length;
}

function itemContent(content: string, item: DocumentItem): ItemContent {
  const { start, end, author } = item;
  const textStart = item.textStart ?? 0;
  const textEnd = item.textEnd ?? 0;
  if (!author || textEnd <= textStart) return { kind: "whole", text: content.slice(start, end) };
  const words = content.slice(textStart, textEnd);
  const after = content.slice(textEnd, end);
  const closing = closingFence(content.slice(start, textStart), after);
  if (closing !== undefined) {
    return { kind: "words", words, literal: true, trail: after.slice(closing).trim() };
  }
  const startsLine = textStart === 0 || content[textStart - 1] === "\n";
  return {
    kind: "words",
    words: startsLine ? words : asInlineStart(words),
    literal: false,
    trail: after.trim(),
  };
}

const EXCERPT_CHARS = 140;

function excerptOf(content: string, item: DocumentItem): string {
  const text = content.slice(item.textStart ?? item.start, item.textEnd ?? item.end);
  const characters = [
    ...text
      .slice(0, EXCERPT_CHARS * 8)
      .replace(/\s+/g, " ")
      .trim(),
  ];
  if (characters.length <= EXCERPT_CHARS && text.length <= EXCERPT_CHARS * 8) {
    return characters.join("");
  }
  return `${characters.slice(0, EXCERPT_CHARS).join("").trimEnd()}…`;
}

function replyOf(
  document: LibraryDocument,
  item: DocumentItem,
  byId: ReadonlyMap<string, DocumentItem>,
): Reply | undefined {
  const { parent } = item;
  if (!parent) return undefined;
  if (parent.documentId && parent.documentId !== document.id) {
    return {
      kind: "elsewhere",
      documentId: parent.documentId,
      itemId: parent.id,
      title: parent.title ?? "",
    };
  }
  const local = byId.get(parent.id);
  return local && local !== item
    ? { kind: "here", item: local, excerpt: excerptOf(document.content, local) }
    : { kind: "unavailable" };
}

/** The body as items and the text between them, or undefined when it has no usable items. */
export function documentSegments(document: LibraryDocument): readonly Segment[] | undefined {
  const { content } = document;
  const items = document.items ?? [];
  if (items.length === 0) return undefined;
  const byId = new Map(items.map((item) => [item.id, item]));
  if (byId.size !== items.length || byId.has("")) return undefined;
  const segments: Segment[] = [];
  const addText = (text: string): void => {
    if (text.trim()) segments.push({ kind: "text", text });
  };
  let end = 0;
  for (const item of items) {
    if (!describesContent(content, item, end)) return undefined;
    addText(content.slice(end, item.start));
    segments.push({
      kind: "item",
      item,
      content: itemContent(content, item),
      reply: replyOf(document, item, byId),
    });
    end = item.end;
  }
  addText(content.slice(end));
  return segments;
}

const NOUNS: Readonly<Record<string, string>> = {
  message: "messages",
  call: "calls",
  voicemail: "voicemails",
  turn: "turns",
  comment: "comments",
  entry: "entries",
};

/** What the source calls one item, when there are words for it here. */
export const itemNoun = (noun: string | null | undefined): string =>
  noun && Object.hasOwn(NOUNS, noun) ? noun : "entry";
export const itemNouns = (noun: string | null | undefined): string => NOUNS[itemNoun(noun)]!;

const isOwn = (item: DocumentItem): boolean =>
  item.author?.isSelf === true || item.flags?.includes("fromSelf") === true;

export function authorName(item: DocumentItem): string | undefined {
  if (isOwn(item)) return "You";
  const { author } = item;
  return author?.personName || author?.name || (author?.kind === "agent" ? "Agent" : undefined);
}

/** "In reply to Maya in Weekend plans", above an item that answers another. */
export function replyTitle(
  item: DocumentItem,
  reply: Reply,
  noun: string | null | undefined,
): string {
  const earlier = `In reply to an earlier ${itemNoun(noun)}`;
  if (reply.kind === "unavailable") return `${earlier} · Not available here`;
  const toOwner =
    item.flags?.includes("repliesToSelf") || (reply.kind === "here" && isOwn(reply.item));
  const name = toOwner
    ? "you"
    : ((reply.kind === "here" ? authorName(reply.item) : undefined) ?? item.parent?.authorName);
  const sentence = name ? `In reply to ${name}` : earlier;
  return reply.kind === "elsewhere" && reply.title ? `${sentence} in ${reply.title}` : sentence;
}
