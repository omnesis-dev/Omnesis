// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Discovery status and historical-backfill controls. Knowledge mode reports
// source revision admission and synthesis coverage; legacy mode retains its
// document backlog/timeline. Both show historical coverage; Start and Pause
// change historical admission only.

import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useCallback, useEffect, useState } from "preact/hooks";
import {
  getCognitionBootstrap,
  getCognitionBootstrapBacklog,
  getCognitionBootstrapInventory,
  getCognitionBootstrapTimeline,
  getCognitionBudget,
  getStatus,
  patchAdminConfig,
  startCognitionBootstrap,
} from "../api.js";
import { TimelineHero } from "./cognition-timeline.js";
import { KnowledgeHistoryTimeline } from "./knowledge-history-timeline.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { LoadState, StatCard, fmtRel, fmtTs, useLoader } from "./cognition.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

/** Colour for a lane state, from the portal's semantic tokens. */
export function stateColor(state) {
  switch (state) {
    case "running":
      return "var(--success)";
    case "parked":
      return "var(--danger)";
    case "drained":
    case "holding":
    // Deliberately quiet, on the operator's own instruction — the same tone as
    // the boot hold rather than the fault tone `parked` carries.
    case "waiting":
      return "var(--warning)";
    // Awaiting a decision, not a fault and not progress.
    case "unstarted":
      return "var(--accent)";
    default:
      return "var(--text-secondary)";
  }
}

/** Sentence-case label for a lane state. */
export function stateLabel(state) {
  const names = {
    off: t("brain.diagnostics.discovery.state.off"),
    unstarted: t("brain.diagnostics.discovery.state.unstarted"),
    holding: t("brain.diagnostics.discovery.state.holding"),
    waiting: t("brain.diagnostics.discovery.state.waiting"),
    running: t("brain.diagnostics.discovery.state.running"),
    drained: t("brain.diagnostics.discovery.state.drained"),
    parked: t("brain.diagnostics.discovery.state.parked"),
  };
  return names[state] ?? state;
}

/**
 * Days to work through the backlog, or null when no honest answer exists.
 *
 * A projection only means something for a lane that is actually moving. A
 * parked or switched-off lane has a pace on paper and a throughput of zero, so
 * dividing by that pace would print a confident number directly beneath a
 * banner saying the lane will never move — the exact species of misleading
 * figure this panel exists to remove.
 *
 * The lifetime backstop bounds it too: a lane owing 3,000 documents with only
 * 100 runs left before `maxRuns` parks it will not work through 3,000.
 */
export function etaDays(status, remaining) {
  if (!status || status.state !== "running") return null;
  if (typeof remaining !== "number" || remaining <= 0) return null;
  const perDay = status.settings?.maxRunsPerDay;
  if (typeof perDay !== "number" || perDay <= 0) return null;
  const headroom = status.settings.maxRuns - status.totalEnqueued;
  const reachable = Number.isFinite(headroom)
    ? Math.min(remaining, Math.max(0, headroom))
    : remaining;
  if (reachable <= 0) return null;
  return Math.ceil(reachable / perDay);
}

/** "19 days" / "1 day" / null. */
export function formatEta(days) {
  if (days === null) return null;
  return t("brain.diagnostics.discovery.days", { count: days, value: formatNumber(days) });
}

/** Thousands-separated, or an em dash while a figure is absent. */
export function fmtCount(n) {
  return typeof n === "number" ? formatNumber(n) : "—";
}

/**
 * Whether the backlog figure is currently trustworthy as a denominator.
 *
 * A document that has not been date-scanned carries no extracted dates, so it
 * cannot satisfy the lane's future-date predicate and is invisible to the
 * count. While the scan is still running, previously-invisible documents keep
 * ENTERING the candidate set — so the backlog rises, and a falling number
 * against a non-zero scan queue is not progress. Saying so is the difference
 * between a number and a misleading number.
 */
export function backlogIsSettled(backlog) {
  return !!backlog && backlog.dateScanPending === 0;
}

/**
 * Whether asking again would actually recompute.
 *
 * The gateway caches the scan and serves `staleAfter` with every snapshot, so
 * the button can be honest rather than flipping to t("brain.diagnostics.discovery.counting") and handing
 * back the identical numbers it already had.
 */
export function canRecount(backlog, nowMs = Date.now()) {
  if (!backlog?.staleAfter) return true;
  const at = Date.parse(backlog.staleAfter);
  return Number.isNaN(at) ? true : nowMs >= at;
}

// ── Components ───────────────────────────────────────────────────────
//
// The sections are exported so a render test can drive each one with
// fabricated state — the populated panel is otherwise only reachable on an
// install whose Brain is actually running.

/**
 * The model backend refusing every call.
 *
 * Rendered above the lane state and in the danger tone, because it outranks
 * it: while this is up nothing executes whatever the lane's own state says,
 * and the lane state alone would read as healthy. Names the backend's own
 * error verbatim — an operator diagnosing "no credit" needs the provider's
 * words, not ours.
 */
export function ProviderOutageBanner({ status }) {
  const outage = status?.providerOutage;
  if (!outage) return null;
  return html`
    <div class="cognition-card" style="color:var(--danger);">
      <div class="debug-card-label">${t("brain.diagnostics.discovery.modelBackend")}</div>
      <div class="debug-card-value" style="color:var(--danger);">${t("brain.diagnostics.discovery.failing")}</div>
      <div class="cognition-card-sub" style="margin-top:6px; line-height:1.5;">
        ${t("brain.diagnostics.discovery.outage", { failures: fmtCount(outage.consecutiveFailures), time: fmtRel(outage.openUntil) })}
      </div>
      ${outage.lastError &&
      html`<div class="cognition-card-sub debug-err" style="margin-top:6px; line-height:1.5;">
        ${outage.lastError}
      </div>`}
    </div>
  `;
}

/**
 * What the Brain has spent today, against whatever ceiling is set.
 *
 * Tokens and runs, never money. No inference API the Brain talks to exposes a
 * price, so a figure in currency would be an estimate the gateway could not
 * verify — and an unverifiable number is a poor thing to stand between an
 * operator and a large spend.
 *
 * An install with no ceiling is the case worth designing for: it is the
 * default, it is invisible from the config file, and it is the state in which
 * a backfill wave runs for days. So t("brain.diagnostics.discovery.noCeiling") is stated outright rather
 * than rendered as a blank, and today's own figures are offered as the number
 * to set one from — the operator's own data rather than a guess of ours.
 */
/**
 * Stop or restart the lane.
 *
 * Rendered as the lane's own control rather than buried in the config editor,
 * because stopping a backfill wave is the thing an operator most urgently
 * wants when they notice one running. It writes the same
 * `brain.bootstrap.enabled` key the config editor does — one fact, one place.
 *
 * The copy states the resume semantics, because the question an operator
 * actually has before pressing it is whether stopping costs them the work
 * already done. It does not.
 */
/**
 * Begin the backfill.
 *
 * Selecting a model for the Brain and starting to spend for days working
 * through history are separate decisions. Separating them is the whole point of the `unstarted`
 * state, and this is where the second decision is made.
 *
 * It quantifies the job before asking for it. That is only possible because
 * the backlog count and the measured throughput exist: "3,296 documents, about
 * 3 days" is a decision an operator can actually make, where "start the
 * backfill?" is not. And it says the thing worth knowing first — that adding
 * the rest of your sources before starting produces better conclusions, not
 * merely fewer of them.
 */
export function StartControl({ status, backlog, busy, onStart, disabled = false }) {
  if (!status || status.state !== "unstarted") return null;
  const remaining = backlog?.remaining;
  const days = etaDays({ ...status, state: "running" }, remaining);
  return html`
    <div class="cognition-card" style="color:var(--accent);">
      <div class="debug-card-label">${t("brain.diagnostics.discovery.reviewHistory")}</div>
      <div class="cognition-card-sub" style="margin-top:6px; line-height:1.55;">
        ${typeof remaining === "number"
          ? t(days ? "brain.diagnostics.discovery.historyWorkEta" : "brain.diagnostics.discovery.historyWork", { count: remaining, value: fmtCount(remaining), duration: formatEta(days) })
          : t("brain.diagnostics.discovery.notStartedHelp")}
      </div>
      <div class="cognition-card-sub" style="margin-top:8px; line-height:1.55;">${t("brain.diagnostics.discovery.addSourcesHelp")}</div>
      <div style="margin-top:10px;">
        <button
          class="btn-primary"
          disabled=${busy || disabled}
          title=${disabled
            ? t("brain.diagnostics.discovery.needsBrain")
            : undefined}
          onClick=${onStart}
        >
          ${busy ? t("brain.diagnostics.discovery.starting") : t("brain.diagnostics.discovery.start")}
        </button>
        ${disabled
          ? html`<div class="cognition-card-sub" style="margin-top:6px;">${t("brain.diagnostics.discovery.needsBrain")}</div>`
          : null}
      </div>
    </div>
  `;
}

export function PauseControl({ status, busy, error, onToggle }) {
  // A lane that has never started is offered a start, not a resume — see
  // StartControl. Two controls for the same button would be a puzzle.
  if (!status || status.state === "unstarted") return null;
  const off = status.state === "off";
  return html`
    <div class="cognition-card">
      <div class="debug-card-label">${t("brain.diagnostics.discovery.history")}</div>
      <div style="margin-top:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <button class="btn-secondary" disabled=${busy} onClick=${() => onToggle(off)}>
          ${busy ? t("brain.diagnostics.discovery.saving") : off ? t("brain.diagnostics.discovery.resume") : t("brain.diagnostics.discovery.pause")}
        </button>
        <span class="debug-sub">
          ${off
            ? t("brain.diagnostics.discovery.pausedHelp")
            : t("brain.diagnostics.discovery.pauseHelp")}
        </span>
      </div>
      ${error && html`<div class="debug-err" style="margin-top:8px;">${error}</div>`}
    </div>
  `;
}

/**
 * The cached share of a day's prompt, as a percentage, or null when nothing
 * was read.
 *
 * Worth its own reading because it is the largest cost lever this workload
 * has and the one a flat token count cannot show: a cached prefix is re-read
 * at a fraction of the price of fresh input, so the same token total can cost
 * wildly different amounts depending on this number alone. A prompt change
 * that breaks the cacheable prefix shows up here as a collapse, and nowhere
 * else.
 */
export function cacheHitPercent(breakdown) {
  const rate = breakdown?.cacheHitRate;
  return typeof rate === "number" && Number.isFinite(rate) ? Math.round(rate * 100) : null;
}

export function BudgetSection({ budget }) {
  if (!budget) return null;
  const uncapped = budget.dailyTokens == null && budget.dailyRuns == null;
  return html`
    <section class="brain-discovery-budget">
      <h3 class="cognition-section">${t("brain.diagnostics.discovery.budget")}<span class="cognition-section-sub">${t("brain.diagnostics.discovery.budgetDay", { day: budget.day })}</span>
      </h3>
      ${budget.exhausted &&
      html`<div
        class="cognition-card"
        style="color:var(--warning); margin-bottom:12px;"
      >
        <div class="debug-card-label">${t("brain.diagnostics.discovery.paused")}</div>
        <div class="cognition-card-sub" style="margin-top:6px; line-height:1.5;">
          ${budget.exhausted.reason}
        </div>
      </div>`}
      <div class="cognition-stats">
        <${StatCard}
          label=${t("brain.diagnostics.discovery.tokensToday")}
          value=${budget.dailyTokens == null
            ? fmtCount(budget.usedTokens)
            : `${fmtCount(budget.usedTokens)} / ${fmtCount(budget.dailyTokens)}`}
          sub=${budget.dailyTokens == null ? t("brain.diagnostics.discovery.noCeiling") : "brain.budget.dailyTokens"}
        />
        <${StatCard}
          label=${t("brain.diagnostics.discovery.runsToday")}
          value=${budget.dailyRuns == null
            ? fmtCount(budget.usedRuns)
            : `${fmtCount(budget.usedRuns)} / ${fmtCount(budget.dailyRuns)}`}
          sub=${budget.dailyRuns == null ? t("brain.diagnostics.discovery.noCeiling") : "brain.budget.dailyRuns"}
        />
      </div>
      ${budget.breakdown &&
      budget.breakdown.promptTokens > 0 &&
      html`<details class="brain-diagnostic-help"><summary>${t("brain.diagnostics.discovery.tokenBreakdown")}</summary><div class="brain-diagnostic-table-scroll"><table class="debug-table" style="margin-top:12px;">
          <tbody>
            <tr>
              <td>${t("brain.diagnostics.discovery.freshRead")}</td>
              <td class="num">${fmtCount(budget.breakdown.freshInputTokens)}</td>
              <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.freshHelp")}</td>
            </tr>
            <tr>
              <td>${t("brain.diagnostics.discovery.cacheRead")}</td>
              <td class="num">${fmtCount(budget.breakdown.cacheReadTokens)}</td>
              <td style="color:var(--text-secondary);">
                ${t("brain.diagnostics.discovery.cachedPrefix")}
                ${cacheHitPercent(budget.breakdown) !== null &&
                html` — ${t("brain.diagnostics.discovery.cacheShare", { value: formatNumber(cacheHitPercent(budget.breakdown)) })}`}
              </td>
            </tr>
            <tr>
              <td>${t("brain.diagnostics.discovery.written")}</td>
              <td class="num">${fmtCount(budget.breakdown.completionTokens)}</td>
              <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.outputHelp")}</td>
            </tr>
          </tbody>
        </table></div>
        <p class="debug-sub" style="margin: 8px 0 0;">${t("brain.diagnostics.discovery.ceilingAccounting")}</p></details>`}
      ${uncapped &&
      html`<p class="debug-sub" style="margin: 10px 0 0;">
        ${t("brain.diagnostics.discovery.uncappedHelp")}
      </p>`}
    </section>
  `;
}

export function StateBanner({ status }) {
  const color = stateColor(status.state);
  return html`
    <div class="cognition-card" style=${`color:${color};`}>
      <div class="debug-card-label">${t("brain.diagnostics.discovery.laneState")}</div>
      <div class="debug-card-value" style=${`color:${color};`}>${stateLabel(status.state)}</div>
      <div class="cognition-card-sub" style="margin-top:6px; line-height:1.5;">
        ${status.reason}
      </div>
    </div>
  `;
}

export function BacklogSection({ status, backlog, loading, error, onRefresh }) {
  const settled = backlogIsSettled(backlog);
  const eta = settled ? formatEta(etaDays(status, backlog?.remaining)) : null;
  const recountable = canRecount(backlog);
  return html`
    <section>
      <h3 class="cognition-section">
        ${t("brain.diagnostics.discovery.backlog")}
        ${backlog &&
        html`<span class="cognition-section-sub">${t("brain.diagnostics.discovery.taken", { time: fmtRel(backlog.computedAt) })}</span>`}
      </h3>
      <p class="debug-sub" style="margin: 0 0 12px;">${t("brain.diagnostics.discovery.backlogHelp")}</p>
      ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
      ${loading && !backlog && html`<div class="debug-loading">${t("brain.diagnostics.discovery.counting")}</div>`}
      ${backlog &&
      html`
        <div class="cognition-cards">
          <${StatCard}
            label=${t("brain.diagnostics.discovery.stillOwed")}
            value=${fmtCount(backlog.remaining)}
            sub=${eta
              ? t("brain.diagnostics.discovery.etaPace", { duration: eta, pace: fmtCount(status?.settings?.maxRunsPerDay) })
              : t("brain.diagnostics.discovery.owedHelp")}
          />
          <${StatCard}
            label=${t("brain.diagnostics.discovery.dateScanned")}
            value=${fmtCount(backlog.dateScanned)}
            sub=${backlog.dateScanPending > 0
              ? t("brain.diagnostics.discovery.scanRemaining", { value: fmtCount(backlog.dateScanPending) })
              : t("brain.diagnostics.discovery.scanCaughtUp")}
          />
        </div>
        ${!settled &&
        html`
          <div class="cognition-gate-notice" style="margin-top:14px;">
            <strong>${t("brain.diagnostics.discovery.growing")}</strong> ${t("brain.diagnostics.discovery.scanGrowing", { value: fmtCount(backlog.dateScanPending) })}
          </div>
        `}
      `}
      <div class="cognition-backlog-actions">
        <button
          class="btn-secondary"
          onClick=${onRefresh}
          disabled=${loading || !recountable}
          title=${recountable
            ? t("brain.diagnostics.discovery.runCount")
            : t("brain.diagnostics.discovery.servingSnapshot")}
        >
          ${loading ? t("brain.diagnostics.discovery.counting") : t("brain.diagnostics.discovery.recount")}
        </button>
        ${!recountable &&
        !loading &&
        html`<span class="cognition-section-sub">
          ${t("brain.diagnostics.discovery.recountAvailable", { time: fmtRel(backlog?.staleAfter) })}
        </span>`}
      </div>
    </section>
  `;
}

/**
 * Whether the configured daily cap is above what the lane can actually reach.
 *
 * The drainer works one bootstrap run at a time, so throughput has a ceiling
 * no cap can lift — above it `maxRunsPerDay` is a number that changes nothing.
 * Judged against this install's own measured last-24h figure rather than a
 * constant, because the real ceiling depends on the model, the corpus and
 * whatever else is competing for the drainer.
 *
 * Requires a full day of evidence: a lane that started an hour ago, or that
 * spent the day parked or paused, has a low count for reasons that say nothing
 * about throughput. Only claims the cap is inert when the lane was demonstrably
 * trying — it enqueued its full allowance — and still fell well short.
 */
export function capExceedsThroughput(status) {
  const cap = status?.settings?.maxRunsPerDay;
  const done = status?.completedLast24h;
  if (typeof cap !== "number" || typeof done !== "number") return false;
  if (status.enqueuedToday < cap) return false;
  return done > 0 && cap > done * 1.5;
}

export function PaceSection({ status }) {
  const s = status.settings;
  return html`
    <section>
      <h3 class="cognition-section">${t("brain.diagnostics.discovery.pace")}</h3>
      <table class="debug-table">
        <tbody>
          <tr>
            <td>${t("brain.diagnostics.discovery.enqueuedToday")}</td>
            <td class="num">${fmtCount(status.enqueuedToday)} / ${fmtCount(s.maxRunsPerDay)}</td>
            <td style="color:var(--text-secondary);">
              <code>brain.bootstrap.maxRunsPerDay</code>${t("brain.diagnostics.discovery.paceHelp")}</td>
          </tr>
          ${status.blockedByHigherPriority > 0 &&
          status.runs.pending > 0 &&
          html`<tr>
            <td>${t("brain.diagnostics.discovery.waitingBehind")}</td>
            <td class="num">${fmtCount(status.blockedByHigherPriority)}</td>
            <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.higherPriorityHelp")}</td>
          </tr>`}
          <tr>
            <td>${t("brain.diagnostics.discovery.completedDay")}</td>
            <td class="num">${fmtCount(status.completedLast24h)}</td>
            <td style="color:var(--text-secondary);">
              ${t("brain.diagnostics.discovery.throughput")}
              ${capExceedsThroughput(status) &&
              html`<span class="debug-err">${t("brain.diagnostics.discovery.capHelp")}</span>`}
            </td>
          </tr>
          <tr>
            <td>${t("brain.diagnostics.discovery.enqueuedEver")}</td>
            <td class="num">${fmtCount(status.totalEnqueued)} / ${fmtCount(s.maxRuns)}</td>
            <td style="color:var(--text-secondary);">
              <code>brain.bootstrap.maxRuns</code>${t("brain.diagnostics.discovery.lifetimeHelp")}</td>
          </tr>
          <tr>
            <td>${t("brain.diagnostics.discovery.queuedNow")}</td>
            <td class="num">${fmtCount(status.runs.pending)} / ${fmtCount(s.backlogTarget)}</td>
            <td style="color:var(--text-secondary);">
              <code>brain.bootstrap.backlogTarget</code>${t("brain.diagnostics.discovery.queueHelp")}</td>
          </tr>
          <tr>
            <td>${t("brain.diagnostics.discovery.settled")}</td>
            <td class="num">
              ${fmtCount(status.runs.completed)}${status.runs.failed > 0
                ? html` · <span class="debug-err">${t("brain.diagnostics.discovery.failedCount", { value: fmtCount(status.runs.failed) })}</span>`
                : ""}
            </td>
            <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.failedMarker")}</td>
          </tr>
          <tr>
            <td>${t("brain.diagnostics.discovery.walkOrder")}</td>
            <td>${s.direction}</td>
            <td style="color:var(--text-secondary);">
              <code>brain.bootstrap.direction</code>${t("brain.diagnostics.discovery.walkHelp")}</td>
          </tr>
        </tbody>
      </table>
    </section>
  `;
}

export function BoundarySection({ status }) {
  return html`
    <section>
      <h3 class="cognition-section">${t("brain.diagnostics.discovery.boundary")}</h3>
      <table class="debug-table">
        <tbody>
          <tr>
            <td>${t("brain.diagnostics.discovery.recencyFloor")}</td>
            <td>${fmtTs(status.recencyFloor)}</td>
            <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.recencyHelp")}</td>
          </tr>
          <tr>
            <td>${t("brain.diagnostics.discovery.markedReviewed")}</td>
            <td class="num">${fmtCount(status.processedDocs)}</td>
            <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.markerHelp")}</td>
          </tr>
          ${status.state === "drained" &&
          html`
            <tr>
              <td>${t("brain.diagnostics.discovery.quietDay")}</td>
              <td>${status.drainedDay ?? "—"}</td>
              <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.newDayHelp")}</td>
            </tr>
            <tr>
              <td>${t("brain.diagnostics.discovery.sourceRoster")}</td>
              <td>
                ${status.drainedSourceWatermark === null
                  ? t("brain.diagnostics.discovery.unrecorded")
                  : fmtTs(status.drainedSourceWatermark)}
                → ${fmtTs(status.sourceWatermark)}
              </td>
              <td style="color:var(--text-secondary);">${t("brain.diagnostics.discovery.sourceWakeHelp")}</td>
            </tr>
          `}
        </tbody>
      </table>
    </section>
  `;
}

/** Knowledge admission and coverage are different units from legacy datum runs. */
export function KnowledgeInventoryMilestones({ inventory = [], heading = true }) {
  return html`<section>
    ${heading && html`<h3 class="cognition-section">${t("brain.diagnostics.discovery.initialMilestones")}</h3>`}
    <p class="debug-sub">${t("brain.diagnostics.discovery.inventoryHelp")}</p>
    ${inventory.length
      ? html`<div class="portal-table-wrap brain-inventory-scroll" role="region" aria-label=${t("brain.diagnostics.discovery.importMilestones")} tabindex="0">
          <table class="debug-table">
            <thead>
              <tr>
                <th>${t("brain.diagnostics.discovery.sourceImport")}</th>
                <th>${t("brain.diagnostics.discovery.importState")}</th>
                <th>${t("brain.diagnostics.discovery.receipt")}</th>
                <th>${t("brain.diagnostics.discovery.windowPhase")}</th>
                <th>${t("brain.diagnostics.discovery.observed")}</th>
                <th>${t("brain.diagnostics.discovery.considered")}</th>
                <th>${t("brain.diagnostics.discovery.gated")}</th>
                <th>${t("brain.diagnostics.discovery.deferred")}</th>
                <th>${t("brain.diagnostics.discovery.failed")}</th>
                <th>${t("brain.diagnostics.discovery.unconsidered")}</th>
                <th>${t("brain.diagnostics.discovery.pendingWork")}</th>
                <th>${t("brain.diagnostics.discovery.sourceDates")}</th>
              </tr>
            </thead>
            <tbody>
              ${inventory.map(
                (row) =>
                  html`<tr key=${row.inventoryId + row.window + row.phase}>
                    <td>${row.sourceId}<br />${row.inventoryId}</td>
                    <td>${row.importState}</td>
                    <td>
                      ${row.firstReceivedAt == null
                        ? "—"
                        : `${formatDate(row.firstReceivedAt, { year: "numeric", month: "numeric", day: "numeric" })}, ${formatTime(row.firstReceivedAt, { hour: "numeric", minute: "numeric", second: "numeric" })}`}
                    </td>
                    <td>${row.window} / ${row.phase}</td>
                    <td>${fmtCount(row.observed)}</td>
                    <td>${fmtCount(row.considered)}</td>
                    <td>${fmtCount(row.gated)}</td>
                    <td>${fmtCount(row.deferred)}</td>
                    <td>${fmtCount(row.failed)}</td>
                    <td>${fmtCount(row.unconsidered)}</td>
                    <td>${fmtCount(row.pending)}</td>
                    <td>${row.earliestSourceDate ?? "—"} – ${row.latestSourceDate ?? "—"}</td>
                  </tr>`,
              )}
            </tbody>
          </table>
        </div>`
      : html`<p>${t("brain.diagnostics.discovery.noImports")}</p>`}
  </section>`;
}

export function KnowledgeBootstrapPanel({
  inventoryState,
  timeline,
  timelineLoading,
  timelineError,
  onRefreshTimeline,
  timelinePhase,
  onTimelinePhaseChange,
  status,
  budget,
  blockedGate,
  error,
  starting,
  pausing,
  pauseError,
  onStart,
  onToggle,
}) {
  const admission = status.admission;
  const inventory = status.inventory ?? inventoryState?.data?.inventory;
  return html`<div class="brain-discovery">
    ${blockedGate && html`<p class="brain-discovery-stored">${t("brain.diagnostics.discovery.storedMilestones")}</p>`}
    ${error && html`<div class="debug-error" role="alert">${error}</div>`}
    ${pauseError && status.state === "unstarted" && html`<div class="debug-error" role="alert">${pauseError}</div>`}
    <div class="brain-discovery-top">
      <section class="brain-discovery-control" aria-label=${t("brain.diagnostics.discovery.controls")}>
        <${ProviderOutageBanner} status=${status} />
        <${StateBanner} status=${status} />
        <${StartControl} status=${status} busy=${starting} onStart=${onStart} disabled=${!!blockedGate} />
        <${PauseControl} status=${status} busy=${pausing} error=${pauseError} onToggle=${onToggle} />
        <p class="brain-discovery-links"><a href="/portal/debug/brain/maintenance">${t("brain.diagnostics.discovery.inspectMaintenance")}</a><a href="/portal/debug/brain/knowledge">${t("brain.diagnostics.discovery.openLibrary")}</a></p>
      </section>
      <${BudgetSection} budget=${budget} />
    </div>
    <${KnowledgeHistoryTimeline} timeline=${timeline} loading=${timelineLoading} error=${timelineError} onRefresh=${onRefreshTimeline} phase=${timelinePhase} onPhaseChange=${onTimelinePhaseChange} />
    <section class="brain-discovery-admission" aria-label=${t("brain.diagnostics.discovery.admissions")}>
      <div class="brain-diagnostic-section-heading"><h2>${t("brain.diagnostics.discovery.admissions")}</h2><p>${t("brain.diagnostics.discovery.admissionHelp")}</p></div>
      <dl class="brain-admission-counts">${[[t("brain.diagnostics.discovery.admittedToday"), admission.today], [t("brain.diagnostics.discovery.admittedOverall"), admission.total], [t("brain.diagnostics.discovery.waiting"), admission.pending], [t("brain.diagnostics.discovery.batched"), admission.batched], [t("brain.diagnostics.discovery.settledItems"), admission.completed]].map(([label, value]) => html`<div><dt>${label}</dt><dd>${fmtCount(value)}</dd></div>`)}</dl>
    </section>
    <section class="brain-diagnostic-help" aria-label=${t("brain.diagnostics.discovery.scope")}><h2>${t("brain.diagnostics.discovery.scope")}</h2><p>${t("brain.diagnostics.discovery.scopeHelp")}</p>
      ${status.horizon && html`<p>${t("brain.diagnostics.discovery.horizon", { date: formatDate(status.horizon.notBefore, { year: "numeric", month: "numeric", day: "numeric" }) })}</p>`}
      ${status.excludedSources?.length > 0 && html`<p>${t("brain.diagnostics.discovery.excludedSources", { sources: status.excludedSources.join(", ") })}</p>`}
      <p>${t("brain.diagnostics.discovery.coverageHelp")}</p>
    </section>
    <div class="brain-discovery-diagnostics">
      <section class="brain-diagnostic-section" aria-label=${t("brain.diagnostics.discovery.sourceDiagnostics")}>
        <header class="brain-diagnostic-section-heading"><h2>${t("brain.diagnostics.discovery.sourceDiagnostics")}</h2>${inventory && html`<span>${t("brain.diagnostics.discovery.milestones", { count: inventory.length, value: formatNumber(inventory.length) })}</span>`}</header>
        ${inventoryState && html`<${LoadState} loading=${!inventory && !inventoryState.error} error=${inventoryState.error} onRetry=${inventoryState.reload} />`}
        ${inventory && html`<${KnowledgeInventoryMilestones} inventory=${inventory} heading=${false} />`}
      </section>
      <section class="brain-diagnostic-section" aria-label=${t("brain.diagnostics.discovery.coverageMilestones")}>
        <header class="brain-diagnostic-section-heading"><h2>${t("brain.diagnostics.discovery.coverageMilestones")}</h2><span>${t("brain.diagnostics.discovery.outcomes", { count: (status.revisionCoverage ?? []).length, value: formatNumber((status.revisionCoverage ?? []).length) })}</span></header>
        ${(status.revisionCoverage ?? []).length === 0 ? html`<p class="debug-empty">${t("brain.diagnostics.discovery.noCoverage")}</p>` : html`<div class="brain-diagnostic-table-scroll"><table class="debug-table"><thead><tr><th>${t("brain.diagnostics.discovery.phase")}</th><th>${t("brain.diagnostics.discovery.outcome")}</th><th class="num">${t("brain.diagnostics.discovery.revisions")}</th></tr></thead><tbody>${status.revisionCoverage.map((row) => html`<tr key=${row.phase + row.status}><td>${row.phase}</td><td>${row.status}</td><td class="num">${fmtCount(row.count)}</td></tr>`)}</tbody></table></div>`}
        <p class="debug-sub">${t("brain.diagnostics.discovery.conversionCursors", { value: fmtCount(status.conversion?.length ?? 0) })}</p>
      </section>
    </div>
  </div>`;
}

export function BootstrapTab() {
  const [gate, setGate] = useState(null);
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState(null);
  const [backlog, setBacklog] = useState(null);
  const [backlogError, setBacklogError] = useState(null);
  const [backlogLoading, setBacklogLoading] = useState(true);
  const [budget, setBudget] = useState(null);
  const [pausing, setPausing] = useState(false);
  const [pauseError, setPauseError] = useState(null);
  const [timelinePhase, setTimelinePhase] = useState("interpretation");
  const [starting, setStarting] = useState(false);

  // The feature gate, so a disabled Brain gets its notice rather than its
  // errors. Repolled with the status cadence so the banner tracks a model
  // assigned or removed mid-session.
  const loadGate = useCallback(() => {
    getStatus()
      .then((s) => setGate(s?.brain ?? null))
      .catch(() => {
        /* the status route failing is its own error, surfaced by the page */
      });
  }, []);
  useEffect(() => {
    loadGate();
  }, [loadGate]);
  useVisiblePoll(loadGate, 60_000);

  // The cheap half. `useVisiblePoll` stops the timer while the tab is hidden
  // and fires on return, so coming back to the page does not show a snapshot
  // up to a tick old.
  const loadStatus = useCallback(
    () =>
      getCognitionBootstrap()
        .then((s) => {
          setStatus(s);
          setStatusError(null);
        })
        .catch((err) => setStatusError(err?.message ?? String(err))),
    [],
  );
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);
  useVisiblePoll(loadStatus, 15_000);

  // Spend moves only when a run settles, so it shares the status cadence
  // rather than paying for a poll of its own. A failure here leaves the
  // section unrendered instead of replacing the panel: the lane's own state
  // is still worth reading when the budget read is what broke.
  const loadBudget = useCallback(
    () =>
      getCognitionBudget()
        .then(setBudget)
        .catch(() => {
          /* budget is supplementary — the panel stands without it */
        }),
    [],
  );
  useEffect(() => {
    void loadBudget();
  }, [loadBudget]);
  useVisiblePoll(loadBudget, 15_000);

  // The gateway serves its cached snapshot or shares a single in-flight scan.
  // Asking for the snapshot directly saves a second round trip on a cold visit.
  const scope = [status !== null, status?.mode, status?.excludedSources, status?.horizon?.horizonMs];
  const {
    data: timeline, loading: fetchingTimeline, error: timelineError, reload: loadTimeline,
  } = useLoader(() => status ? getCognitionBootstrapTimeline() : null, scope);

  const timelineLoading = fetchingTimeline || (!timeline && !timelineError);

  // Older gateways include the inventory inline. On current gateways, keep
  // the corpus scan independent of the controls and the monthly timeline.
  const needsInventory = status?.mode === "knowledge" && !status.inventory;
  const inventoryState = useLoader(
    () => needsInventory ? getCognitionBootstrapInventory() : null,
    [...scope, needsInventory, status?.recentWindowMs],
  );
  useVisiblePoll(inventoryState.reload, 60_000, { enabled: needsInventory });

  const beginBackfill = useCallback(async () => {
    setStarting(true);
    try {
      await startCognitionBootstrap();
      await loadStatus();
    } catch (err) {
      setPauseError(err?.message ?? String(err));
    } finally {
      setStarting(false);
    }
  }, [loadStatus]);

  /**
   * Stop or restart the lane.
   *
   * Writes `brain.bootstrap.enabled` rather than introducing a second kind of
   * paused state. The lane already reports `off` for a disabled lane and
   * resumes exactly where it stopped when re-enabled — the processed marker is
   * set once and never cleared, so nothing is re-bought and nothing is lost.
   * A parallel "paused" flag would be a second source of truth for the same
   * fact.
   */
  const togglePaused = useCallback(
    async (nextEnabled) => {
      setPausing(true);
      setPauseError(null);
      try {
        await patchAdminConfig({ brain: { bootstrap: { enabled: nextEnabled } } });
        await loadStatus();
      } catch (err) {
        setPauseError(err?.message ?? String(err));
      } finally {
        setPausing(false);
      }
    },
    [loadStatus],
  );

  // The expensive half. The first load asks only for what the gateway already
  // holds, so opening this panel is never itself what pays for a corpus scan;
  // an empty cache or an explicit recount is.
  const loadBacklog = useCallback((force) => {
    let cancelled = false;
    setBacklogLoading(true);
    const first = force
      ? getCognitionBootstrapBacklog()
      : getCognitionBootstrapBacklog({ cached: 1 });
    const done = first
      .then((b) => (b?.pending ? getCognitionBootstrapBacklog() : b))
      .then((b) => {
        if (cancelled) return;
        setBacklog(b?.pending ? null : b);
        setBacklogError(null);
      })
      .catch((err) => {
        if (!cancelled) setBacklogError(err?.message ?? String(err));
      })
      .finally(() => {
        if (!cancelled) setBacklogLoading(false);
      });
    done.cancel = () => {
      cancelled = true;
    };
    return done;
  }, []);

  useEffect(() => {
    if (!status || status.mode === "knowledge") return;
    const run = loadBacklog(false);
    return () => run.cancel?.();
  }, [loadBacklog, status !== null, status?.mode]);

  // A disabled Brain hides no history: the lane status, backlog snapshot and
  // timeline below all serve from stored state, so the panel renders them
  // beneath the same "not running" notice the other Cognition sections show.
  // Only an empty store (no status yet and nothing to show) keeps the
  // notice standing alone.
  const blockedGate = gate && gate.active === false ? gate : null;
  if (!status) {
    return html`<div>
      ${blockedGate
        ? html`<div class="cognition-gate-notice">
            <strong>${t("brain.diagnostics.discovery.inactive")}</strong>
            ${blockedGate.reason ?? t("brain.diagnostics.discovery.inactiveFallback")}
          </div>`
        : null}
      ${statusError
        ? html`<div class="debug-error">⚠️ ${statusError}</div>`
        : blockedGate
          ? html`<p role="status">${t("brain.diagnostics.discovery.unavailableInactive")}</p>`
          : html`<${Loading} label=${t("brain.diagnostics.discovery.loading")} />`}
    </div>`;
  }

  if (status.mode === "knowledge")
    return html`<${KnowledgeBootstrapPanel}
      inventoryState=${needsInventory ? inventoryState : null}
      timeline=${timeline}
      timelineLoading=${timelineLoading}
      timelineError=${timelineError}
      onRefreshTimeline=${loadTimeline}
      timelinePhase=${timelinePhase}
      onTimelinePhaseChange=${setTimelinePhase}
      status=${status}
      budget=${budget}
      blockedGate=${blockedGate}
      error=${statusError}
      starting=${starting}
      pausing=${pausing}
      pauseError=${pauseError}
      onStart=${beginBackfill}
      onToggle=${togglePaused}
    />`;

  return html`
    <div class="brain-discovery brain-discovery-legacy">
      ${blockedGate
        ? html`<div class="cognition-gate-notice">
            <strong>${t("brain.diagnostics.discovery.inactive")}</strong>
            ${blockedGate.reason ?? t("brain.diagnostics.discovery.legacyStored")}
          </div>`
        : null}
      <p class="debug-sub" style="margin: 0 0 16px;">${t("brain.diagnostics.discovery.legacyHelp")}</p>
      ${
        // A transient failure on the poll must not blank a populated panel: the
        // numbers on screen are still the last thing the gateway said, and are
        // more use than an empty page.
        statusError && html`<div class="debug-error">⚠️ ${statusError}</div>`
      }
      <div class="cognition-cards" style="margin-bottom:20px;">
        <${ProviderOutageBanner} status=${status} />
        <${StateBanner} status=${status} />
        <${StartControl}
          status=${status}
          backlog=${backlog}
          busy=${starting}
          onStart=${beginBackfill}
          disabled=${blockedGate !== null}
        />
        <${PauseControl}
          status=${status}
          busy=${pausing}
          error=${pauseError}
          onToggle=${togglePaused}
        />
      </div>
      <${TimelineHero}
        timeline=${timeline}
        status=${status}
        loading=${timelineLoading}
        error=${timelineError}
      />
      <${BacklogSection}
        status=${status}
        backlog=${backlog}
        loading=${backlogLoading}
        error=${backlogError}
        onRefresh=${() => loadBacklog(true)}
      />
      <${BudgetSection} budget=${budget} />
      <section class="brain-diagnostic-section" aria-label=${t("brain.diagnostics.discovery.paceWake")}><h2>${t("brain.diagnostics.discovery.paceWake")}</h2>
        <${PaceSection} status=${status} /><${BoundarySection} status=${status} />
      </section>
    </div>
  `;
}
