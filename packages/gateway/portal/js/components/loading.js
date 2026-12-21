// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** Match the desktop placeholders without mounting fake controls or content.
 * Pass a null label when a persistent live region already announces the read. */
export function Loading({ label = t("content.pageState.loading"), variant = "list", count = 4 }) {
  const simple = variant === "compact" || variant === "detail";
  return html`<div class=${`skeleton skeleton-${variant}`} role=${label ? "status" : undefined}>
    ${label && html`<span class="sr-only">${label}</span>`}
    <div class="skeleton-body" aria-hidden="true">
      ${Array.from({ length: count }, (_, index) => {
        if (simple || (variant === "chat" && index % 2 === 0)) {
          return html`<div class="skeleton-bar"></div>`;
        }
        return html`<div class="skeleton-row">
          ${variant !== "chat" && html`<div class="skeleton-mark"></div>`}
          <div class="skeleton-lines">
            <div class="skeleton-bar"></div>
            <div class="skeleton-bar"></div>
          </div>
          ${variant === "cards" && html`<div class="skeleton-action"></div>`}
        </div>`;
      })}
    </div>
  </div>`;
}
