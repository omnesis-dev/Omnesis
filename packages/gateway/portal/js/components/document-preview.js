// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A document's preview image — any source may give a document one; the
// gateway serves it at `preview.url` beside the document. Shown above the
// document's text when present, at its natural aspect ratio, never wider than
// the content column.

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { useImageUnderstanding } from "../lib/image-understanding.js";
import { t } from "../lib/i18n.js";
import { timeAgo } from "../lib/format.js";

/**
 * The image address of a document's `preview`, or null when there is none or
 * it does not point at a gateway document preview. Only a same-origin
 * `/documents/<id>/preview` path is used: the field arrives from the API and
 * an `<img src>` must never be pointed anywhere else by it.
 */
export function previewSrc(preview) {
  const url = preview?.url;
  if (typeof url !== "string") return null;
  return /^\/documents\/[^/?#]+\/preview$/.test(url) ? url : null;
}

/** The tallest a document's picture is shown; `.doc-preview-image` holds it to the same height. */
const TALLEST = 480;

/** A whole, positive number of pixels, or undefined. */
const pixels = (value) => (Number.isInteger(value) && value > 0 ? value : undefined);

export function DocumentPreview({ preview, title }) {
  const fitted = useImageUnderstanding();
  const src = previewSrc(preview);
  if (!src) return null;
  const width = pixels(preview.width);
  const height = pixels(preview.height);
  const scale = fitted && height ? Math.min(1, TALLEST / height) : 1;
  return html`
    <figure class="doc-preview">
      <img
        class="doc-preview-image"
        src=${src}
        width=${width && Math.round(width * scale)}
        height=${height && Math.round(height * scale)}
        alt=${t("content.docPreview.alt", { title: title || t("content.docPreview.thisDocument") })}
        loading="lazy"
        decoding="async"
      />
      ${preview.capturedAt &&
      html`<figcaption class="doc-preview-caption">${t("content.docPreview.captured", { ago: timeAgo(preview.capturedAt) })}</figcaption>`}
    </figure>
  `;
}

/** The document types whose picture is a page, read from its top. */
const PAGES = new Set(["webpage", "web-page"]);

/**
 * A small thumbnail of a document's `preview`, for lists and strips. Renders
 * `fallback` (or nothing) when the document has no usable preview, and also
 * when the image fails to load — a preview deleted since the list was read
 * shows the placeholder rather than a broken image, and `onError` lets the
 * caller drop whatever room it kept for the image. Sizing belongs to
 * `className`; the image is cropped to fill it, from its top, or around its
 * middle for a photo: with Image Understanding on, anything `documentType`
 * does not say is a page.
 */
export function PreviewThumbnail({ preview, documentType, alt = "", className = "", fallback = null, onError }) {
  const photo = useImageUnderstanding() && !PAGES.has(documentType);
  const src = previewSrc(preview);
  const [failedSrc, setFailedSrc] = useState(null);
  if (!src || failedSrc === src) return fallback;
  return html`<img
    class=${`preview-thumb ${photo ? "preview-thumb-photo " : ""}${className}`.trim()}
    src=${src}
    alt=${alt}
    loading="lazy"
    decoding="async"
    onError=${() => {
      setFailedSrc(src);
      onError?.();
    }}
  />`;
}
