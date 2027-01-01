// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { gunzipSync } from "node:zlib";
import { createLogger, toErrorMessage } from "@omnesis/core";
import {
  getAllLengthFields,
  getNestedMessage,
  getStringField,
  getVarintField,
} from "./protobuf.js";

const log = createLogger("apple-notes:parser");

/**
 * Paragraph style constants from the Apple Notes protobuf
 */
const PARAGRAPH_STYLES: Record<number, string> = {
  0: "title",
  1: "heading",
  2: "subheading",
  4: "monospaced",
  100: "dotted-list",
  101: "dashed-list",
  102: "numbered-list",
  103: "todo",
};

interface AttributeRun {
  length: number;
  style?: string;
  isTodo?: boolean;
  todoDone?: boolean;
  link?: string;
  attachmentId?: string;
  indent?: number;
}

/**
 * Parse an attribute run from its protobuf buffer.
 */
function parseAttributeRun(buf: Buffer): AttributeRun {
  const length = getVarintField(buf, 1) ?? 0;
  const run: AttributeRun = { length };

  // Field 2: paragraph_style
  const paragraphStyleBuf = getNestedMessage(buf, [2]);
  if (paragraphStyleBuf) {
    const styleNum = getVarintField(paragraphStyleBuf, 1);
    if (styleNum !== null && PARAGRAPH_STYLES[styleNum]) {
      run.style = PARAGRAPH_STYLES[styleNum];
    }
    const indent = getVarintField(paragraphStyleBuf, 4);
    if (indent !== null) {
      run.indent = indent;
    }
    // Field 5: todo
    const todoBuf = getNestedMessage(paragraphStyleBuf, [5]);
    if (todoBuf) {
      run.isTodo = true;
      run.todoDone = getVarintField(todoBuf, 2) === 1;
    }
  }

  // Field 9: link URL
  const link = getStringField(buf, 9);
  if (link) run.link = link;

  // Field 12: attachment info
  const attachBuf = getNestedMessage(buf, [12]);
  if (attachBuf) {
    run.attachmentId = getStringField(attachBuf, 1) ?? undefined;
  }

  return run;
}

/**
 * Parse the gzipped protobuf note body into markdown text.
 *
 * The protobuf structure is:
 *   NoteStoreProto (field 2) -> Document (field 3) -> Note
 *   Note.note_text (field 2) = plain text
 *   Note.attribute_run (field 5, repeated) = formatting runs
 */
export function parseNoteBody(gzippedData: Buffer): string {
  try {
    const decompressed = gunzipSync(gzippedData);
    return parseNoteProtobuf(decompressed);
  } catch (err) {
    log.debug("Failed to parse note body", {
      error: toErrorMessage(err),
    });
    return "";
  }
}

/**
 * Parse the decompressed protobuf into markdown.
 * Exported for testing.
 */
export function parseNoteProtobuf(buf: Buffer): string {
  // Path: field 2 (Document) -> field 3 (Note)
  const noteBuf = getNestedMessage(buf, [2, 3]);
  if (!noteBuf) return "";

  // Field 2: plain text
  const noteText = getStringField(noteBuf, 2);
  if (!noteText) return "";

  // Field 5: attribute runs (repeated)
  const runBufs = getAllLengthFields(noteBuf, 5);
  if (runBufs.length === 0) {
    // No attribute runs — strip the title and return plain text
    return stripTitle(noteText);
  }

  const runs = runBufs.map(parseAttributeRun);

  // Apply attribute runs to the text to produce markdown
  return applyAttributeRuns(noteText, runs);
}

/**
 * Strip the first line (title) from the note text.
 */
function stripTitle(text: string): string {
  const idx = text.indexOf("\n");
  if (idx === -1) return "";
  const body = text.slice(idx + 1);
  // Remove leading blank lines
  return body.replace(/^\n+/, "").trim();
}

/**
 * Apply attribute runs to the note text to produce markdown.
 *
 * In Apple Notes protobuf, each attribute run covers N characters and
 * specifies paragraph-level formatting (heading, list, todo) that applies
 * to lines whose trailing newline falls within that run.
 */
function applyAttributeRuns(text: string, runs: AttributeRun[]): string {
  // First, build a per-character map of which run each character belongs to
  const charRuns: AttributeRun[] = [];
  for (const run of runs) {
    for (let i = 0; i < run.length; i++) {
      charRuns.push(run);
    }
  }

  // Split text into lines and find the run that owns each line's newline
  const lines: string[] = [];
  let lineStart = 0;

  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      const lineText = text.slice(lineStart, i);
      // The run owning the newline character determines the line's formatting
      const lineRun = charRuns[i] ?? runs[runs.length - 1];
      lines.push(formatLine(lineText, lineRun));
      lineStart = i + 1;
    }
  }

  // Handle any trailing text without a final newline
  if (lineStart < text.length) {
    const lineText = text.slice(lineStart);
    const lineRun = charRuns[lineStart] ?? runs[runs.length - 1];
    lines.push(formatLine(lineText, lineRun));
  }

  // Apply inline formatting (links, attachments) — rebuild lines
  // by re-scanning runs for inline-only attributes
  const formattedLines = applyInlineFormatting(text, runs, lines);

  // Remove the title line (first line) — Apple Notes always puts title first
  if (formattedLines.length > 0) {
    formattedLines.shift();
    while (formattedLines.length > 0 && formattedLines[0].trim() === "") {
      formattedLines.shift();
    }
  }

  return formattedLines.join("\n").trim();
}

/**
 * Apply inline formatting (links, attachments) to already-formatted lines.
 */
function applyInlineFormatting(text: string, runs: AttributeRun[], lines: string[]): string[] {
  // Check if any runs have inline formatting
  const hasInline = runs.some((r) => r.link || r.attachmentId);
  if (!hasInline) return lines;

  // Rebuild from scratch with inline formatting
  const result: string[] = [];
  let charIndex = 0;
  let currentLine = "";
  let currentLineRun: AttributeRun = runs[0];

  for (const run of runs) {
    const runText = text.slice(charIndex, charIndex + run.length);
    charIndex += run.length;

    const parts = runText.split("\n");

    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        // Emit line with its paragraph formatting
        result.push(formatLine(currentLine, currentLineRun));
        currentLine = "";
        currentLineRun = run;
      }

      const part = parts[i];
      if (run.link && part.length > 0) {
        currentLine += `[${part}](${run.link})`;
      } else if (run.attachmentId && part.length > 0) {
        currentLine += `[attachment: ${run.attachmentId}]`;
      } else {
        currentLine += part;
      }

      // The run whose text includes the newline owns the line format
      if (i < parts.length - 1) {
        currentLineRun = run;
      }
    }
  }

  if (currentLine.length > 0) {
    result.push(formatLine(currentLine, currentLineRun));
  }

  return result.map(mergeAdjacentLinks);
}

/**
 * Collapse consecutive markdown links that share the same target into one.
 *
 * Apple Notes stores a hyperlink as an attributed-string annotation that
 * spans a character range, but the *runs* inside that range can be split
 * arbitrarily (kerning, font shaping, …) — so a URL like
 * "http://anthropic.com" arrives as e.g. `[http](url)[://](url)[anth](url)…`.
 * The renderer emits one markdown link per run, polluting the body. This
 * post-pass walks the line and merges any `[a](url)[b](url)` pair sharing
 * the same target into `[ab](url)`, iterating until stable so chains of
 * any length collapse. When the resulting anchor text equals the URL we
 * also drop the markdown wrapping — a plain `http://anthropic.com` is what
 * the user typed, and the URL extractor still finds it.
 */
function mergeAdjacentLinks(line: string): string {
  let prev: string;
  let curr = line;
  do {
    prev = curr;
    curr = curr.replace(/\[([^\]]*)\]\(([^)]+)\)\[([^\]]*)\]\(\2\)/g, "[$1$3]($2)");
  } while (curr !== prev);
  // Auto-link collapse: [http://x](http://x) → http://x
  return curr.replace(/\[((?:https?|mailto):[^\]]+)\]\(\1\)/g, "$1");
}

/**
 * Format a line based on its paragraph style.
 */
function formatLine(text: string, run: AttributeRun): string {
  if (text.trim() === "") return "";

  const indent = run.indent ? "  ".repeat(run.indent) : "";

  // Todo check — can come from style=103 or from the todo submessage
  if (run.isTodo || run.style === "todo") {
    return `${indent}- [${run.todoDone ? "x" : " "}] ${text}`;
  }

  switch (run.style) {
    case "title":
      return `# ${text}`;
    case "heading":
      return `## ${text}`;
    case "subheading":
      return `### ${text}`;
    case "monospaced":
      return `${indent}\`${text}\``;
    case "dotted-list":
    case "dashed-list":
      return `${indent}- ${text}`;
    case "numbered-list":
      return `${indent}1. ${text}`;
    default:
      return `${indent}${text}`;
  }
}

// Core Data timestamp helpers were lifted into `./epoch.ts` (alongside the
// iMessage seconds-vs-nanoseconds heuristic) so the Apple/Core Data epoch
// offset is defined exactly once. Re-exported here for callers that import
// them from this module.
export { coreDataToDate, coreDataToISO, isoToCoreData } from "./epoch.js";
