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

// ── Pure helpers (exported for tests) ────────────────────────────────

/** Human label for a family key; unknown keys render as themselves. */
export function familyDisplayName(family) {
  const names = {
    "doc-annotation": "Document notes",
    "person-annotation": "People notes",
  };
  return names[family] ?? family;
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
    <section class="brain-confidence-family">
      <header class="brain-family-heading"><h2>${familyDisplayName(family.family)}</h2><span>${family.labeled} labeled / ${family.total} total</span></header>
      <dl class="brain-confidence-measures"><div><dt>Expected calibration error</dt><dd>${fmt2(family.ece)}</dd></div><div><dt>Available confidence bands</dt><dd>${bins.length}</dd></div></dl>
      ${family.total > 0 &&
      html`<div class="debug-sub" style="margin: 0 0 8px;">
        ${formatClassCounts(family.classCounts)}
      </div>`}
      ${bins.length === 0
        ? html`<div class="debug-empty"><h4>No labeled data yet</h4><p>Recorded verification or feedback is needed to compare confidence with outcomes. Unlabeled notes are retained in the total above.</p></div>`
        : html`
            <div class="portal-table-wrap brain-confidence-table" role="region" aria-label=${`${familyDisplayName(family.family)} reliability measurements`} tabindex="0">
              <table class="debug-table">
                <thead>
                  <tr>
                    <th>Confidence</th>
                    <th class="num">Samples</th>
                    <th class="num">Mean stated</th>
                    <th class="num">Observed outcome</th>
                    <th class="num">Gap</th>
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
      Confidence and feedback could not be loaded. ${error}<button
        class="btn-secondary"
        onClick=${() => setRefresh((value) => value + 1)}
      >
        Retry
      </button>
    </div>`;
  if (loading) return html`<div class="debug-loading" role="status">Loading confidence and feedback…</div>`;

  const families = report?.families ?? [];
  const selected = families.find((family) => family.family === selectedFamily) ?? families[0];
  return html`
    <div class="brain-confidence">
      <div class="brain-diagnostic-toolbar"><p>Recorded confidence compared with later verification and feedback.</p><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>Refresh measurements</button></div>
      ${families.length === 0 ? html`<div class="debug-empty"><h3>No confidence or feedback data yet</h3><p>Measurements appear when annotations receive verification or feedback. This report does not change Brain decisions.</p></div>` : html`
        <div class="brain-confidence-workspace">
          <nav class="brain-family-list" aria-label="Annotation families">
            ${families.map((family) => html`<button type="button" aria-pressed=${family.family === selected.family} onClick=${() => setSelectedFamily(family.family)}><strong>${familyDisplayName(family.family)}</strong><span>${family.labeled} labeled / ${family.total} total</span><span>Calibration error <b>${fmt2(family.ece)}</b></span></button>`)}
          </nav>
          <div class="brain-confidence-inspector"><${FamilyCard} family=${selected} /></div>
        </div>`}
      <section class="brain-diagnostic-help" aria-label="How to read these measurements"><h2>How to read these measurements</h2>
        <p>This read-only report compares how confident the brain was with later verification and feedback on annotations. It does not train the brain or change its decisions. Verification and feedback are signals, not independent proof of correctness; wiki claims are not included.</p>
        <p>ECE (expected calibration error) measures the average mismatch between confidence and outcomes; lower means closer agreement. Gap is observed outcome minus stated confidence. Small samples provide limited evidence.</p>
      </section>
    </div>
  `;
}
