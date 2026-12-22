// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { markdownBlocks } from "../../app/markdown.js";
import type { Block, Span } from "../../protocol/shapes.js";

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ITEM = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]/;

/** Cuts an answer at the blank lines between its paragraphs, keeping code and lists whole. */
function pieces(text: string): string[] {
  const result: string[] = [];
  let piece: string[] = [];
  let blanks: string[] = [];
  let fence: string | undefined;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence === undefined && line.trim() === "") {
      if (piece.length > 0) blanks.push(line);
      continue;
    }
    if (blanks.length > 0) {
      const goesOn = ITEM.test(piece[0]!) && (ITEM.test(line) || /^[ \t]/.test(line));
      if (goesOn) piece.push(...blanks);
      else {
        result.push(piece.join("\n"));
        piece = [];
      }
      blanks = [];
    }
    piece.push(line);
    const mark = FENCE.exec(line)?.[1];
    if (fence === undefined) fence = mark;
    else if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
  }
  if (piece.length > 0) result.push(piece.join("\n"));
  return result;
}

const occurrences = (text: string, mark: string): number => text.split(mark).length - 1;

/** Text cut off in the middle as it will most likely read, so marks do not come and go. */
function completed(text: string): string {
  if (FENCE.test(text)) return text;
  const lines = text.split("\n");
  if (/^\s*\|/.test(lines[0]!) && lines.slice(1).every((line) => /^[-:| \t]*$/.test(line))) {
    if (lines.length > 2) return text;
    const columns = lines[0]!
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|").length;
    return `${lines[0]}\n|${"---|".repeat(columns)}`;
  }
  let result = text.replace(/!?\[([^\]\n]*)(?:\](?:\([^)\n]*)?)?$/, "$1");
  if (occurrences(result, "`") % 2 === 1) {
    return result.endsWith("`") ? result.slice(0, -1) : `${result}\``;
  }
  const prose = (): string => result.replace(/`[^`]*`/g, "");
  for (const mark of ["**", "~~"]) {
    if (occurrences(prose(), mark) % 2 === 0) continue;
    // The first half of the closing mark may already be there.
    const open = result.replace(new RegExp(`\\s*\\${mark[0]!}+$`), "");
    const stillOpen = occurrences(open.replace(/`[^`]*`/g, ""), mark) % 2 === 1;
    result = stillOpen ? `${open.trimEnd()}${mark}` : open;
  }
  return result.replace(/(^|\s)[*_~]+$/, "$1");
}

/** Only encrypted web addresses without a user name are links; anything else stays text. */
function safe(span: Span): Span {
  if (span.link === undefined) return span;
  const { link, ...text } = span;
  try {
    const url = new URL(link);
    if (url.protocol === "https:" && url.host && !url.username && !url.password) return span;
  } catch {
    // Not an address.
  }
  return text;
}

const safeBlock = (block: Block): Block => ({
  ...block,
  ...(block.spans ? { spans: block.spans.map(safe) } : {}),
  ...(block.rows
    ? { rows: block.rows.map((row) => ({ cells: row.cells.map((cell) => cell.map(safe)) })) }
    : {}),
});

const format = (text: string): Block[] => markdownBlocks(text).map(safeBlock);

interface Piece {
  readonly source: string;
  readonly blocks: readonly Block[];
}

/**
 * An answer as pieces that each hold a paragraph, a list, a table or a stretch of code. While it
 * grows every piece but the last stays the same object, so only the last one is drawn again.
 */
export class AnswerText {
  #pieces: readonly Piece[] = [];
  #text = "";
  #growing = false;

  update(text: string, growing: boolean): readonly Piece[] {
    if (text === this.#text && growing === this.#growing) return this.#pieces;
    this.#text = text;
    this.#growing = growing;
    const sources = pieces(text);
    this.#pieces = sources.map((piece, index) => {
      const source = growing && index === sources.length - 1 ? completed(piece) : piece;
      const known = this.#pieces[index];
      return known?.source === source ? known : { source, blocks: format(source) };
    });
    return this.#pieces;
  }
}
