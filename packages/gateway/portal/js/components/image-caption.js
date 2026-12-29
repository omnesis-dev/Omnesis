// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The description a model wrote of a document's picture. It is never part of
// the document's own text: it has its own heading and says who wrote it.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** `compact` is the form under a citation, where the row already has a title. */
export function ImageCaption({ caption, compact = false }) {
  if (typeof caption?.text !== "string" || !caption.text.trim()) return null;
  const heading = t("content.caption.title");
  return html`<section class=${`image-caption${compact ? " image-caption--compact" : ""}`} aria-label=${heading}>
    ${compact ? html`<strong class="image-caption-title">${heading}</strong>` : html`<h2 class="image-caption-title">${heading}</h2>`}
    <p class="image-caption-text">${caption.text}</p>
    <p class="image-caption-by">${t("content.caption.byAi", { model: caption.model })}</p>
  </section>`;
}
