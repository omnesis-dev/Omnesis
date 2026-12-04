// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Discovery status and historical-backfill controls. Knowledge mode reports
// source revision admission and synthesis coverage; legacy mode retains its
// document backlog/timeline. Both show historical coverage; Start and Pause
// change historical admission only.

import { html } from "htm/preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import {
  getCognitionBootstrap,
  getCognitionBootstrapBacklog,
  getCognitionBootstrapTimeline,
  getCognitionBudget,
  getStatus,
  patchAdminConfig,
  startCognitionBootstrap,
} from "../api.js";
import { TimelineHero } from "./cognition-timeline.js";
import { KnowledgeHistoryTimeline } from "./knowledge-history-timeline.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { StatCard, fmtRel, fmtTs } from "./cognition.js";
import { t, tRich } from "../lib/i18n.js";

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
  const keys = {
    off: "debug.boot.stateOff",
    unstarted: "debug.boot.stateUnstarted",
    holding: "debug.boot.stateHolding",
    waiting: "debug.boot.stateWaiting",
    running: "debug.boot.stateRunning",
    drained: "debug.boot.stateDrained",
    parked: "debug.boot.stateParked",
  };
  return keys[state] ? t(keys[state]) : state;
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
  return t("debug.boot.etaDays", { days: days.toLocaleString(), noun: t(days === 1 ? "debug.boot.daySingular" : "debug.boot.dayPlural") });
}

/** Thousands-separated, or an em dash while a figure is absent. */
export function fmtCount(n) {
  return typeof n === "number" ? n.toLocaleString() : "—";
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
 * the button can be honest rather than flipping to "Counting…" and handing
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
    <div class="cognition-card" style="border-left: 3px solid var(--danger);">
      <div class="debug-card-label">${t("debug.boot.outageLabel")}</div>
      <div class="debug-card-value" style="color:var(--danger);">${t("debug.boot.outageValue")}</div>
      <div class="cognition-card-sub" style="margin-top:6px; line-height:1.5;">
        ${t("debug.boot.outageDesc", { count: outage.consecutiveFailures, when: fmtRel(outage.openUntil) })}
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
 * a backfill wave runs for days. So "no ceiling" is stated outright rather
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
 * Assigning a background-agent model is a capability choice — which model does
 * the Brain use — and starting to spend for days working through history is a
 * different decision. Separating them is the whole point of the `unstarted`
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
    <div class="cognition-card" style="border-left: 3px solid var(--accent);">
      <div class="debug-card-label">${t("debug.boot.startCardLabel")}</div>
      <div class="cognition-card-sub" style="margin-top:6px; line-height:1.55;">
        ${typeof remaining === "number"
          ? tRich("debug.boot.startRemaining", {
              count: html`<strong>${fmtCount(remaining)}</strong>`,
              eta: days ? t("debug.boot.startEtaSuffix", { eta: formatEta(days) }) : "",
            })
          : t("debug.boot.startNotStartedYet")}
      </div>
      <div class="cognition-card-sub" style="margin-top:8px; line-height:1.55;">
        ${t("debug.boot.startAdvice")}
      </div>
      <div style="margin-top:10px;">
        <button
          class="btn-primary"
          disabled=${busy || disabled}
          title=${disabled
            ? t("debug.boot.startDisabledTitle")
            : undefined}
          onClick=${onStart}
        >
          ${busy ? t("debug.boot.startingBtn") : t("debug.boot.startBtn")}
        </button>
        ${disabled
          ? html`<div class="cognition-card-sub" style="margin-top:6px;">${t("debug.boot.startNeedsBrain")}</div>`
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
      <div class="debug-card-label">${t("debug.boot.pauseCardLabel")}</div>
      <div style="margin-top:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <button class="btn-secondary" disabled=${busy} onClick=${() => onToggle(off)}>
          ${busy ? t("debug.boot.savingBtn") : off ? t("debug.boot.resumeBtn") : t("debug.boot.pauseBtn")}
        </button>
        <span class="debug-sub">
          ${off
            ? t("debug.boot.pausedDesc")
            : t("debug.boot.runningDesc")}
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
    <section>
      <h3 class="cognition-section">
        ${t("debug.boot.budgetHeading")}
        <span class="cognition-section-sub">${t("debug.boot.budgetTodaySub", { day: budget.day })}</span>
      </h3>
      ${budget.exhausted &&
      html`<div
        class="cognition-card"
        style="border-left: 3px solid var(--warning); margin-bottom:12px;"
      >
        <div class="debug-card-label">${t("debug.boot.budgetPaused")}</div>
        <div class="cognition-card-sub" style="margin-top:6px; line-height:1.5;">
          ${budget.exhausted.reason}
        </div>
      </div>`}
      <div class="cognition-stats">
        <${StatCard}
          label=${t("debug.boot.tokensToday")}
          value=${budget.dailyTokens == null
            ? fmtCount(budget.usedTokens)
            : `${fmtCount(budget.usedTokens)} / ${fmtCount(budget.dailyTokens)}`}
          sub=${budget.dailyTokens == null ? t("debug.boot.noCeiling") : "brain.budget.dailyTokens"}
        />
        <${StatCard}
          label=${t("debug.boot.runsToday")}
          value=${budget.dailyRuns == null
            ? fmtCount(budget.usedRuns)
            : `${fmtCount(budget.usedRuns)} / ${fmtCount(budget.dailyRuns)}`}
          sub=${budget.dailyRuns == null ? t("debug.boot.noCeiling") : "brain.budget.dailyRuns"}
        />
      </div>
      ${budget.breakdown &&
      budget.breakdown.promptTokens > 0 &&
      html`<table class="debug-table" style="margin-top:12px;">
          <tbody>
            <tr>
              <td>${t("debug.boot.readFirstTime")}</td>
              <td class="num">${fmtCount(budget.breakdown.freshInputTokens)}</td>
              <td style="color:var(--text-secondary);">${t("debug.boot.freshInputNote")}</td>
            </tr>
            <tr>
              <td>${t("debug.boot.rereadCache")}</td>
              <td class="num">${fmtCount(budget.breakdown.cacheReadTokens)}</td>
              <td style="color:var(--text-secondary);">
                ${t("debug.boot.cacheNote")}
                ${cacheHitPercent(budget.breakdown) !== null &&
                tRich("debug.boot.cachePctSuffix", { pct: html`<strong>${cacheHitPercent(budget.breakdown)}%</strong>` })}
              </td>
            </tr>
            <tr>
              <td>${t("debug.boot.written")}</td>
              <td class="num">${fmtCount(budget.breakdown.completionTokens)}</td>
              <td style="color:var(--text-secondary);">
                ${t("debug.boot.writtenNote")}
              </td>
            </tr>
          </tbody>
        </table>
        <p class="debug-sub" style="margin: 8px 0 0;">
          ${t("debug.boot.breakdownNote")}
        </p>`}
      ${uncapped &&
      html`<p class="debug-sub" style="margin: 10px 0 0;">
        ${tRich("debug.boot.uncappedNote", { key: html`<code>brain.budget.dailyTokens</code>` })}
      </p>`}
    </section>
  `;
}

export function StateBanner({ status }) {
  const color = stateColor(status.state);
  return html`
    <div class="cognition-card" style=${`border-left: 3px solid ${color};`}>
      <div class="debug-card-label">${t("debug.boot.laneStateLabel")}</div>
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
        ${t("debug.boot.backlogHeading")}
        ${backlog &&
        html`<span class="cognition-section-sub">${t("debug.boot.backlogTaken", { when: fmtRel(backlog.computedAt) })}</span>`}
      </h3>
      <p class="debug-sub" style="margin: 0 0 12px;">
        ${t("debug.boot.backlogDesc")}
      </p>
      ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
      ${loading && !backlog && html`<div class="debug-loading">${t("debug.boot.counting")}</div>`}
      ${backlog &&
      html`
        <div class="cognition-cards">
          <${StatCard}
            label=${t("debug.boot.stillOwed")}
            value=${fmtCount(backlog.remaining)}
            sub=${eta
              ? t("debug.boot.etaRate", { eta, rate: fmtCount(status?.settings?.maxRunsPerDay) })
              : t("debug.boot.docsWouldBuy")}
          />
          <${StatCard}
            label=${t("debug.boot.dateScanned")}
            value=${fmtCount(backlog.dateScanned)}
            sub=${backlog.dateScanPending > 0
              ? t("debug.boot.stillToScan", { count: fmtCount(backlog.dateScanPending) })
              : t("debug.boot.scanCaughtUp")}
          />
        </div>
        ${!settled &&
        html`
          <div class="cognition-gate-notice" style="margin-top:14px;">
            <strong>${t("debug.boot.backlogGrowingTitle")}</strong> ${t("debug.boot.backlogGrowingBody", { count: fmtCount(backlog.dateScanPending) })}
          </div>
        `}
      `}
      <div class="cognition-backlog-actions">
        <button
          class="btn-secondary"
          onClick=${onRefresh}
          disabled=${loading || !recountable}
          title=${recountable
            ? t("debug.boot.recountTitle")
            : t("debug.boot.recountDisabledTitle")}
        >
          ${loading ? t("debug.boot.counting") : t("debug.boot.recountBtn")}
        </button>
        ${!recountable &&
        !loading &&
        html`<span class="cognition-section-sub">
          ${t("debug.boot.recountAvailable", { when: fmtRel(backlog?.staleAfter) })}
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
      <h3 class="cognition-section">${t("debug.boot.paceHeading")}</h3>
      <table class="debug-table">
        <tbody>
          <tr>
            <td>${t("debug.boot.enqueuedToday")}</td>
            <td class="num">${fmtCount(status.enqueuedToday)} / ${fmtCount(s.maxRunsPerDay)}</td>
            <td style="color:var(--text-secondary);">
              ${tRich("debug.boot.enqueuedTodayNote", { key: html`<code>brain.bootstrap.maxRunsPerDay</code>` })}
            </td>
          </tr>
          ${status.blockedByHigherPriority > 0 &&
          status.runs.pending > 0 &&
          html`<tr>
            <td>${t("debug.boot.waitingBehind")}</td>
            <td class="num">${fmtCount(status.blockedByHigherPriority)}</td>
            <td style="color:var(--text-secondary);">
              ${t("debug.boot.waitingBehindNote")}
            </td>
          </tr>`}
          <tr>
            <td>${t("debug.boot.completed24h")}</td>
            <td class="num">${fmtCount(status.completedLast24h)}</td>
            <td style="color:var(--text-secondary);">
              ${t("debug.boot.completed24hNote")}
              ${capExceedsThroughput(status) &&
              html`<span class="debug-err">
                ${t("debug.boot.capExceedsNote")}
              </span>`}
            </td>
          </tr>
          <tr>
            <td>${t("debug.boot.enqueuedEver")}</td>
            <td class="num">${fmtCount(status.totalEnqueued)} / ${fmtCount(s.maxRuns)}</td>
            <td style="color:var(--text-secondary);">
              ${tRich("debug.boot.enqueuedEverNote", { key: html`<code>brain.bootstrap.maxRuns</code>` })}
            </td>
          </tr>
          <tr>
            <td>${t("debug.boot.queuedNow")}</td>
            <td class="num">${fmtCount(status.runs.pending)} / ${fmtCount(s.backlogTarget)}</td>
            <td style="color:var(--text-secondary);">
              ${tRich("debug.boot.queuedNowNote", { key: html`<code>brain.bootstrap.backlogTarget</code>` })}
            </td>
          </tr>
          <tr>
            <td>${t("debug.boot.runsSettled")}</td>
            <td class="num">
              ${fmtCount(status.runs.completed)}${status.runs.failed > 0
                ? html` · <span class="debug-err">${t("debug.boot.failedCount", { count: fmtCount(status.runs.failed) })}</span>`
                : ""}
            </td>
            <td style="color:var(--text-secondary);">
              ${t("debug.boot.runsSettledNote")}
            </td>
          </tr>
          <tr>
            <td>${t("debug.boot.walkOrder")}</td>
            <td>${s.direction}</td>
            <td style="color:var(--text-secondary);">
              ${tRich("debug.boot.walkOrderNote", { key: html`<code>brain.bootstrap.direction</code>` })}
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  `;
}

export function BoundarySection({ status }) {
  return html`
    <section>
      <h3 class="cognition-section">${t("debug.boot.boundaryHeading")}</h3>
      <table class="debug-table">
        <tbody>
          <tr>
            <td>${t("debug.boot.recencyFloor")}</td>
            <td>${fmtTs(status.recencyFloor)}</td>
            <td style="color:var(--text-secondary);">
              ${t("debug.boot.recencyFloorNote")}
            </td>
          </tr>
          <tr>
            <td>${t("debug.boot.docsMarkedReviewed")}</td>
            <td class="num">${fmtCount(status.processedDocs)}</td>
            <td style="color:var(--text-secondary);">
              ${t("debug.boot.docsMarkedReviewedNote")}
            </td>
          </tr>
          ${status.state === "drained" &&
          html`
            <tr>
              <td>${t("debug.boot.wentQuietOn")}</td>
              <td>${status.drainedDay ?? "—"}</td>
              <td style="color:var(--text-secondary);">
                ${t("debug.boot.wentQuietNote")}
              </td>
            </tr>
            <tr>
              <td>${t("debug.boot.sourceRoster")}</td>
              <td>
                ${status.drainedSourceWatermark === null
                  ? t("debug.boot.notRecorded")
                  : fmtTs(status.drainedSourceWatermark)}
                → ${fmtTs(status.sourceWatermark)}
              </td>
              <td style="color:var(--text-secondary);">
                ${t("debug.boot.sourceRosterNote")}
              </td>
            </tr>
          `}
        </tbody>
      </table>
    </section>
  `;
}

/** Knowledge admission and coverage are different units from legacy datum runs. */
export function KnowledgeInventoryMilestones({ inventory = [] }) {
  return html`<section>
    <h3 class="cognition-section">${t("debug.boot.milestonesHeading")}</h3>
    <p class="debug-sub">
      ${t("debug.boot.milestonesDesc")}
    </p>
    ${inventory.length
      ? html`<div class="portal-table-wrap" style="overflow-x:auto;">
          <table class="debug-table">
            <thead>
              <tr>
                <th>${t("debug.boot.colSourceImport")}</th>
                <th>${t("debug.boot.colImportState")}</th>
                <th>${t("debug.boot.colGatewayReceipt")}</th>
                <th>${t("debug.boot.colWindowPhase")}</th>
                <th>${t("debug.boot.colObserved")}</th>
                <th>${t("debug.boot.colConsidered")}</th>
                <th>${t("debug.boot.colGated")}</th>
                <th>${t("debug.boot.colDeferred")}</th>
                <th>${t("debug.boot.colFailed")}</th>
                <th>${t("debug.boot.colUnconsidered")}</th>
                <th>${t("debug.boot.colPendingWork")}</th>
                <th>${t("debug.boot.colSourceDates")}</th>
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
                        : new Date(row.firstReceivedAt).toLocaleString()}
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
      : html`<p>${t("debug.boot.noMilestones")}</p>`}
  </section>`;
}

export function KnowledgeBootstrapPanel({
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
  return html`<div>
    <${KnowledgeHistoryTimeline} timeline=${timeline} loading=${timelineLoading}
      error=${timelineError} onRefresh=${onRefreshTimeline}
      phase=${timelinePhase} onPhaseChange=${onTimelinePhaseChange} />
    ${blockedGate &&
    html`<div class="cognition-gate-notice">
      <strong>${t("debug.boot.brainNotRunning")}</strong> ${t("debug.boot.storedMilestonesNote")}
    </div>`}
    ${error && html`<div class="debug-error" role="alert">${error}</div>`}
    ${pauseError &&
    status.state === "unstarted" &&
    html`<div class="debug-error" role="alert">${pauseError}</div>`}
    <p class="debug-sub">
      ${t("debug.boot.knowledgeIntro")}
    </p>
    <div class="cognition-cards">
      <${StateBanner} status=${status} />
      <${ProviderOutageBanner} status=${status} />
      <${StartControl}
        status=${status}
        busy=${starting}
        onStart=${onStart}
        disabled=${!!blockedGate}
      />
      <${PauseControl} status=${status} busy=${pausing} error=${pauseError} onToggle=${onToggle} />
    </div>
    <p>
      <a href="/portal/debug/brain/maintenance">${t("debug.boot.linkMaintenance")}</a> ·
      <a href="/portal/debug/brain/knowledge">${t("debug.boot.linkLibrary")}</a>
    </p>
    <h3 class="cognition-section">${t("debug.boot.admissionsHeading")}</h3>
    <p class="debug-sub">
      ${t("debug.boot.admissionsDesc")}
      ${status.horizon &&
      tRich("debug.boot.horizonSuffix", {
        date: html`<strong>${new Date(status.horizon.notBefore).toLocaleDateString()}</strong>`,
        key: html`<code>brain.bootstrap.horizon</code>`,
      })}
      ${status.excludedSources?.length > 0 &&
      tRich("debug.boot.excludedSuffix", {
        sources: html`<strong>${status.excludedSources.join(", ")}</strong>`,
        key: html`<code>brain.excludedSources</code>`,
      })}
    </p>
    <div class="cognition-cards">
      <${StatCard} label=${t("debug.boot.admittedToday")} value=${fmtCount(admission.today)} />
      <${StatCard} label=${t("debug.boot.admittedOverall")} value=${fmtCount(admission.total)} />
      <${StatCard} label=${t("debug.boot.waiting")} value=${fmtCount(admission.pending)} />
      <${StatCard} label=${t("debug.boot.inBatches")} value=${fmtCount(admission.batched)} />
      <${StatCard} label=${t("debug.boot.settledItems")} value=${fmtCount(admission.completed)} />
    </div>
    <${KnowledgeInventoryMilestones} inventory=${status.inventory ?? []} />
    <h3 class="cognition-section">${t("debug.boot.coverageHeading")}</h3>
    <p class="debug-sub">
      ${t("debug.boot.coverageDesc")}
    </p>
    ${(status.revisionCoverage ?? []).length === 0 &&
    html`<p>${t("debug.boot.noRevisionsYet")}</p>`}
    <table class="debug-table">
      <thead>
        <tr>
          <th>${t("debug.boot.colPhase")}</th>
          <th>${t("debug.boot.colOutcome")}</th>
          <th>${t("debug.boot.colRevisions")}</th>
        </tr>
      </thead>
      <tbody>
        ${(status.revisionCoverage ?? []).map(
          (row) =>
            html`<tr key=${row.phase + row.status}>
              <td>${row.phase}</td>
              <td>${row.status}</td>
              <td>${fmtCount(row.count)}</td>
            </tr>`,
        )}
      </tbody>
    </table>
    <p class="debug-sub">
      ${t("debug.boot.conversionNote", { count: fmtCount(status.conversion?.length ?? 0) })}
    </p>
    <${BudgetSection} budget=${budget} />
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
  const [timeline, setTimeline] = useState(null);
  const [timelinePhase, setTimelinePhase] = useState("interpretation");
  const [timelineError, setTimelineError] = useState(null);
  const [timelineLoading, setTimelineLoading] = useState(true);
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

  // The hero picture. Asks for the cached snapshot first, so arriving at the
  // page never itself pays for a corpus scan; if the gateway holds nothing, it
  // computes once and the answer is then good for minutes.
  const loadTimeline = useCallback(() => {
    setTimelineLoading(true);
    return getCognitionBootstrapTimeline({ cached: 1 })
      .then((t) => (t?.pending ? getCognitionBootstrapTimeline() : t))
      .then((t) => {
        setTimeline(t?.pending ? null : t);
        setTimelineError(null);
      })
      .catch((err) => setTimelineError(err?.message ?? String(err)))
      .finally(() => setTimelineLoading(false));
  }, []);
  useEffect(() => {
    if (status) void loadTimeline();
  }, [loadTimeline, status !== null, status?.mode]);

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
            <strong>${t("debug.boot.brainNotRunning")}</strong>
            ${blockedGate.reason ?? t("debug.boot.laneUnavailable")}
          </div>`
        : null}
      ${statusError
        ? html`<div class="debug-error">⚠️ ${statusError}</div>`
        : blockedGate
          ? html`<p role="status">${t("debug.boot.discoveryUnavailable")}</p>`
          : html`<div class="debug-loading" role="status">${t("debug.boot.loadingDiscovery")}</div>`}
    </div>`;
  }

  if (status.mode === "knowledge")
    return html`<${KnowledgeBootstrapPanel}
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
    <div>
      ${blockedGate
        ? html`<div class="cognition-gate-notice">
            <strong>${t("debug.boot.brainNotRunning")}</strong>
            ${blockedGate.reason ?? t("debug.boot.storedHistoryNote")}
          </div>`
        : null}
      <p class="debug-sub" style="margin: 0 0 16px;">
        ${t("debug.boot.legacyIntro")}
      </p>
      ${
        // A transient failure on the poll must not blank a populated panel: the
        // numbers on screen are still the last thing the gateway said, and are
        // more use than an empty page.
        statusError && html`<div class="debug-error">⚠️ ${statusError}</div>`
      }
      <${TimelineHero}
        timeline=${timeline}
        status=${status}
        loading=${timelineLoading}
        error=${timelineError}
      />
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
      <${BacklogSection}
        status=${status}
        backlog=${backlog}
        loading=${backlogLoading}
        error=${backlogError}
        onRefresh=${() => loadBacklog(true)}
      />
      <${BudgetSection} budget=${budget} />
      <${PaceSection} status=${status} />
      <${BoundarySection} status=${status} />
    </div>
  `;
}
