// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** About two lines of a list in a window of the usual width. */
const LONGEST = 160;

/**
 * An item's title in a list. A subject can run to pages, and one such item
 * would push all others out of sight; the item's own page shows it whole.
 */
export function itemTitle(title: string | null | undefined, missing = "Untitled"): string {
  const text = title?.trim() || missing;
  if (text.length <= LONGEST) return text;
  const start = [...text.slice(0, 2 * LONGEST)].slice(0, LONGEST).join("");
  const word = start.search(/\s+\S*$/u);
  return `${start.slice(0, word > LONGEST / 2 ? word : undefined)}…`;
}
