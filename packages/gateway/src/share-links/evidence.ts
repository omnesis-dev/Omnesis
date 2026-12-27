// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Titles and summaries recur in Open Graph, JSON-LD and the visible DOM.
 * Preserve short repeated values and the ordering of the actual body. */
export function evidenceText(text: string, title?: string): string {
  const key = (s: string) => s.replace(/\s+/gu, " ").trim().toLowerCase();
  const heading = key(title ?? "");
  const seen = new Set<string>();
  return text
    .split("\n")
    .filter((line) => {
      const normalized = key(line);
      if (!normalized) return true;
      const value = normalized.replace(
        /^(?:headline|name|description|articlebody|abstract|text): /,
        "",
      );
      if (value === heading || seen.has(value)) return false;
      if (value.length >= 20) seen.add(value);
      return true;
    })
    .join("\n")
    .trim();
}
