// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Normalize document whitespace without rescanning long space runs for a newline. */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, (space: string, offset: number, input: string) =>
      input[offset + space.length] === "\n" ? "" : space,
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
