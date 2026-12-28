// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The mark in front of a document in a row, a chip or a list: a small picture
 * of the document where the gateway keeps one and Image Understanding is on,
 * the source's icon otherwise.
 *
 * The picture lies over the icon in a box whose outer height is the icon's own
 * line, so the icon stays while the bytes load, comes back when they do not,
 * and no row changes height when they arrive.
 */

import { html } from "htm/preact";
import { useState } from "preact/hooks";

import { sourceIcon } from "../lib/format.js";
import { useDocumentPreviews } from "../lib/document-previews.js";
import { useImageUnderstanding } from "../lib/image-understanding.js";
import { previewSrc } from "./document-preview.js";

/**
 * `preview` is what the row already says about the picture, null when it says
 * there is none. Left out, it is looked up by `documentId` together with every
 * other row that mounts at the same moment.
 */
export function DocumentIcon({ documentId, sourceId, preview, size = 13, icon = sourceIcon(sourceId, { size }) }) {
  const lookup = preview === undefined && typeof documentId === "string" && documentId.length > 0;
  const found = useDocumentPreviews(lookup ? [documentId] : []);
  const pictures = useImageUnderstanding();
  const src = pictures ? previewSrc(lookup ? found[documentId] : preview) : null;
  const [failedSrc, setFailedSrc] = useState(null);
  const [loadedSrc, setLoadedSrc] = useState(null);
  if (!src || failedSrc === src) return icon;
  return html`<span class="document-icon">
    ${loadedSrc === src ? null : icon}
    <img
      class="document-icon-picture"
      src=${src}
      alt=""
      decoding="async"
      onLoad=${() => setLoadedSrc(src)}
      onError=${() => setFailedSrc(src)}
    />
  </span>`;
}
