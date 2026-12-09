// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

import type { SourceIcon } from "@omnesis/source-sdk";

/**
 * A generic glyph drawn for Omnesis (three stacked speech bubbles, for several
 * networks in one inbox) rather than Beeper's mark or any bridged network's,
 * so no brand asset is bundled or hot-linked. See `TRADEMARKS.md`.
 */
export const beeperIcon: SourceIcon = {
  sfSymbol: "bubble.left.and.text.bubble.right.fill",
  color: "#4A3FD6",
  bgColor: "#ECEBFC",
  imageDataUri:
    "data:image/svg+xml;base64," +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4A3FD6"/><path fill="#A9A3F0" d="M30 10h18a6 6 0 0 1 6 6v9a6 6 0 0 1-6 6h-1v5l-6-5H30a6 6 0 0 1-6-6v-9a6 6 0 0 1 6-6z"/><path fill="#FFFFFF" d="M14 24h24a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H26l-8 7v-7h-4a6 6 0 0 1-6-6V30a6 6 0 0 1 6-6z"/><path fill="#4A3FD6" d="M16 32h20v3H16zm0 6h13v3H16z"/></svg>',
    ).toString("base64"),
};
