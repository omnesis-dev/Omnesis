// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { getCognitionBudget, getKnowledgeStatus, getCognitionBootstrap } from "../api.js";
import { useLoader, useAutoReload, useBrainGate, cognitionPath, fmtRel, fmtTs, runDisplayStatus, runHeadline } from "./cognition.js";
import { summarizeMaintenance } from "./knowledge-maintenance-model.js";
import { stateLabel } from "./cognition-bootstrap.js";

/** Unknown or stale telemetry must never imply an idle, healthy engine. */
export function brainActivity(pulse, gate) {
  if (gate?.active === false) return { label: t("brain.library.inactive"), tone: "quiet", description: gate.reason || t("brain.library.inactiveDescription") };
  if (pulse.error) return { label: t("brain.library.interrupted"), tone: "warning", description: t("brain.library.interruptedDescription") };
  if (!pulse.ready || !gate) return { label: t("brain.library.checking"), tone: "quiet", description: t("brain.library.checkingDescription") };
  if (pulse.running.length) return { label: t("brain.library.processing"), tone: "live", description: t("brain.library.activeRuns", { count: pulse.running.length, value: formatNumber(pulse.running.length) }) };
  if (pulse.bufferedWakeCount) return { label: t("brain.library.evidenceWaiting"), tone: "quiet", description: t("brain.library.acceptedWakes", { count: pulse.bufferedWakeCount, value: formatNumber(pulse.bufferedWakeCount) }) };
  if (pulse.queuedCount) return { label: t("brain.library.workQueued"), tone: "quiet", description: t("brain.library.queuedRuns", { count: pulse.queuedCount, value: formatNumber(pulse.queuedCount) }) };
  return { label: t("brain.library.idle"), tone: "quiet", description: t("brain.library.idleDescription") };
}

export function BrainStatus({ pulse }) {
  const { gate, brainGate } = useBrainGate();
  const activity = brainActivity(pulse, gate.error ? null : brainGate);
  const description = gate.error ? t("brain.library.statusReadError") : activity.description;
  return html`<div class="brain-header-status" role="status" aria-label=${t("brain.library.liveStatus")} title=${description}>
    <span class=${`brain-state brain-state--${activity.tone}`}><span aria-hidden="true"></span>${gate.error ? t("brain.library.statusUnavailable") : activity.label}</span>
    <span class="brain-header-status-description">${description}</span>
    ${brainGate?.active === false && html`<a href="/portal/settings/models">${t("brain.library.modelSettings")}</a>`}
  </div>`;
}

// Each link names a real view or library filter. These are relationships,
// not stages every item must pass through.
const indexRows = [
  ["context", "brain.navigation.context", "context", "M3 3h14v11H9l-5 4v-4H3z M6 7h8 M6 10h5"],
  ["questions", "brain.inspect.index", "questions", "M15 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0 M13 13l5 5 M7 6q2-3 3 0c0 2-2 1-2 3 M8 11h.1"],
  ["review", "brain.review.title", "review", "M17 12A7.5 7.5 0 0 1 8 3a7.5 7.5 0 1 0 9 9z M14 3v5 M11.5 5.5h5"],
  ["bootstrap", "brain.navigation.discovery", "evidence", "M3 4h14v12H3z M3 11h4l1 2h4l1-2h4"],
  ["maintenance", "brain.activity.maintenance.batches", "batch", "M2 6l8-4 8 4-8 4z M2 10l8 4 8-4 M2 14l8 4 8-4"],
  ["runs", "brain.navigation.runs", "run", "M5 3l12 7-12 7z"],
  ["knowledge", "brain.navigation.library", "library", "M3 4q4-2 7 1 3-3 7-1v12q-4-2-7 1-3-3-7-1z M10 5v12"],
  ["knowledge?kind=wiki", "brain.library.wikiPages", "wiki", "M5 2h6l4 4v12H5z M11 2v5h4 M8 11h4 M8 14h4"],
  ["loops", "brain.library.loops", "loop", "M10 10C4-1-2 13 5 14c4 0 6-8 10-8 7 1 1 15-5 4"],
  ["observations", "brain.library.observations", "observation", "M1 10Q10-3 19 10 10 23 1 10z M13 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0"],
];

export function BrainIndex() {
  return html`<details class="brain-index" open>
    <summary>${t("brain.index.title")}</summary>
    ${indexRows.map(([route, label, key, path]) => html`<a key=${key} href=${cognitionPath(route)}
      class=${["wiki", "loop", "observation"].includes(key) ? "brain-index-child" : ""}>
      <strong><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d=${path}/></svg>${t(label)}</strong>
      <span>${t(`brain.index.${key}`)}</span>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m6 3 5 5-5 5"/></svg>
    </a>`)}
  </details>`;
}

export function OverviewRunList({ runs, empty, scheduled = false }) {
  if (!runs.length) return html`<p class="brain-empty">${empty}</p>`;
  return html`<ul class="brain-activity-list">${runs.map((run) => {
    const when = scheduled ? run.fireAt ?? run.nextAttemptAt : run.completedAt || run.lastAttemptAt;
    const status = runDisplayStatus(scheduled ? { ...run, nextAttemptAt: when } : run);
    const kind = (run.kind || t("brain.library.agentRun")).replaceAll("_", " ").replaceAll("-", " ");
    const headline = run.trigger?.type ? runHeadline(run) : kind;
    return html`<li key=${run.id}>
      <a href=${cognitionPath("runs", run.id)}>
        <span class="brain-activity-main"><strong>${headline}</strong><span class=${status === "failed" ? "brain-warning" : ""}>${t(`brain.library.runStatus.${status}`)}</span></span>
        <span class="brain-activity-meta">${run.trigger?.type ? kind : run.trigger?.prompt || t("brain.library.inspectTrigger")}</span>
        <time title=${fmtTs(when)}>${fmtRel(when)}</time>
      </a>
    </li>`;
  })}</ul>`;
}

function Snapshot({ title, state, children, href, link }) {
  return html`<section class="brain-snapshot"><div class="brain-panel-heading"><h2>${title}</h2><a href=${href}>${link}</a></div>
    ${state.error ? html`<div class="brain-read-error" role="alert"><p>${t("brain.library.snapshotError", { section: title.toLowerCase(), error: state.error })}</p><button class="kn-button" onClick=${state.reload}>${t("brain.library.retry")}</button></div>` : state.loading ? html`<${Loading} variant="compact" label=${t("brain.library.snapshotLoading", { section: title.toLowerCase() })} />` : children}
  </section>`;
}

export function BrainOverview({ pulse }) {
  const budget = useLoader(getCognitionBudget, []);
  const knowledge = useLoader(getKnowledgeStatus, []);
  const discovery = useLoader(() => getCognitionBootstrap("state"), []);
  useAutoReload(budget.reload, 60_000);
  useAutoReload(knowledge.reload, 60_000);
  useAutoReload(discovery.reload, 60_000);
  const work = summarizeMaintenance(knowledge.data);
  const limits = budget.data;
  const liveKnown = pulse.ready && !pulse.error;
  return html`<div><${BrainIndex} /><div class="brain-overview">
    <div class="brain-overview-main">
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.activityNow")}</h2><p>${t("brain.library.activityDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.inspectRuns")}</a></div>
        <dl class="brain-work-counts"><div><dt>${t("brain.library.running")}</dt><dd>${liveKnown ? formatNumber(pulse.running.length) : "—"}</dd></div><div><dt>${t("brain.library.readyToRun")}</dt><dd>${liveKnown ? formatNumber(pulse.queuedCount) : "—"}</dd></div><div><dt>${t("brain.library.scheduled")}</dt><dd>${liveKnown ? formatNumber(pulse.upcomingCount) : "—"}</dd></div><div><dt>${t("brain.library.failed24h")}</dt><dd class=${liveKnown && pulse.failed24hCount ? "brain-warning" : ""}>${liveKnown ? formatNumber(pulse.failed24hCount) : "—"}</dd></div></dl>
        ${liveKnown && pulse.bufferedWakeCount > 0 && html`<p class="brain-panel-note">${t("brain.library.wakesWaiting", { count: pulse.bufferedWakeCount, value: formatNumber(pulse.bufferedWakeCount) })}</p>`}
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.running} empty=${t("brain.library.noExecutingRuns")} />` : pulse.error ? html`<p class="brain-empty">${t("brain.library.activityUnavailable")}</p>` : html`<${Loading} variant="compact" label=${t("brain.library.activityLoading")} />`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.recentOutcomes")}</h2><p>${t("brain.library.recentDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.runHistory")}</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.recentSettled} empty=${t("brain.library.noRecent")} />` : html`<p class="brain-empty">${t("brain.library.recentUnavailable")}</p>`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.comingUp")}</h2><p>${t("brain.library.comingUpDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.browseRuns")}</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.upcoming} scheduled=${true} empty=${t("brain.library.noUpcoming")} />` : html`<p class="brain-empty">${t("brain.library.upcomingUnavailable")}</p>`}
      </section>
    </div>
    <aside class="brain-overview-aside" aria-label=${t("brain.library.investigationState")}>
      <${Snapshot} title=${t("brain.library.knowledgeUpkeep")} state=${knowledge} href=${cognitionPath("maintenance")} link=${t("brain.library.inspectQueue")}>
        <dl class="brain-state-facts"><div><dt>${t("brain.library.inputsWaiting")}</dt><dd>${formatNumber(work.waiting)}</dd></div><div><dt>${t("brain.library.assignedBatches")}</dt><dd>${formatNumber(work.assigned)}</dd></div><div><dt>${t("brain.library.dependencyUpdates")}</dt><dd>${formatNumber(work.cascades)}</dd></div></dl>
        <p class="brain-panel-note">${t("brain.library.maintenanceDescription")}</p>
      </${Snapshot}>
      <${Snapshot} title=${t("brain.library.todaysBudget")} state=${budget} href=${cognitionPath("bootstrap")} link=${t("brain.library.inspectLimits")}>
        ${limits && html`<dl class="brain-state-facts"><div><dt>${t("brain.library.tokensUsed")}</dt><dd>${limits.usedTokens != null ? formatNumber(limits.usedTokens) : "—"}${limits.dailyTokens != null ? ` / ${formatNumber(limits.dailyTokens)}` : t("brain.library.uncapped")}</dd></div><div><dt>${t("brain.library.runsUsed")}</dt><dd>${limits.usedRuns != null ? formatNumber(limits.usedRuns) : "—"}${limits.dailyRuns != null ? ` / ${formatNumber(limits.dailyRuns)}` : t("brain.library.uncapped")}</dd></div></dl><p class=${`brain-panel-note${limits.exhausted ? " brain-warning" : ""}`}>${limits.exhausted?.reason || t("brain.library.budgetDay", { day: limits.day })}</p>`}
      </${Snapshot}>
      <${Snapshot} title=${t("brain.library.historicalDiscovery")} state=${discovery} href=${cognitionPath("bootstrap")} link=${t("brain.library.inspectDiscovery")}>
        <p class="brain-discovery-state">${stateLabel(discovery.data?.state ?? t("brain.library.unknown"))}</p><p class="brain-panel-note">${discovery.data?.reason || t("brain.library.discoveryDescription")}</p>
      </${Snapshot}>
      <section class="brain-investigate"><h2>${t("brain.library.followReasoning")}</h2><a href=${cognitionPath("knowledge")}><strong>${t("brain.library.whatKnows")}</strong><span>${t("brain.library.libraryEvidence")}</span></a><a href=${cognitionPath("observations")}><strong>${t("brain.library.whatBrief")}</strong><span>${t("brain.library.observationsDelivery")}</span></a><a href=${cognitionPath("interest")}><strong>${t("brain.library.whatLearning")}</strong><span>${t("brain.library.reactionsGates")}</span></a></section>
    </aside>
  </div></div>`;
}
