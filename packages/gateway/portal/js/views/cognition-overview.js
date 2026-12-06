// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { getCognitionBudget, getKnowledgeStatus, getCognitionBootstrap } from "../api.js";
import { useLoader, useAutoReload, useBrainGate, cognitionPath, fmtRel, fmtTs, runDisplayStatus } from "./cognition.js";
import { summarizeMaintenance } from "./knowledge-maintenance-model.js";
import { stateLabel } from "./cognition-bootstrap.js";

/** Unknown or stale telemetry must never imply an idle, healthy engine. */
export function brainActivity(pulse, gate) {
  if (gate?.active === false) return { label: "Inactive", tone: "quiet", description: gate.reason || "Background processing is stopped. Stored history remains available." };
  if (pulse.error) return { label: "Connection interrupted", tone: "warning", description: "Live activity could not be refreshed. Displayed records may be out of date." };
  if (!pulse.ready || !gate) return { label: "Checking status", tone: "quiet", description: "Waiting for the gateway’s live Brain state." };
  if (pulse.running.length) return { label: "Processing", tone: "live", description: `${pulse.running.length} ${pulse.running.length === 1 ? "run is" : "runs are"} active.` };
  if (pulse.bufferedWakeCount) return { label: "Evidence waiting", tone: "quiet", description: `${pulse.bufferedWakeCount} accepted wakes are waiting to be admitted.` };
  if (pulse.queuedCount) return { label: "Work queued", tone: "quiet", description: `${pulse.queuedCount} runs are waiting. Inspect Discovery for budget and admission limits.` };
  return { label: "Idle", tone: "quiet", description: "No runs are active or ready to start. Scheduled work and new evidence can wake the Brain." };
}

export function BrainStatus({ pulse }) {
  const { gate, brainGate } = useBrainGate();
  const activity = brainActivity(pulse, gate.error ? null : brainGate);
  const description = gate.error ? "Gateway status could not be loaded." : activity.description;
  return html`<div class="brain-header-status" role="status" aria-label="Live Brain status" title=${description}>
    <span class=${`brain-state brain-state--${activity.tone}`}><span aria-hidden="true"></span>${gate.error ? "Status unavailable" : activity.label}</span>
    <span class="brain-header-status-description">${description}</span>
    ${brainGate?.active === false && html`<a href="/portal/settings/models">Model settings</a>`}
  </div>`;
}

export function OverviewRunList({ runs, empty, scheduled = false }) {
  return runs.length ? html`<ul class="brain-activity-list">${runs.map((run) => html`<li key=${run.id}>
    <a href=${cognitionPath("runs", run.id)}><span class="brain-activity-main"><strong>${(run.kind || "Agent run").replaceAll("_", " ").replaceAll("-", " ")}</strong><span>${runDisplayStatus(run)}</span></span>
      <span class="brain-activity-meta">${run.trigger?.prompt || run.trigger?.type?.replaceAll("-", " ") || "Inspect trigger and decisions"}</span>
      <time title=${fmtTs(scheduled ? run.nextAttemptAt : run.completedAt || run.lastAttemptAt)}>${fmtRel(scheduled ? run.nextAttemptAt : run.completedAt || run.lastAttemptAt)}</time></a>
  </li>`)}</ul>` : html`<p class="brain-empty">${empty}</p>`;
}

function Snapshot({ title, state, children, href, link }) {
  return html`<section class="brain-snapshot"><div class="brain-panel-heading"><h2>${title}</h2><a href=${href}>${link}</a></div>
    ${state.error ? html`<div class="brain-read-error" role="alert"><p>Could not load ${title.toLowerCase()}. ${state.error}</p><button class="kn-button" onClick=${state.reload}>Retry</button></div>` : state.loading ? html`<p class="brain-empty" role="status">Loading ${title.toLowerCase()}…</p>` : children}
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
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>Activity now</h2><p>Active runs and work waiting for its next turn.</p></div><a href=${cognitionPath("runs")}>Inspect runs</a></div>
        <dl class="brain-work-counts"><div><dt>Running</dt><dd>${liveKnown ? pulse.running.length : "—"}</dd></div><div><dt>Ready to run</dt><dd>${liveKnown ? pulse.queuedCount : "—"}</dd></div><div><dt>Scheduled</dt><dd>${liveKnown ? pulse.upcomingCount : "—"}</dd></div><div><dt>Failed · 24h</dt><dd class=${liveKnown && pulse.failed24hCount ? "brain-warning" : ""}>${liveKnown ? pulse.failed24hCount : "—"}</dd></div></dl>
        ${liveKnown && pulse.bufferedWakeCount > 0 && html`<p class="brain-panel-note">${pulse.bufferedWakeCount} accepted wakes waiting for admission.</p>`}
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.running} empty="No runs are executing right now." />` : html`<p class="brain-empty">${pulse.error ? "Live activity is unavailable. The connection will be checked again automatically." : "Loading live activity…"}</p>`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>Coming up</h2><p>Follow-ups and checks scheduled by the Brain.</p></div><a href=${cognitionPath("runs")}>Browse runs</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.upcoming} scheduled=${true} empty="No upcoming runs in the live snapshot." />` : html`<p class="brain-empty">Scheduled work is unavailable until live activity loads.</p>`}
      </section>
      <section class="brain-panel"><div class="brain-panel-heading"><div><h2>Recent outcomes</h2><p>Open a run to see what it decided and why.</p></div><a href=${cognitionPath("runs")}>Run history</a></div>
        ${liveKnown ? html`<${OverviewRunList} runs=${pulse.recentSettled} empty="No recently settled runs in the live snapshot." />` : html`<p class="brain-empty">Recent outcomes are unavailable until live activity loads.</p>`}
      </section>
    </div>
    <aside class="brain-overview-aside" aria-label="Brain state and investigation">
      <${Snapshot} title="Knowledge upkeep" state=${knowledge} href=${cognitionPath("maintenance")} link="Inspect queue">
        <dl class="brain-state-facts"><div><dt>Inputs waiting</dt><dd>${work.waiting}</dd></div><div><dt>Assigned to batches</dt><dd>${work.assigned}</dd></div><div><dt>Dependency updates</dt><dd>${work.cascades}</dd></div></dl>
        <p class="brain-panel-note">Evidence changes, scheduled reviews, and discovery feed maintenance.</p>
      </${Snapshot}>
      <${Snapshot} title="Today’s budget" state=${budget} href=${cognitionPath("bootstrap")} link="Inspect limits">
        ${limits && html`<dl class="brain-state-facts"><div><dt>Tokens used</dt><dd>${limits.usedTokens?.toLocaleString() ?? "—"}${limits.dailyTokens != null ? ` / ${limits.dailyTokens.toLocaleString()}` : " · uncapped"}</dd></div><div><dt>Runs used</dt><dd>${limits.usedRuns?.toLocaleString() ?? "—"}${limits.dailyRuns != null ? ` / ${limits.dailyRuns.toLocaleString()}` : " · uncapped"}</dd></div></dl><p class=${`brain-panel-note${limits.exhausted ? " brain-warning" : ""}`}>${limits.exhausted?.reason || `Shared Brain budget · ${limits.day}`}</p>`}
      </${Snapshot}>
      <${Snapshot} title="Historical discovery" state=${discovery} href=${cognitionPath("bootstrap")} link="Inspect discovery">
        <p class="brain-discovery-state">${stateLabel(discovery.data?.state ?? "Unknown")}</p><p class="brain-panel-note">${discovery.data?.reason || "Historical admission has its own pace and limits. Inspect discovery for coverage and controls."}</p>
      </${Snapshot}>
      <section class="brain-investigate"><h2>Follow the reasoning</h2><a href=${cognitionPath("knowledge")}><strong>What does the Brain know?</strong><span>Library, claims, and source evidence</span></a><a href=${cognitionPath("observations")}><strong>What reached the morning brief?</strong><span>Observations, scores, and delivery state</span></a><a href=${cognitionPath("interest")}><strong>What is it learning from me?</strong><span>Reactions, interests, and suggestion gates</span></a></section>
    </aside>
  </div>`;
}
