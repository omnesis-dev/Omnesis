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

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getCognitionCalibration } from "../api.js";
import { t } from "../lib/i18n.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

/** Human label for a family key; unknown keys render as themselves. */
export function familyDisplayName(family) {
  const keys = {
    "doc-annotation": "debug.calibration.familyDoc",
    "person-annotation": "debug.calibration.familyPerson",
  };
  return keys[family] ? t(keys[family]) : family;
}

/** "0.6–0.7" for a bin's confidence range. */
export function formatBinRange(bin) {
  return `${bin.lo.toFixed(1)}–${bin.hi.toFixed(1)}`;
}

/** Two-decimal number, or an em dash for null (empty bin / empty family). */
export function fmt2(value) {
  return typeof value === "number" ? value.toFixed(2) : "—";
}

/** Signed two-decimal gap ("+0.12" / "-0.30"), or an em dash for null. */
export function formatGap(gap) {
  if (typeof gap !== "number") return "—";
  return `${gap >= 0 ? "+" : ""}${gap.toFixed(2)}`;
}

/** Only the bins that hold labeled artifacts — an all-zero table is noise. */
export function occupiedBins(family) {
  return (family?.bins ?? []).filter((b) => b.n > 0);
}

/** "verified 3 · superseded 1" — class counts as a stable, compact line. */
export function formatClassCounts(classCounts) {
  return Object.entries(classCounts ?? {})
    .sort(([, a], [, b]) => b - a)
    .map(([cls, n]) => `${cls} ${n}`)
    .join(" · ");
}

// ── Panel ────────────────────────────────────────────────────────────

export function FamilyCard({ family }) {
  const bins = occupiedBins(family);
  return html`
    <section>
      <h3 class="cognition-section">
        ${t("debug.calibration.familyHeading", { name: familyDisplayName(family.family), labeled: family.labeled, total: family.total, ece: fmt2(family.ece) })}
      </h3>
      ${family.total > 0 &&
      html`<div class="debug-sub" style="margin: 0 0 8px;">
        ${formatClassCounts(family.classCounts)}
      </div>`}
      ${bins.length === 0
        ? html`<div class="debug-empty">${t("debug.calibration.noLabeledData")}</div>`
        : html`
            <div class="portal-table-wrap" style="overflow-x:auto;">
              <table class="debug-table">
                <thead>
                  <tr>
                    <th>${t("debug.calibration.colConfidence")}</th>
                    <th class="num">${t("debug.calibration.colSamples")}</th>
                    <th class="num">${t("debug.calibration.colMeanStated")}</th>
                    <th class="num">${t("debug.calibration.colObserved")}</th>
                    <th class="num">${t("debug.calibration.colGap")}</th>
                  </tr>
                </thead>
                <tbody>
                  ${bins.map(
                    (b) => html`
                      <tr key=${b.lo}>
                        <td>${formatBinRange(b)}</td>
                        <td class="num">${b.n}</td>
                        <td class="num">${fmt2(b.meanConfidence)}</td>
                        <td class="num">${fmt2(b.empiricalCorrectness)}</td>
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
      ${t("debug.calibration.loadError", { error })}<button
        class="btn-secondary"
        onClick=${() => setRefresh((value) => value + 1)}
      >
        ${t("debug.calibration.retry")}
      </button>
    </div>`;
  if (loading) return html`<div class="debug-loading">${t("debug.calibration.loading")}</div>`;

  const families = report?.families ?? [];
  return html`
    <div>
      <p class="debug-sub" style="margin: 0 0 16px;">
        ${t("debug.calibration.intro1")}
      </p>
      <p class="debug-sub">
        ${t("debug.calibration.intro2")}
      </p>
      <button class="btn-secondary" onClick=${() => setRefresh((value) => value + 1)}>
        ${t("debug.calibration.refresh")}
      </button>
      ${families.length === 0
        ? html`<div class="debug-empty">${t("debug.calibration.empty")}</div>`
        : families.map((f) => html`<${FamilyCard} key=${f.family} family=${f} />`)}
    </div>
  `;
}
