// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What an Answer turn is doing, as the asking client may be told while it
 * waits. It is reported before the privacy review has released anything, so a
 * stage is one of these names and never carries what was searched, read or
 * written.
 */
export type AnswerStage = "searching" | "reading" | "writing" | "reviewing" | "awaiting_approval";

/** Agent tools that open documents; every other research tool counts as searching. */
const READING_TOOLS: ReadonlySet<string> = new Set(["fetch_many", "lookup_document_by_url"]);

/**
 * How much text the agent writes before it counts as the answer. A shorter
 * run of text is usually a line of narration ahead of its next tool call.
 */
const WRITING_MIN_CHARS = 200;

export function researchStage(tool: string): AnswerStage {
  return READING_TOOLS.has(tool) ? "reading" : "searching";
}

export function isWritingAnswer(text: string): boolean {
  return text.length >= WRITING_MIN_CHARS;
}
