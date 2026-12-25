// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { SourceIcon } from "@omnesis/source-sdk";

/**
 * The generic Lucide `history` glyph (ISC-licensed, see `TRADEMARKS.md`), not
 * a Google mark. Tinted a neutral blue; bg is a dimmed wash of the same hue
 * for dark-mode surfaces. The SF Symbol is iOS's instant-render fallback.
 */
const HISTORY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#3B82F6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/></svg>`;

export const googleActivityIcon: SourceIcon = {
  sfSymbol: "clock.arrow.circlepath",
  color: "#3B82F6",
  bgColor: "#10203A",
  imageDataUri: `data:image/svg+xml;base64,${Buffer.from(HISTORY_SVG).toString("base64")}`,
};
