// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/** Why a part of a page could not be read, with the one thing left to do about it. */
export function LoadFailure({ message, onRetry, busy = false }) {
  return html`<div class="privacy-banner error portal-load-failure" role="alert">
    <p>${message}</p>
    <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => onRetry()}>
      ${t("content.pageState.tryAgain")}
    </button>
  </div>`;
}
