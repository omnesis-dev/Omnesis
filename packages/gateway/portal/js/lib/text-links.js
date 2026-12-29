// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const WEB_ADDRESS = /\b(?:https?:\/\/|www\.(?=[\p{L}\p{N}]))[^\s<>"“”]+/giu;

/** A sentence's own punctuation is not part of the address it ends with. */
function withoutTrailingPunctuation(address) {
  let link = address.replace(/[.,;:!?'"*_~]+$/, "");
  while (link.endsWith(")") && link.split(")").length > link.split("(").length) {
    link = link.slice(0, -1).replace(/[.,;:!?'"*_~]+$/, "");
  }
  return link;
}

/** The address to open, or null for one that is malformed or carries a user name. */
function webAddress(shown) {
  try {
    const url = new URL(/^www\./i.test(shown) ? `https://${shown}` : shown);
    return url.host && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Splits plain text around the web addresses written in it: `{ text }` for
 * prose, `{ text, href }` for an address. The texts joined are the input.
 */
export function splitTextLinks(text) {
  const segments = [];
  let end = 0;
  for (const match of text.matchAll(WEB_ADDRESS)) {
    const shown = withoutTrailingPunctuation(match[0]);
    const href = webAddress(shown);
    if (!href) continue;
    if (match.index > end) segments.push({ text: text.slice(end, match.index) });
    segments.push({ text: shown, href });
    end = match.index + shown.length;
  }
  if (end < text.length) segments.push({ text: text.slice(end) });
  return segments;
}
