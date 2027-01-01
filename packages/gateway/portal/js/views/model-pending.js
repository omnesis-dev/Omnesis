// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The work waiting for a model, on its capability's page.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { isWaiting, pendingProgress, waitingForModelText, waitingText } from "../lib/model-pending.js";

export function ModelProgressBar({ label, done, total }) {
  const percent = total > 0 ? Math.min(100, (done / total) * 100) : 0;
  return html`<div
    class="image-search-bar"
    role="progressbar"
    aria-label=${label}
    aria-valuemin="0"
    aria-valuemax=${total}
    aria-valuenow=${done}
  ><span style=${`width: ${percent}%`}></span></div>`;
}

/**
 * What waits for a model that is chosen. `children` sits at the end of the headline. `goesOn` is false
 * while the owner has to act before the model can run.
 */
export function WaitingWork({ entry, title, goesOn = true, children }) {
  const progress = pendingProgress(entry);
  return html`
    <div class="image-search-line">
      <strong>${waitingText(entry)}</strong>
      ${children}
    </div>
    ${progress
      ? html`<${ModelProgressBar} label=${title} ...${progress} />
          <p class="model-pending-done">${t("settings.models.pending.done", { done: formatNumber(progress.done), total: formatNumber(progress.total) })}</p>`
      : null}
    ${entry.state === "paused" && goesOn ? html`<p>${t("settings.models.pending.paused")}</p>` : null}
  `;
}

/** The whole section, for a capability that shows nothing else about its work. */
export function ModelPendingSection({ entry, title, goesOn }) {
  if (!entry) return null;
  const { role, state, pending } = entry;
  if (state === "off") {
    return pending > 0
      ? html`<div class="image-search-status model-pending"><strong>${waitingForModelText(entry)}</strong></div>`
      : null;
  }
  return html`<div class="image-search-status model-pending">
    ${isWaiting(entry)
      ? html`<${WaitingWork} entry=${entry} title=${title} goesOn=${goesOn} />`
      : html`<strong>${t("settings.models.pending.none")}</strong>`}
    ${role === "ocr" ? html`<p>${t("settings.models.pending.ocrNote")}</p>` : null}
  </div>`;
}
