// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { splitTextLinks } from "../lib/text-links.js";

/** Plain text whose web addresses open in a new tab. */
export function LinkedText({ text }) {
  return splitTextLinks(String(text ?? "")).map(({ text: words, href }) =>
    href
      ? html`<a href=${href} target="_blank" rel="noopener noreferrer">${words}</a>`
      : words,
  );
}
