// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Approvals waiting: one row per kind of decision that waits for the owner,
// with how many wait, each opening the page that decides it.

import { html } from "htm/preact";
import { attentionFailed, waitingKinds } from "../lib/attention.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { plainNavigation } from "../lib/navigation.js";

export function ApprovalsView({ attention }) {
  const kinds = waitingKinds(attention);
  const failed = attentionFailed(attention);
  return html`<div class="privacy-view">
    <header class="privacy-page-header">
      <div><h1>${t("shell.nav.approvals")}</h1></div>
    </header>
    ${failed && html`<p class="access-error approvals-unread" role="status">${t("access.approvals.unread")}</p>`}
    ${kinds.length > 0
      ? html`<ul class="approvals-list">
          ${kinds.map(({ kind, label, count, href }) => html`<li key=${kind}>
            <a class="approvals-row" href=${href} onClick=${plainNavigation(href)}>
              <span class="approvals-row-label">${label}</span>
              <span class="approvals-count">${formatNumber(count)}</span>
              <span class="privacy-row-chevron" aria-hidden="true">›</span>
            </a>
          </li>`)}
        </ul>`
      : !failed && html`<div class="privacy-empty-state">
          <strong>${t("access.approvals.emptyTitle")}</strong>
          <span>${t("access.approvals.emptyBody")}</span>
        </div>`}
  </div>`;
}
