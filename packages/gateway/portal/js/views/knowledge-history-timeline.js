// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { Segmented } from "../components/segmented.js";
import { t } from "../lib/i18n.js";

const BANDS = [
  { key: "considered", color: "var(--success)", get label() { return t("content.knowledge.bandConsidered"); } },
  { key: "gated", color: "var(--type-event)", get label() { return t("content.knowledge.bandGated"); } },
  { key: "deferred", color: "var(--warning)", get label() { return t("content.knowledge.bandDeferred"); } },
  { key: "failed", color: "var(--danger)", get label() { return t("content.knowledge.bandFailed"); } },
  { key: "pending", color: "var(--accent)", get label() { return t("content.knowledge.bandPending"); } },
  // Never reviewed and older than brain.bootstrap.horizon: not owed, so it is
  // drawn muted and left out of the headline's denominator.
  { key: "outOfScope", color: "var(--text-muted)", get label() { return t("content.knowledge.bandOutOfScope"); } },
  // Never reviewed and from a source in brain.excludedSources: never admitted,
  // so it is drawn muted and left out of the headline's denominator too.
  { key: "excluded", color: "var(--border)", get label() { return t("content.knowledge.bandExcluded"); } },
];
const PHASES = [
  { value: "interpretation", get label() { return t("content.knowledge.phaseInterpretation"); } },
  { value: "organization", get label() { return t("content.knowledge.phaseOrganization"); } },
];
const fmt = (n) => n.toLocaleString();

export function coverageTotals(months, phase) {
  const counts = Object.fromEntries(BANDS.map(({ key }) => [key, 0]));
  for (const month of months ?? []) {
    for (const { key } of BANDS) counts[key] += month[phase]?.[key] ?? 0;
  }
  return { ...counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0) };
}

export function coverageMonthLabel(month) {
  if (!month) return t("content.knowledge.undated");
  const [year, number] = month.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m) => t(`content.knowledge.month${m}`));
  return `${names[Number(number) - 1] ?? number} ${year}`;
}

export function CoverageColumns({ months, phase }) {
  return html`<div class="tl-chart kh-chart" aria-label=${t("content.knowledge.monthlyCoverageAria")}>
    ${months.map((month) => {
      const counts = month[phase] ?? {};
      const total = BANDS.reduce((sum, { key }) => sum + (counts[key] ?? 0), 0);
      const description = [coverageMonthLabel(month.month), t("content.knowledge.sourceDocumentsCount", { count: fmt(total) }),
        ...BANDS.map(({ key, label }) => `${label}: ${fmt(counts[key] ?? 0)}`)].join(" · ");
      return html`<div class="tl-col kh-col" key=${month.month ?? "undated"}
        tabindex="0" role="img" aria-label=${description} title=${description}>
        <div class="tl-stack" style=${`height:${total > 0 ? 100 : 0}%;`}>
          ${BANDS.filter(({ key }) => counts[key] > 0).map(({ key, color }) => html`
            <div key=${key} class="tl-seg" style=${`flex-grow:${counts[key]};background:${color};`}></div>`)}
        </div>
      </div>`;
    })}
  </div>`;
}

export function KnowledgeHistoryTimeline({ timeline, loading, error, onRefresh, phase = "interpretation", onPhaseChange }) {
  const months = timeline?.mode === "knowledge" ? timeline.months ?? [] : [];
  const totals = coverageTotals(months, phase);
  const inScope = totals.total - totals.outOfScope - totals.excluded;
  const dated = months.filter((month) => month.month);
  return html`<section class="cognition-timeline" aria-label=${t("content.knowledge.historicalCoverageAria")}>
    <div class="tl-head">
      <div>
        <div class="debug-card-label">${t("content.knowledge.historyByMonthTitle")}</div>
        ${timeline && html`<div class="tl-headline">${t(phase === "interpretation" ? "content.knowledge.headlineRead" : "content.knowledge.headlineReviewed", { considered: fmt(totals.considered), inScope: fmt(inScope) })}</div>`}
      </div>
      <${Segmented} options=${PHASES} value=${phase} onChange=${onPhaseChange} />
    </div>
    <p class="debug-sub">
      ${phase === "interpretation"
        ? t("content.knowledge.descInterpretation")
        : t("content.knowledge.descOrganization")}
      ${totals.outOfScope > 0 && ` ${fmt(totals.outOfScope)} ${t("content.knowledge.outOfScopeNote")}`}
      ${totals.excluded > 0 && ` ${fmt(totals.excluded)} ${t("content.knowledge.excludedNote")}`}
    </p>
    ${error && html`<p class="debug-error" role="alert">${error}</p>`}
    ${!timeline && loading ? html`<${Loading} variant="compact" label=${t("content.knowledge.loadingCoverage")} />`
      : !timeline ? null : totals.total === 0 ? html`<p class="debug-empty">${t("content.knowledge.noImportedDocs")}</p>`
      : html`
        <${CoverageColumns} months=${months} phase=${phase} />
        <div class="tl-axis">
          <span>${coverageMonthLabel(dated[0]?.month)}</span>
          <span>${dated.length ? coverageMonthLabel(dated[dated.length - 1].month) : ""}${dated.length && months.some((m) => !m.month) ? t("content.knowledge.undatedAxisSuffix") : ""}</span>
        </div>
        <div class="tl-legend">${BANDS.map(({ key, color, label }) => html`
          <span class="tl-key" key=${key}><i style=${`background:${color};`}></i>${label}
            <span class="tl-key-n">${fmt(totals[key])}</span></span>`)}</div>`}
    <div class="kh-footer">
      <span>${t("content.knowledge.coverageFooterNote")}
        ${timeline?.computedAt && html`<br />${t("content.knowledge.measuredAt", { date: new Date(timeline.computedAt).toLocaleString() })}`}</span>
      ${onRefresh && html`<button class="btn-secondary" disabled=${loading} onClick=${onRefresh}>${t("content.knowledge.refreshCoverage")}</button>`}
    </div>
  </section>`;
}
