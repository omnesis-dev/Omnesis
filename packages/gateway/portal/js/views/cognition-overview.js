// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { getCognitionBudget, getKnowledgeStatus, getCognitionBootstrap } from "../api.js";
import { useLoader, useAutoReload, useBrainGate, cognitionPath, fmtRel, fmtTs, runDisplayStatus } from "./cognition.js";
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

export function OverviewRunList({ runs, empty, scheduled = false }) {
  return runs.length ? html`<ul class="brain-activity-list">${runs.map((run) => html`<li key=${run.id}>
    <a href=${cognitionPath("runs", run.id)}><span class="brain-activity-main"><strong>${(run.kind || t("brain.library.agentRun")).replaceAll("_", " ").replaceAll("-", " ")}</strong><span>${t(`brain.library.runStatus.${runDisplayStatus(run)}`)}</span></span>
      <span class="brain-activity-meta">${run.trigger?.prompt || run.trigger?.type?.replaceAll("-", " ") || t("brain.library.inspectTrigger")}</span>
      <time title=${fmtTs(scheduled ? run.nextAttemptAt : run.completedAt || run.lastAttemptAt)}>${fmtRel(scheduled ? run.nextAttemptAt : run.completedAt || run.lastAttemptAt)}</time></a>
  </li>`)}</ul>` : html`<p class="brain-empty">${empty}</p>`;
}

function Snapshot({ title, state, children, href, link }) {
  return html`<section class="brain-snapshot"><div class="brain-panel-heading"><h2>${title}</h2><a href=${href}>${link}</a></div>
    ${state.error ? html`<div class="brain-read-error" role="alert"><p>${t("brain.library.snapshotError", { section: title.toLowerCase(), error: state.error })}</p><button class="kn-button" onClick=${state.reload}>${t("brain.library.retry")}</button></div>` : state.loading ? html`<${Loading} variant="compact" label=${t("brain.library.snapshotLoading", { section: title.toLowerCase() })} />` : children}
  </section>`;
}

export function BrainOverview({ pulse }) {
  const budget = useLoader(getCognitionBudget, []);
  const knowledge = useLoader(getKnowledgeStatus, []);
  const discovery = useLoader(getCognitionBootstrap, []);
  useAutoReload(budget.reload, 60_000);
  useAutoReload(knowledge.reload, 60_000);
  useAutoReload(discovery.reload, 60_000);
  const work = summarizeMaintenance(knowledge.data);
  const limits = budget.data;
  const liveKnown = pulse.ready && !pulse.error;
  return html`<div class="brain-overview">
    <div class="brain-overview-main">
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.activityNow")}</h2><p>${t("brain.library.activityDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.inspectRuns")}</a></div>
        <dl class="brain-work-counts"><div><dt>${t("brain.library.running")}</dt><dd>${liveKnown ? formatNumber(pulse.running.length) : "—"}</dd></div><div><dt>${t("brain.library.readyToRun")}</dt><dd>${liveKnown ? formatNumber(pulse.queuedCount) : "—"}</dd></div><div><dt>${t("brain.library.scheduled")}</dt><dd>${liveKnown ? formatNumber(pulse.upcomingCount) : "—"}</dd></div><div><dt>${t("brain.library.failed24h")}</dt><dd class=${liveKnown && pulse.failed24hCount ? "brain-warning" : ""}>${liveKnown ? formatNumber(pulse.failed24hCount) : "—"}</dd></div></dl>
        ${liveKnown && pulse.bufferedWakeCount > 0 && html`<p class="brain-panel-note">${t("brain.library.wakesWaiting", { count: pulse.bufferedWakeCount, value: formatNumber(pulse.bufferedWakeCount) })}</p>`}
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.running} empty=${t("brain.library.noExecutingRuns")} />` : pulse.error ? html`<p class="brain-empty">${t("brain.library.activityUnavailable")}</p>` : html`<${Loading} variant="compact" label=${t("brain.library.activityLoading")} />`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.comingUp")}</h2><p>${t("brain.library.comingUpDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.browseRuns")}</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.upcoming} scheduled=${true} empty=${t("brain.library.noUpcoming")} />` : html`<p class="brain-empty">${t("brain.library.upcomingUnavailable")}</p>`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>${t("brain.library.recentOutcomes")}</h2><p>${t("brain.library.recentDescription")}</p></div><a href=${cognitionPath("runs")}>${t("brain.library.runHistory")}</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.recentSettled} empty=${t("brain.library.noRecent")} />` : html`<p class="brain-empty">${t("brain.library.recentUnavailable")}</p>`}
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
  </div>`;
}
