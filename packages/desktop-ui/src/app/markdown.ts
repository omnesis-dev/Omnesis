// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Block, Span } from "../protocol/shapes.js";

type Style = Omit<Span, "text">;

/** Longer runs of markup than this are read as plain text, so no text takes long to read. */
const MAX_INLINE = 20_000;

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const ITEM = /^([ \t]*)(?:([-+*])|(\d{1,9})[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\][ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const width = (indent: string): number => indent.replace(/\t/g, "    ").length;

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** Markdown as the blocks a `richText` or an `answer` draws. Raw HTML stays the text it is. */
export function markdownBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  /** The indentation of each open list, the innermost last. */
  let lists: number[] = [];
  const endParagraph = (): void => {
    const text = paragraph.join("\n").trim();
    paragraph = [];
    if (text) blocks.push({ kind: "paragraph", spans: inlineSpans(text) });
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = FENCE.exec(line);
    if (fence) {
      endParagraph();
      const mark = fence[1]!;
      const closing = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}[ \\t]*$`);
      const body: string[] = [];
      while (++index < lines.length && !closing.test(lines[index]!)) body.push(lines[index]!);
      blocks.push({
        kind: "code",
        spans: [{ text: body.join("\n") }],
        ...(fence[2] ? { language: fence[2] } : {}),
      });
      continue;
    }
    if (line.trim() === "") {
      endParagraph();
      if (!ITEM.test(lines[index + 1] ?? "")) lists = [];
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      lists = [];
      blocks.push({
        kind: "heading",
        level: heading[1]!.length,
        spans: inlineSpans(heading[2] ?? ""),
      });
      continue;
    }
    if (RULE.test(line)) {
      endParagraph();
      lists = [];
      blocks.push({ kind: "rule" });
      continue;
    }
    const item = ITEM.exec(line);
    if (item && !(paragraph.length > 0 && item[3] !== undefined && item[3] !== "1")) {
      endParagraph();
      const indent = width(item[1]!);
      while (lists.length > 0 && indent < lists.at(-1)!) lists.pop();
      if (lists.length === 0 || indent > lists.at(-1)! + 1) lists.push(indent);
      const level = lists.length;
      const text = [item[4]!];
      // Lines that continue the item are indented past its marker, or simply follow it.
      while (continues(lines[index + 1])) text.push(lines[++index]!.trim());
      const task = item[2] === undefined ? null : TASK.exec(text[0]!);
      if (task) {
        text[0] = task[2]!;
        const checked = task[1] !== " ";
        blocks.push({ kind: "task", level, checked, spans: inlineSpans(text.join("\n")) });
      } else if (item[3] !== undefined) {
        const number = Number(item[3]);
        blocks.push({ kind: "numbered", level, number, spans: inlineSpans(text.join("\n")) });
      } else {
        blocks.push({ kind: "bullet", level, spans: inlineSpans(text.join("\n")) });
      }
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      endParagraph();
      const text = [quote[1]!];
      let next: RegExpExecArray | null;
      while ((next = QUOTE.exec(lines[index + 1] ?? ""))) {
        text.push(next[1]!);
        index++;
      }
      const depth = (value: string): string => value.replace(/^(?:[ \t]*>[ \t]?)+/, "");
      for (const part of text
        .map(depth)
        .join("\n")
        .split(/\n[ \t]*\n/)) {
        if (part.trim()) blocks.push({ kind: "quote", spans: inlineSpans(part.trim()) });
      }
      continue;
    }
    if (line.includes("|") && TABLE_RULE.test(lines[index + 1] ?? "") && paragraph.length === 0) {
      const header = cells(line);
      if (header.length === cells(lines[index + 1]!).length) {
        index++;
        const rows = [header];
        while ((lines[index + 1] ?? "").includes("|")) {
          const row = cells(lines[++index]!);
          rows.push(header.map((_, column) => row[column] ?? ""));
        }
        blocks.push({
          kind: "table",
          rows: rows.map((row) => ({ cells: row.map((cell) => inlineSpans(cell)) })),
        });
        continue;
      }
    }
    lists = [];
    paragraph.push(line);
  }
  endParagraph();
  return blocks;
}

/** True when a line can only go on with the paragraph before it. */
const continues = (line: string | undefined): boolean =>
  line !== undefined &&
  line.trim() !== "" &&
  ![FENCE, HEADING, RULE, ITEM, QUOTE].some((start) => start.test(line));

const INLINE =
  /\\([!-/:-@[-`{-~])|(`+)([^`]|[^`][\s\S]*?[^`])\2(?!`)|!\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"\n]*")?\)|\[((?:\\.|[^\]\\\n])+)\]\(\s*<?([^()\s<>]*(?:\([^()\s]*\)[^()\s<>]*)*)>?(?:\s+"[^"\n]*")?\s*\)|<((?:https?:\/\/|mailto:)[^\s<>]+)>|\b(https?:\/\/[^\s<>"“”]+)|(\*\*|__)(?=\S)([\s\S]*?\S)\10|(~~)(?=\S)([\s\S]*?\S)~~|\*(?=[^\s*])([^*]*[^\s*])\*(?!\*)|(?<![\p{L}\p{N}_])_(?=[^\s_])([^_]*[^\s_])_(?![\p{L}\p{N}_])/gu;

/** Bold, italic, struck out, code and links inside one block of text. */
export function inlineSpans(text: string, style: Style = {}): Span[] {
  const spans: Span[] = [];
  const add = (value: string, extra: Style = {}): void => {
    if (value === "") return;
    const span: Span = { ...style, ...extra, text: value };
    const last = spans.at(-1);
    if (last && sameStyle(last, span))
      spans[spans.length - 1] = { ...last, text: last.text + value };
    else spans.push(span);
  };
  if (text.length > MAX_INLINE) {
    add(text);
    return spans;
  }
  let end = 0;
  for (const match of text.matchAll(INLINE)) {
    add(text.slice(end, match.index));
    end = match.index + match[0].length;
    const [, escaped, , code, alt, image, label, target, address, bare] = match;
    const strong = match[11];
    const struck = match[13];
    const emphasis = match[14] ?? match[15];
    if (escaped !== undefined) add(escaped);
    else if (code !== undefined) add(code.replace(/\n/g, " "), { code: true });
    else if (image !== undefined) add(alt || image, image ? { link: image } : {});
    else if (label !== undefined) {
      spans.push(...inlineSpans(label, { ...style, ...(target ? { link: target } : {}) }));
    } else if (address !== undefined) add(address.replace(/^mailto:/, ""), { link: address });
    else if (bare !== undefined) {
      const link = withoutTrailingPunctuation(bare);
      add(link, { link });
      add(bare.slice(link.length));
    } else if (strong !== undefined) spans.push(...inlineSpans(strong, { ...style, bold: true }));
    else if (struck !== undefined) spans.push(...inlineSpans(struck, { ...style, strike: true }));
    else if (emphasis !== undefined) {
      spans.push(...inlineSpans(emphasis, { ...style, italic: true }));
    }
  }
  add(text.slice(end));
  return spans;
}

/** A sentence's own punctuation is not part of the address it ends with. */
export function withoutTrailingPunctuation(address: string): string {
  let link = address.replace(/[.,;:!?'"*_~]+$/, "");
  while (link.endsWith(")") && link.split(")").length > link.split("(").length) {
    link = link.slice(0, -1).replace(/[.,;:!?'"*_~]+$/, "");
  }
  return link;
}

const sameStyle = ({ text: _a, ...left }: Span, { text: _b, ...right }: Span): boolean =>
  JSON.stringify(left) === JSON.stringify(right);
