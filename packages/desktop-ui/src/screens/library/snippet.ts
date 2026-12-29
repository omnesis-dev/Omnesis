// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Span } from "../../protocol/shapes.js";

const EXCERPT_CHARS = 240;
const LEAD_CHARS = 36;
/** A first match past this point moves the start of the excerpt towards it. */
const LATE_MATCH = 60;

/** The words of a query a result can contain: no filters, quotes or single letters. */
export function searchTerms(query: string): string[] {
  const words = query
    // A filter goes as a whole, also when its value is quoted words.
    .replace(/\S+:(?:"[^"]*"?|\S*)/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^["'()*#]+|["'()*]+$/g, ""))
    .filter((word) => [...word].length >= 2);
  return [...new Set(words)];
}

/** Lower case without accents, with the place in `text` every character came from. */
function folded(text: string): { text: string; at: number[] } {
  let result = "";
  const at: number[] = [];
  let index = 0;
  for (const character of text) {
    const plain = character.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let unit = 0; unit < plain.length; unit++) at.push(index);
    result += plain;
    index += character.length;
  }
  at.push(text.length);
  return { text: result, at };
}

/** Where the terms occur in `text`, in order and without overlaps. */
function matches(text: string, terms: readonly string[]): [number, number][] {
  const inside = folded(text);
  const found: [number, number][] = [];
  for (const term of terms) {
    const wanted = folded(term).text;
    if (!wanted) continue;
    for (let from = inside.text.indexOf(wanted); from >= 0;) {
      const end = from + wanted.length;
      found.push([inside.at[from]!, inside.at[end]!]);
      from = inside.text.indexOf(wanted, end);
    }
  }
  found.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of found) {
    const last = merged.at(-1);
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

export function highlighted(text: string, terms: readonly string[]): Span[] {
  const spans: Span[] = [];
  let end = 0;
  for (const [from, to] of matches(text, terms)) {
    if (from > end) spans.push({ text: text.slice(end, from) });
    spans.push({ text: text.slice(from, to), bold: true, highlight: true });
    end = to;
  }
  if (end < text.length) spans.push({ text: text.slice(end) });
  return spans;
}

const FIELD = /^\*\*([^*\n]+):\*\*\s*(.*)$/;

/**
 * What a result shows of the text that matched. A passage that starts with the document's title and
 * its fields repeats the row it is shown in, so the body comes first, after any field that holds a
 * term the body does not.
 */
export function passage(chunk: string, terms: readonly string[]): string {
  const lines = chunk.trim().split("\n");
  if (lines[0]?.startsWith("# ")) lines.shift();
  while (lines[0]?.trim() === "") lines.shift();
  const fields: string[] = [];
  while (lines[0] !== undefined && (FIELD.test(lines[0]) || (fields.length && !lines[0].trim()))) {
    if (lines[0].trim()) fields.push(lines[0]);
    lines.shift();
  }
  if (lines[0]?.trim() === "---") lines.shift();
  const plain = (text: string): string =>
    text
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^\s*[-*_]{3,}\s*$/gm, "")
      .replace(/\*\*|__|`/g, "")
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  const body = plain(lines.join("\n"));
  const missing = terms.filter((term) => matches(body, [term]).length === 0);
  const telling = fields.map(plain).filter((field) => matches(field, missing).length > 0);
  return [...telling, body].filter(Boolean).join(" · ") || fields.map(plain).join(" · ");
}

/** A short part of `text` around its first match, cut between words. */
export function excerpt(text: string, terms: readonly string[]): string {
  if (text.length <= EXCERPT_CHARS) return text;
  const first = matches(text, terms)[0]?.[0] ?? 0;
  let start = first > LATE_MATCH ? first - LEAD_CHARS : 0;
  if (start > 0) {
    // Text without spaces between its words is cut where it is.
    const space = text.indexOf(" ", start);
    if (space >= 0 && space < first) start = space + 1;
  }
  let end = Math.min(text.length, start + EXCERPT_CHARS);
  if (end < text.length) {
    const space = text.lastIndexOf(" ", end);
    if (space > start + LEAD_CHARS) end = space;
  }
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export const snippetSpans = (chunk: string, query: string): Span[] => {
  const terms = searchTerms(query);
  return highlighted(excerpt(passage(chunk, terms), terms), terms);
};

const squeezed = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[#\s]+/g, " ")
    .trim();

/**
 * Whether a result's text says nothing its title does not: an item with no text of its own is kept
 * as its title, after the name of its type.
 */
export function repeatsTitle(result: {
  title?: string | null;
  documentType?: string | null;
  chunkText?: string | null;
}): boolean {
  if (!result.title) return false;
  const rest = squeezed(squeezed(result.chunkText ?? "").replace(squeezed(result.title), ""));
  return rest === "" || rest === result.documentType?.toLowerCase();
}
