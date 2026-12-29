// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The progress of a sync pass in flight, as the Sources page shows it: a bar
 * followed by the step the source named and its count — "Checking your
 * library · 2,340 of 5,787".
 *
 * `syncProgressModel` reads the `progress` object a sync status carries
 * (`{ message?, phase?, processed?, total?, percentComplete? }`, sent by the
 * source) and decides what to show; `SyncProgress` draws it. The step is the
 * source's own wording and reaches the page only as text.
 */

import { html } from "htm/preact";
import { formatNumber } from "../lib/locale-format.js";

/** A count with the active language's thousands separators: 146246 → "146,246" in English. */
export function fmtCount(n) {
  return formatNumber(n, { maximumFractionDigits: 0 });
}

/**
 * The step in the source's own words. A phone may write them as the message or
 * the phase; a collector's phase is a code such as "bootstrap", never shown.
 */
function stepOf(progress) {
  const text = (value) => (typeof value === "string" ? value.trim() : "");
  const phase = text(progress?.phase);
  return text(progress?.message) || (/^\p{Lu}/u.test(phase) ? phase : "");
}

const isCount = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

/**
 * What a syncing pass shows, from its `progress` payload (absent while the
 * pass has reported nothing):
 *
 * - `determinate` — a total is known: the bar fills to `processed / total`
 *   and the count reads "2,340 of 5,787". A source that reports only a
 *   percentage gets the bar and "42%".
 * - `count` — items processed with no total yet: "1,204 so far" beside a
 *   bar that cannot fill, so it moves without claiming a fraction.
 * - `starting` — nothing counted yet: the same moving bar, with the step or
 *   "Starting…".
 *
 * `label` is the step and the count joined by " · ", whichever exist.
 */
export function syncProgressModel(progress) {
  const step = stepOf(progress);
  const processed = isCount(progress?.processed) ? progress.processed : null;
  const total = isCount(progress?.total) && progress.total > 0 ? progress.total : null;
  const percent = isCount(progress?.percentComplete) ? progress.percentComplete : null;
  const join = (count) => [step, count].filter(Boolean).join(" · ");

  if (total != null && processed != null) {
    const pct = Math.min(100, (processed / total) * 100);
    const count = `${fmtCount(processed)} of ${fmtCount(total)}`;
    return {
      kind: "determinate",
      pct,
      label: join(count),
      title: `${Math.round(pct)}% (${count})`,
    };
  }
  if (percent != null) {
    const pct = Math.min(100, percent);
    const count = `${Math.round(pct)}%`;
    return { kind: "determinate", pct, label: join(count), title: count };
  }
  if (processed != null && processed > 0) {
    const label = join(`${fmtCount(processed)} so far`);
    return { kind: "count", pct: null, label, title: label };
  }
  const label = step || "Starting…";
  return { kind: "starting", pct: null, label, title: label };
}

/**
 * The bar and its label for one pass. `slim` draws the thinner bar used on a
 * member device's line. Determinate bars reuse the indexer's `index-pctbar`
 * tones; a bar with no fraction to show slides instead of filling.
 */
export function SyncProgress({ model, slim = false }) {
  if (!model) return null;
  const determinate = model.kind === "determinate";
  const tone = !determinate ? "indeterminate" : model.pct >= 100 ? "ok" : model.pct > 0 ? "partial" : "zero";
  return html`
    <div class=${`source-progress${slim ? " source-progress-slim" : ""}`} title=${model.title}>
      <div
        class=${`index-pctbar ${tone}`}
        role="progressbar"
        aria-label=${model.label}
        aria-valuemin=${determinate ? 0 : undefined}
        aria-valuemax=${determinate ? 100 : undefined}
        aria-valuenow=${determinate ? Math.round(model.pct) : undefined}
      >
        <div class="index-pctbar-fill" style=${determinate ? `width: ${model.pct}%` : undefined}></div>
      </div>
      <span class="source-progress-text">${model.label}</span>
    </div>
  `;
}
