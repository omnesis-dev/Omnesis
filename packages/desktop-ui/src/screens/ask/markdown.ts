// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Block, Span } from "../../protocol/shapes.js";

/** One block before its text is formatted, so an unchanged one is recognised cheaply. */
interface RawBlock {
  readonly kind: Block["kind"];
  readonly text?: string;
  readonly level?: number;
  readonly number?: number;
  readonly checked?: boolean;
  readonly language?: string;
  readonly rows?: readonly (readonly string[])[];
}

const MAX_DEPTH = 5;
const LISTS = new Set<Block["kind"]>(["bullet", "numbered", "task"]);

const cells = (row: string): string[] =>
  row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** The width of a `| --- | :---: |` line, or undefined when the line is not one. */
function separatorWidth(line: string | undefined): number | undefined {
  if (!line || !/^\s*[|:-]/.test(line)) return undefined;
  const columns = cells(line);
  return columns.every((cell) => /^[-: ]*-[-: ]*$/.test(cell)) ? columns.length : undefined;
}

const fit = (row: readonly string[], width: number): string[] =>
  Array.from({ length: width }, (_, index) => row[index] ?? "");

/** Two spaces, or a tab, for each level. */
function depth(line: string): number {
  const indent = /^[ \t]*/.exec(line)![0];
  const width = [...indent].reduce((sum, character) => sum + (character === "\t" ? 2 : 1), 0);
  return Math.min(Math.floor(width / 2) + 1, MAX_DEPTH);
}

function rawBlocks(source: string, growing: boolean): RawBlock[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: RawBlock[] = [];
  let paragraph: string[] = [];
  let quote: string[] = [];
  const flush = (): void => {
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    if (quote.length > 0) blocks.push({ kind: "quote", text: quote.join("\n") });
    paragraph = [];
    quote = [];
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const trimmed = line.trim();
    const fence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const body: string[] = [];
      // Only a bare run at least as long ends the block; anything else inside it is code.
      const ends = (text: string): boolean =>
        text.length >= marker.length && [...text].every((character) => character === marker[0]);
      while (++index < lines.length && !ends(lines[index]!.trim())) body.push(lines[index]!);
      const language = fence[2]!.trim();
      blocks.push({ kind: "code", text: body.join("\n"), ...(language ? { language } : {}) });
      continue;
    }
    if (trimmed === "") {
      flush();
      continue;
    }
    if (trimmed.startsWith(">")) {
      if (paragraph.length > 0) flush();
      quote.push(trimmed.slice(1).trimStart());
      continue;
    }
    if (quote.length > 0) flush();
    if (/^([-*_])( *\1){2,}$/.test(trimmed)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    const heading = /^(#{1,6}) +(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: heading[1]!.length, text: heading[2]! });
      continue;
    }
    // While an answer grows, a line of cells is a table whose second line has not arrived.
    const columns =
      separatorWidth(lines[index + 1]) ??
      (growing && paragraph.length === 0 && index >= lines.length - 2 ? 1 : undefined);
    if (trimmed.startsWith("|") && columns !== undefined) {
      flush();
      const header = cells(trimmed);
      const width = Math.max(columns, header.length);
      const rows = [fit(header, width)];
      index++;
      while (lines[index + 1]?.trim().startsWith("|"))
        rows.push(fit(cells(lines[++index]!), width));
      blocks.push({ kind: "table", rows });
      continue;
    }
    const bullet = /^[-*+] +(?:\[([ xX])\] +)?(.*)$/.exec(trimmed);
    if (bullet) {
      flush();
      blocks.push({
        kind: bullet[1] === undefined ? "bullet" : "task",
        level: depth(line),
        ...(bullet[1] === undefined ? {} : { checked: bullet[1] !== " " }),
        text: bullet[2]!,
      });
      continue;
    }
    const numbered = /^(\d{1,9})\. +(.*)$/.exec(trimmed);
    if (numbered) {
      flush();
      blocks.push({
        kind: "numbered",
        level: depth(line),
        number: Number(numbered[1]),
        text: numbered[2]!,
      });
      continue;
    }
    const item = blocks.at(-1);
    if (item && LISTS.has(item.kind) && /^\s{2,}/.test(line) && lines[index - 1]?.trim()) {
      blocks[blocks.length - 1] = { ...item, text: `${item.text} ${trimmed}` };
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  return blocks;
}

type Style = Omit<Span, "text">;

/** Only encrypted web addresses without a user name are made into links. */
function safeLink(address: string): string | undefined {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && url.host && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

const WORD = /[\p{L}\p{N}]/u;
const MARKS: readonly (readonly [string, Style])[] = [
  ["***", { bold: true, italic: true }],
  ["**", { bold: true }],
  ["__", { bold: true }],
  ["~~", { strike: true }],
  ["*", { italic: true }],
  ["_", { italic: true }],
];

function closing(text: string, mark: string, from: number): number {
  for (let at = text.indexOf(mark, from); at >= 0; at = text.indexOf(mark, at + 1)) {
    const inWord = mark.startsWith("_") && WORD.test(text[at + mark.length] ?? "");
    // The end of a longer run belongs to the mark that opened it.
    const inRun = mark.length === 1 && (text[at + 1] === mark || text[at - 1] === mark);
    if (at > from && !/\s/.test(text[at - 1]!) && !inWord && !inRun) return at;
  }
  return -1;
}

/** Bold, italic, struck, code and links. An open mark at the end of growing text already counts. */
export function spans(text: string, growing = false, style: Style = {}): Span[] {
  const result: Span[] = [];
  let plain = "";
  const flush = (): void => {
    if (plain) result.push({ ...style, text: plain });
    plain = "";
  };
  let index = 0;
  scan: while (index < text.length) {
    const character = text[index]!;
    if (character === "\\" && /[!-/:-@[-`{-~]/.test(text[index + 1] ?? "")) {
      plain += text[index + 1];
      index += 2;
      continue;
    }
    if (character === "`") {
      const mark = /^`+/.exec(text.slice(index))![0];
      const start = index + mark.length;
      let end = text.indexOf(mark, start);
      if (end < 0 && growing) end = text.length;
      if (end >= 0) {
        flush();
        const code = text.slice(start, end).replace(/^ (.+) $/s, "$1");
        if (code) result.push({ ...style, text: code, code: true });
        index = end + mark.length;
        continue;
      }
      plain += mark;
      index = start;
      continue;
    }
    if (character === "[") {
      const link = /^\[((?:\\.|[^\]\\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/s.exec(
        text.slice(index),
      );
      const open = growing ? /^\[([^\]]+)\]\([^)]*$/s.exec(text.slice(index)) : null;
      if (link || open) {
        flush();
        const address = link && safeLink(link[2]!);
        result.push(
          ...spans((link ?? open)![1]!, false, { ...style, ...(address ? { link: address } : {}) }),
        );
        index += (link ?? open)![0].length;
        continue;
      }
    }
    if (character === "h" && !style.link && !WORD.test(text[index - 1] ?? "")) {
      const found = /^https:\/\/[^\s<>"'`*]+/
        .exec(text.slice(index))?.[0]
        .replace(/[.,;:!?)\]]+$/, "");
      const address = found && safeLink(found);
      if (address) {
        flush();
        result.push({ ...style, text: found, link: address });
        index += found.length;
        continue;
      }
    }
    for (const [mark, added] of MARKS) {
      if (!text.startsWith(mark, index)) continue;
      const start = index + mark.length;
      const opens =
        start < text.length &&
        !/\s/.test(text[start]!) &&
        !(mark.startsWith("_") && WORD.test(text[index - 1] ?? ""));
      const end = opens ? closing(text, mark, start) : -1;
      if (end >= 0 || (opens && growing)) {
        flush();
        const inner = text.slice(start, end < 0 ? undefined : end);
        result.push(...spans(inner, end < 0, { ...style, ...added }));
        index = end < 0 ? text.length : end + mark.length;
        continue scan;
      }
      if (growing && start >= text.length) {
        index = start;
        continue scan;
      }
      plain += mark;
      index = start;
      continue scan;
    }
    plain += character;
    index++;
  }
  flush();
  return result;
}

function format(raw: RawBlock, growing: boolean): Block {
  const { text, rows, ...rest } = raw;
  if (raw.kind === "code") return { ...rest, spans: [{ text: text ?? "" }] };
  if (rows) {
    return {
      ...rest,
      rows: rows.map((row, index) => ({
        cells: row.map((cell) => spans(cell, growing && index === rows.length - 1)),
      })),
    };
  }
  return text === undefined ? rest : { ...rest, spans: spans(text, growing) };
}

/**
 * The formatted pieces of an answer: one block each, or one whole list. While the answer grows,
 * every piece but the last keeps its identity, so only the last one has to be drawn again.
 */
export class AnswerText {
  #pieces: { readonly source: string; readonly blocks: readonly Block[] }[] = [];
  #text: string | undefined;
  #growing = false;

  update(text: string, growing: boolean): readonly (readonly Block[])[] {
    if (text !== this.#text || growing !== this.#growing) {
      this.#text = text;
      this.#growing = growing;
      const groups: RawBlock[][] = [];
      for (const block of rawBlocks(text, growing)) {
        const last = groups.at(-1);
        if (last && LISTS.has(block.kind) && LISTS.has(last[0]!.kind)) last.push(block);
        else groups.push([block]);
      }
      this.#pieces = groups.map((group, index) => {
        const open = growing && index === groups.length - 1;
        const source = JSON.stringify([group, open]);
        const known = this.#pieces[index];
        if (known?.source === source) return known;
        const blocks = group.map((block, at) => format(block, open && at === group.length - 1));
        return { source, blocks };
      });
    }
    return this.#pieces.map((piece) => piece.blocks);
  }
}

export const answerBlocks = (text: string): readonly Block[] =>
  new AnswerText().update(text, false).flat();
