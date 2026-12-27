// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Calibration — the measurement-only reliability panel on the Cognition
// debug page. Renders, per confidence-carrying artifact family (doc
// annotations, person annotations), the 10-bin reliability table the
// gateway computes from recorded outcome signals, plus the
// family's ECE and label-class counts. Strictly read-only: nothing here (or
// anywhere) mutates a confidence or recalibrates from these numbers — the
// report provides an operator diagnostic, not an automatic learning rule.
//
// Self-contained module (own loader, own formatting) so its host,
// cognition.js, carries only an import and a mount line.

import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { getCognitionCalibration } from "../api.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

/** Human label for a family key; unknown keys render as themselves. */
export function familyDisplayName(family) {
  const names = {
    "doc-annotation": t("brain.diagnostics.confidence.documentNotes"),
    "person-annotation": t("brain.diagnostics.confidence.peopleNotes"),
  };
  return names[family] ?? family;
}

/** "0.6–0.7" for a bin's confidence range. */
export function formatBinRange(bin) {
  return `${formatNumber(bin.lo, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}–${formatNumber(bin.hi, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}

/** Two-decimal number, or an em dash for null (empty bin / empty family). */
export function fmt2(value) {
  return typeof value === "number" ? formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}

/** Signed two-decimal gap ("+0.12" / "-0.30"), or an em dash for null. */
export function formatGap(gap) {
  if (typeof gap !== "number") return "—";
  return formatNumber(gap, { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "always" });
}

/** Only the bins that hold labeled artifacts — an all-zero table is noise. */
export function occupiedBins(family) {
  return (family?.bins ?? []).filter((b) => b.n > 0);
}

/** "verified 3 · superseded 1" — class counts as a stable, compact line. */
export function formatClassCounts(classCounts) {
  return Object.entries(classCounts ?? {})
    .sort(([, a], [, b]) => b - a)
    .map(([cls, n]) => `${["verified", "superseded", "unlabeled"].includes(cls) ? t(`brain.diagnostics.confidence.class.${cls}`) : cls} ${formatNumber(n)}`)
    .join(" · ");
}

// ── Panel ────────────────────────────────────────────────────────────

// Keep the exact values alongside a shared 0–1 scale.
function Measurement({ value }) {
  return html`<td class="num"><div class="brain-measure">
    ${Number.isFinite(value) && html`<meter aria-hidden="true" min="0" max="1" value=${value} />`}
    ${fmt2(value)}
  </div></td>`;
}

export function FamilyCard({ family }) {
  const bins = occupiedBins(family);
  return html`
    <section class="brain-confidence-family">
      <header class="brain-family-heading"><h2>${familyDisplayName(family.family)}</h2><span>${t("brain.diagnostics.confidence.counts", { labeled: formatNumber(family.labeled), total: formatNumber(family.total) })}</span></header>
      <dl class="brain-confidence-measures"><div><dt>${t("brain.diagnostics.confidence.expectedError")}</dt><dd>${fmt2(family.ece)}</dd></div><div><dt>${t("brain.diagnostics.confidence.bands")}</dt><dd>${formatNumber(bins.length)}</dd></div></dl>
      ${family.total > 0 &&
      html`<div class="debug-sub" style="margin: 0 0 8px;">
        ${formatClassCounts(family.classCounts)}
      </div>`}
      ${bins.length === 0
        ? html`<div class="debug-empty"><h4>${t("brain.diagnostics.confidence.noLabels")}</h4><p>${t("brain.diagnostics.confidence.noLabelsHelp")}</p></div>`
        : html`
            <div class="portal-table-wrap brain-confidence-table" role="region" aria-label=${t("brain.diagnostics.confidence.measurements", { family: familyDisplayName(family.family) })} tabindex="0">
              <table class="debug-table">
                <thead>
                  <tr>
                    <th>${t("brain.diagnostics.confidence.confidence")}</th>
                    <th class="num">${t("brain.diagnostics.confidence.samples")}</th>
                    <th class="num">${t("brain.diagnostics.confidence.meanStated")}</th>
                    <th class="num">${t("brain.diagnostics.confidence.observed")}</th>
                    <th class="num">${t("brain.diagnostics.confidence.gap")}</th>
                  </tr>
                </thead>
                <tbody>
                  ${bins.map(
                    (b) => html`
                      <tr key=${b.lo}>
                        <td>${formatBinRange(b)}</td>
                        <td class="num">${formatNumber(b.n)}</td>
                        <${Measurement} value=${b.meanConfidence} />
                        <${Measurement} value=${b.empiricalCorrectness} />
                        <td class="num">${formatGap(b.gap)}</td>
                      </tr>
                    `,
                  )}
                </tbody>
              </table>
            </div>
          `}
    </section>
  `;
}

export function CalibrationTab() {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [selectedFamily, setSelectedFamily] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getCognitionCalibration()
      .then((r) => {
        if (!cancelled) {
          setReport(r);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.message ?? String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  if (error)
    return html`<div class="debug-error" role="alert">
      ${t("brain.diagnostics.confidence.error", { error })}<button
        class="btn-secondary"
        onClick=${() => setRefresh((value) => value + 1)}
      >${t("brain.diagnostics.retry")}</button>
    </div>`;
  if (loading) return html`<${Loading} label=${t("brain.diagnostics.confidence.loading")} />`;

  const families = report?.families ?? [];
  const selected = families.find((family) => family.family === selectedFamily) ?? families[0];
  return html`
    <div class="brain-confidence">
      <div class="brain-diagnostic-toolbar"><p>${t("brain.diagnostics.confidence.guideScope")}</p><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.diagnostics.confidence.refresh")}</button></div>
      ${families.length === 0 ? html`<div class="debug-empty"><h3>${t("brain.diagnostics.confidence.empty")}</h3><p>${t("brain.diagnostics.confidence.emptyHelp")}</p></div>` : html`
        <div class="brain-confidence-workspace">
          <nav class="brain-family-list" aria-label=${t("brain.diagnostics.confidence.families")}>
            ${families.map((family) => html`<button type="button" aria-pressed=${family.family === selected.family} onClick=${() => setSelectedFamily(family.family)}><strong>${familyDisplayName(family.family)}</strong><span>${t("brain.diagnostics.confidence.counts", { labeled: formatNumber(family.labeled), total: formatNumber(family.total) })}</span><span>${t("brain.diagnostics.confidence.errorValue", { value: fmt2(family.ece) })}</span></button>`)}
          </nav>
          <div class="brain-confidence-inspector"><${FamilyCard} family=${selected} /></div>
        </div>`}
      <section class="brain-diagnostic-help" aria-label=${t("brain.diagnostics.confidence.guide")}><h2>${t("brain.diagnostics.confidence.guide")}</h2>
        <p>${t("brain.diagnostics.confidence.guideMeaning")}</p>
      </section>
    </div>
  `;
}
