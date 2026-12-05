// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { DocChip } from "../../components/doc-chip.js";

/** Historical replay is a forecast, never a promise about future activity. */
export function watchFiringEstimateText(estimate) {
  if (estimate?.perDay === null) return t("watches.estimate.unknown");
  if (!Number.isFinite(estimate?.perDay)) return null;
  const rate = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(estimate.perDay);
  return estimate.basis === "nominations"
    ? t("watches.estimate.candidates", { rate })
    : t("watches.estimate.firings", { rate });
}

export function WatchFiringEstimate({ estimate, watchId, pending = false }) {
  const text = watchFiringEstimateText(estimate);
  if (!text) return null;
  const samples = estimate.samples ?? [];
  return html`<section class="watch-firing-estimate privacy-section">
    <header class="privacy-section-head">
      <h2>${t("watches.estimate.title")}</h2>
      ${pending && estimate.requiresOwnerApproval ? html`<span class="privacy-item-status warning">${t("watches.estimate.needsApproval")}</span>` : null}
    </header>
    <p>${text}</p>
    ${estimate.unavailableRevisions > 0 ? html`<p>
      ${t("watches.estimate.incomplete", { count: estimate.unavailableRevisions })}
    </p>` : null}
    ${estimate.shortWindowDays !== undefined ? html`<p class="privacy-subscription-note">
      ${t("watches.estimate.shortWindow")}
    </p>` : null}
    ${samples.length > 0 && watchId ? html`<div class="watch-replay-samples">
      <p>${t("watches.estimate.samples", { count: samples.length })}</p>
      <ul>${samples.map((sample) => html`<li key=${sample.seq}>
        ${sample.docId ? html`<${DocChip} documentId=${sample.docId} title=${sample.title} />`
          : html`<span>${t("watches.estimate.missingSample", { seq: sample.seq })}</span>`}
      </li>`)}</ul>
    </div>` : null}
  </section>`;
}
