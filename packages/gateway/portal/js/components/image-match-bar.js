// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** The part of a result list read at a glance. */
const TOP_RESULTS = 10;

/**
 * Above the results: how many pictures match when the top of the list shows
 * fewer than that, and the way to see only those, then everything again.
 * Nothing for a gateway that does not count them.
 */
export function ImageMatchBar({ response, imagesOnly, onChange }) {
  if (imagesOnly) {
    return html`<div class="image-match-bar" role="status">
      <span>${t("content.search.picturesOnly")}</span>
      <button type="button" class="btn-tiny" onClick=${() => onChange(false)}>${t("content.search.picturesShowAll")}</button>
    </div>`;
  }
  const matches = response?.imageMatches ?? 0;
  const shown = (response?.results ?? []).slice(0, TOP_RESULTS).filter((result) => result.imageMatch === true).length;
  if (matches <= shown) return null;
  return html`<div class="image-match-bar">
    <span>${t("content.search.picturesMatch", { count: matches })}</span>
    <button type="button" class="btn-tiny" onClick=${() => onChange(true)}>${t("content.search.picturesShowOnly")}</button>
  </div>`;
}
