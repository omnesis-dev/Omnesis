// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { DocChip } from "../../components/doc-chip.js";
import { WatchItemLink } from "./firing-items.js";

/**
 * How often a watch is expected to fire, in a sentence an owner reads without
 * knowing how it was worked out. Historical replay is a forecast, never a
 * promise: a judged watch's rate is an upper bound, and a rate that rounds to
 * nothing reads as "rarely" rather than as "about 0".
 */
export function watchFiringEstimateText(estimate) {
  if (estimate?.perDay === null) return t("watches.estimate.unknown");
  if (!Number.isFinite(estimate?.perDay)) return null;
  if (estimate.perDay < 0.05) return t("watches.estimate.rarely");
  const rate = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(estimate.perDay);
  return estimate.basis === "nominations"
    ? t("watches.estimate.candidates", { rate })
    : t("watches.estimate.firings", { rate });
}

/** The estimate's caveats, each one short sentence; none when the replay saw everything. */
export function watchFiringEstimateCaveats(estimate) {
  const caveats = [];
  if (estimate?.unavailableRevisions > 0) caveats.push(t("watches.estimate.incomplete"));
  if (estimate?.shortWindowDays !== undefined) caveats.push(t("watches.estimate.shortWindow"));
  return caveats;
}

/**
 * The estimate as a sentence, its caveats and what the replay would have fired
 * on: a document, or one item of it when the sample names one (`itemId`).
 */
export function WatchFiringEstimateBody({ estimate, watchId }) {
  const text = watchFiringEstimateText(estimate);
  if (!text) return null;
  const samples = estimate.samples ?? [];
  const caveats = watchFiringEstimateCaveats(estimate);
  return html`<div class="watch-estimate">
    <p class="watch-estimate-rate">${text}</p>
    ${caveats.length > 0 ? html`<p class="watch-estimate-caveat">${caveats.join(" ")}</p>` : null}
    ${samples.length > 0 && watchId ? html`<div class="watch-replay-samples">
      <p>${t("watches.estimate.samples", { count: samples.length })}</p>
      <ul>${samples.map((sample) => html`<li key=${sample.seq}>
        ${sample.docId && typeof sample.itemId === "string" && sample.itemId
          ? html`<${WatchItemLink} item=${{ id: sample.itemId, docId: sample.docId }} document=${sample} />`
          : sample.docId ? html`<${DocChip} documentId=${sample.docId} sourceId=${sample.sourceId} title=${sample.title} />`
          : html`<span>${t("watches.estimate.missingSample")}</span>`}
      </li>`)}</ul>
    </div>` : null}
  </div>`;
}

/** The estimate as its own section, on a watch request the owner is deciding. */
export function WatchFiringEstimate({ estimate, watchId, pending = false }) {
  if (!watchFiringEstimateText(estimate)) return null;
  return html`<section class="watch-firing-estimate privacy-section">
    <header class="privacy-section-head">
      <h2>${t("watches.estimate.title")}</h2>
      ${pending && estimate.requiresOwnerApproval ? html`<span class="privacy-item-status warning">${t("watches.estimate.needsApproval")}</span>` : null}
    </header>
    <${WatchFiringEstimateBody} estimate=${estimate} watchId=${watchId} />
  </section>`;
}
