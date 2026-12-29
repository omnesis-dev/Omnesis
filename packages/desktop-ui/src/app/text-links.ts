// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { withoutTrailingPunctuation } from "./markdown.js";
import { canFollow } from "./web-links.js";
import type { Span } from "../protocol/shapes.js";

const WEB_ADDRESS = /\b(?:https?:\/\/|www\.(?=[\p{L}\p{N}]))[^\s<>"“”]+/giu;

/** Plain text with its web addresses as links. Nothing else in it is read as formatting. */
export function linkedSpans(text: string): Span[] {
  const spans: Span[] = [];
  let end = 0;
  for (const match of text.matchAll(WEB_ADDRESS)) {
    const shown = withoutTrailingPunctuation(match[0]);
    const link = /^www\./i.test(shown) ? `https://${shown}` : shown;
    if (!canFollow(link)) continue;
    if (match.index > end) spans.push({ text: text.slice(end, match.index) });
    spans.push({ text: shown, link });
    end = match.index + shown.length;
  }
  if (end < text.length || spans.length === 0) spans.push({ text: text.slice(end) });
  return spans;
}
