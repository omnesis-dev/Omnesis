// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Debug view — every internal-state surface of the gateway, as tabs:
//   - Data: the table catalog across both stores, with schema, sample
//     rows and ingest activity (views/data.js).
//   - SQL: the read-only query editor for either store (views/sql.js).
//   - Graph: the document-graph walker (views/graph.js).
//   - Metrics: /admin/metrics + /admin/scheduler-metrics (writer queue,
//     per-route latency, scheduler SLA + per-task stats). Built to
//     validate the writer-queue fairness work.
//   - Background Jobs: /admin/background-jobs — every long-running
//     loop in the gateway (indexer cycle, link / people backfills,
//     stats refreshes, token usage flush, …) with progress and state.
//   - Cognition: the cognitive-state inspector (experimental only).
//   - Watch: the Watch runtime's engine-wide health — evaluation, journal
//     position, compiles, judge and delivery allowance (experimental only).
//     One watch's graph and trace live on that watch's Technical tab.
//   - Doctor: /admin/doctor — the gateway's self-diagnosis, the same
//     report `omnesis doctor` prints.
//
// The Metrics and Background Jobs tabs are implemented in this file; the rest
// are imported views. The tab set and its order live in lib/debug-tabs.js,
// shared with the router — which also resolves the alternate paths three of
// these tabs answer to (see DEBUG_TAB_ALIASES in lib/router.js).

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState, useRef } from "preact/hooks";
import { DebugNavigation, followDebugLink } from "./debug-navigation.js";
import {
  getBackgroundJobs,
  getMetrics,
  getProcessVitals,
  getSchedulerMetrics,
} from "../api.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { formatDurationShort, isBacklogLate } from "../lib/format.js";
import { debugTabs, DEFAULT_DEBUG_TAB } from "../lib/debug-tabs.js";
import { lazy } from "../lib/lazy.js";
import { GraphView } from "./graph.js";
import { CognitionView } from "./cognition.js";
import { CalendarTab } from "./calendar.js";
import { DoctorTab } from "./doctor.js";
import { t, tRich } from "../lib/i18n.js";

// SQL-capable tabs load on first open rather than with the page. They reach
// the SQL editor module and its CodeMirror dependency (~480 KB of vendor JS),
// and SQL and Watch also pull sql-formatter (~290 KB) — none of which a visit
// to Metrics or Doctor has any use for.
const DataView = lazy(() => import("./data.js").then((m) => m.DataView));
const SqlView = lazy(() => import("./sql.js").then((m) => m.SqlView));
const WatchDebugTab = lazy(() => import("./watch-debug.js").then((m) => m.WatchDebugTab));

const WINDOW_OPTIONS = [
  { get label() { return t("debug.metrics.win1m"); }, seconds: 60 },
  { get label() { return t("debug.metrics.win5m"); }, seconds: 300 },
  { get label() { return t("debug.metrics.win15m"); }, seconds: 900 },
  { get label() { return t("debug.metrics.win1h"); }, seconds: 3600 },
];

const REFRESH_OPTIONS = [
  { label: "1s", ms: 1000 },
  { label: "2s", ms: 2000 },
  { label: "5s", ms: 5000 },
  { get label() { return t("debug.metrics.refreshOff"); }, ms: 0 },
];

function fmtMs(n) {
  if (n == null || Number.isNaN(n)) return "—";
  if (n < 1) return "0";
  if (n < 10) return n.toFixed(1);
  return Math.round(n).toLocaleString();
}

function callerColor(kind) {
  switch (kind) {
    case "cli": return "#5eead4";
    case "portal": return "#a78bfa";
    case "ios": return "#f472b6";
    case "android": return "#4ade80";
    case "browser": return "#fb923c";
    case "collector": return "#94a3b8";
    default: return "#6b7280";
  }
}

// Map scheduler priority → existing callerColor palette so the pills on
// this page share a vocabulary with the writer-queue byOp panel.
function priorityColor(priority) {
  if (priority === "user") return callerColor("cli");
  if (priority === "realtime") return callerColor("collector");
  return "#fbbf24"; // background — amber
}

// Color the user-SLA gauges relative to budgetMs: green ≤ budget,
// yellow 1–2× budget, red > 2× budget. Mirrors the brief's "p99 must
// stay under budget" guidance.
function slaColor(value, budget) {
  if (value == null || Number.isNaN(value) || budget <= 0) return "var(--text-secondary)";
  if (value <= budget) return "var(--success)";
  if (value <= 2 * budget) return "var(--warning)";
  return "var(--danger)";
}

function Sparkline({ samples, peak }) {
  // Inline SVG sparkline. samples: [{ts, depth}].
  if (!samples || samples.length === 0) {
    return html`<div class="metrics-sparkline-empty">${t("debug.metrics.noData")}</div>`;
  }
  const w = 480;
  const h = 64;
  const padX = 4;
  const padY = 4;
  const usableW = w - padX * 2;
  const usableH = h - padY * 2;
  const maxDepth = Math.max(1, peak);
  const minTs = samples[0].ts;
  const maxTs = samples[samples.length - 1].ts;
  const tsSpan = Math.max(1, maxTs - minTs);
  const points = samples.map((s) => {
    const x = padX + ((s.ts - minTs) / tsSpan) * usableW;
    const y = padY + (1 - s.depth / maxDepth) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const last = samples[samples.length - 1];
  const lastX = padX + usableW;
  const lastY = padY + (1 - last.depth / maxDepth) * usableH;
  return html`
    <svg aria-hidden="true" class="metrics-sparkline" width=${w} height=${h} viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <polyline points=${points} fill="none" stroke="var(--accent)" stroke-width="1.5" />
      <circle cx=${lastX.toFixed(1)} cy=${lastY.toFixed(1)} r="2.5" fill="var(--accent)" />
    </svg>
  `;
}

const DEBUG_INTROS = {
  data: ["Tables", "Inspect stored records in SQLite and analytics tables in DuckDB."],
  sql: ["SQL workspace", "Explore the stored data with read-only queries."],
  metrics: ["Gateway metrics", "Inspect process health, request latency, and scheduler contention."],
  "background-jobs": ["Gateway jobs", "Background processes that keep ingestion, search, and the Brain running."],
  doctor: ["System health", "Check this gateway and its host for configuration or runtime problems."],
  calendar: ["Timeline", "Explore dated source records, annotations, and mentions in context."],
  watch: ["Watch runtime", "Engine-wide health of the watch runtime. Each watch's graph and trace are on its Technical tab in Watches."],
};

export function DebugView({
  tab,
  graphParams,
  dataParams,
  sqlParams,
  experimental,
  lab = { brain: experimental, watches: experimental },
  developer = false,
  cognitionTab,
  cognitionId,
  calendarId,
} = {}) {
  const tabs = debugTabs(experimental, lab);
  const validTabs = new Set(tabs.map((t) => t.key));
  // The URL is the single source of truth for which tab is open — no mirrored
  // local state to drift out of sync. That means a link into a specific tab
  // (the Data tab's "Open in SQL", the sidebar's Debug item, a bookmark)
  // lands where it points, and a deep link to Cognition resolves the moment
  // `experimental` arrives instead of stranding on the default tab.
  const activeTab = validTabs.has(tab) ? tab : DEFAULT_DEBUG_TAB;

  return html`
    <div class="debug-view debug-workspace" onClick=${followDebugLink}>
      ${activeTab !== "brain" && html`<${DebugNavigation} tab=${activeTab} routeTab=${tab} cognitionTab=${cognitionTab} experimental=${experimental} lab=${lab} />`}
      ${DEBUG_INTROS[activeTab] && html`<header class="debug-section-heading"><h1>${DEBUG_INTROS[activeTab][0]}</h1><p>${DEBUG_INTROS[activeTab][1]}</p></header>`}
      ${activeTab === "data" && html`<${DataView}
        store=${dataParams?.store ?? null}
        table=${dataParams?.table ?? null}
      />`}
      ${activeTab === "sql" && html`<${SqlView}
        initialStore=${sqlParams?.store ?? null}
        initialSql=${sqlParams?.sql ?? null}
      />`}
      ${activeTab === "metrics" && html`<${MetricsTab} />`}
      ${activeTab === "background-jobs" && html`<${BackgroundJobsTab} />`}
      ${activeTab === "doctor" && html`<${DoctorTab} />`}
      ${activeTab === "calendar" && html`<${CalendarTab}
        selectedId=${calendarId ?? null}
        developer=${developer}
      />`}
      ${activeTab === "brain" && lab.brain && html`<${CognitionView}
        navigation=${(status) => html`<${DebugNavigation} tab=${activeTab} routeTab=${tab} cognitionTab=${cognitionTab} experimental=${experimental} lab=${lab} status=${status} />`}
        subTab=${cognitionTab}
        selectedId=${cognitionId}
        developer=${developer}
      />`}
      ${activeTab === "watch" && lab.watches && html`<${WatchDebugTab} />`}
      ${activeTab === "graph" && html`<${GraphView}
        initialDocumentId=${graphParams?.documentId ?? ""}
        initialDepth=${graphParams?.depth}
        initialFanoutCap=${graphParams?.fanoutCap}
        initialCollapse=${graphParams?.collapse}
        initialShowMentions=${graphParams?.showMentions}
        initialHideAttachmentPeople=${graphParams?.hideAttachmentPeople}
      />`}
    </div>
  `;
}

function elColor(ms) {
  if (ms == null) return "var(--text-secondary)";
  if (ms <= 10) return "var(--success)";
  if (ms <= 50) return "var(--warning)";
  return "var(--danger)";
}

function fmtPct(n) {
  if (n == null || Number.isNaN(n)) return "—";
  return `${(n * 100).toFixed(1)}%`;
}

function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function ProcessHealthSection({ vitals }) {
  const el = vitals.eventLoop?.current;
  const cpu = vitals.cpu?.current;
  const mem = vitals.memory?.current;
  const gc = vitals.gc;

  return html`
    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.metrics.processHealth")}</h2>
<p class="debug-section-sub">${t("debug.metrics.processHealthSub")}</p>
      <div class="debug-queue-cards">
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.eventLoopP99")}</div>
          <div class="debug-card-value" style=${`color:${elColor(el?.p99Ms)}`}>
            ${el ? fmtMs(el.p99Ms) + "ms" : "—"}
          </div>
        </div>
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.cpuOneCore")}</div>
          <div class="debug-card-value">
            ${cpu ? fmtPct(cpu.totalPct) : "—"}
          </div>
        </div>
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.rss")}</div>
          <div class="debug-card-value">${mem ? fmtBytes(mem.rssBytes) : "—"}</div>
        </div>
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.gcPauses")}</div>
          <div class="debug-card-value">
            ${gc ? `${gc.windowCount}` : "—"}
            ${gc && gc.windowTotalMs > 0 ? html`<span style="color:var(--text-secondary);font-size:14px;"> · ${fmtMs(gc.windowTotalMs)}ms</span>` : ""}
          </div>
        </div>
        <div class="debug-card debug-card-spark">
          <div class="debug-card-label">${t("debug.metrics.cpuOverWindow")}</div>
          <${Sparkline}
            samples=${(vitals.cpu?.samples ?? []).map((s) => ({ ts: s.ts, depth: s.totalPct * 100 }))}
            peak=${(vitals.cpu?.peakTotalPct ?? 0) * 100}
          />
        </div>
      </div>
      <div class="debug-queue-cards" style="margin-top:12px;">
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.heapUsedTotal")}</div>
          <div class="debug-card-value" style="font-size:18px;">
            ${mem ? `${fmtBytes(mem.heapUsedBytes)} / ${fmtBytes(mem.heapTotalBytes)}` : "—"}
          </div>
        </div>
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.cpuPeak")}</div>
          <div class="debug-card-value">${fmtPct(vitals.cpu?.peakTotalPct)}</div>
        </div>
        <div class="debug-card">
          <div class="debug-card-label">${t("debug.metrics.cpuMean")}</div>
          <div class="debug-card-value">${fmtPct(vitals.cpu?.meanTotalPct)}</div>
        </div>
        <div class="debug-card debug-card-spark">
          <div class="debug-card-label">${t("debug.metrics.eventLoopOverWindow")}</div>
          <${Sparkline}
            samples=${(vitals.eventLoop?.samples ?? []).map((s) => ({ ts: s.ts, depth: s.p99Ms }))}
            peak=${Math.max(1, ...(vitals.eventLoop?.samples ?? []).map((s) => s.p99Ms))}
          />
        </div>
      </div>
    </section>
  `;
}

function MetricsTab() {
  const [data, setData] = useState(null);
  const [scheduler, setScheduler] = useState(null);
  const [vitals, setVitals] = useState(null);
  const [error, setError] = useState(null);
  const [windowSec, setWindowSec] = useState(300);
  const [refreshMs, setRefreshMs] = useState(2000);
  const [loadedOnce, setLoadedOnce] = useState(false);

  async function load() {
    const [metricsRes, schedRes, vitalsRes] = await Promise.allSettled([
      getMetrics(windowSec),
      getSchedulerMetrics(windowSec),
      getProcessVitals(windowSec),
    ]);
    if (metricsRes.status === "fulfilled") {
      setData(metricsRes.value);
      setError(null);
      setLoadedOnce(true);
    } else {
      setError(metricsRes.reason?.message ?? String(metricsRes.reason));
    }
    if (schedRes.status === "fulfilled") {
      setScheduler(schedRes.value);
    } else {
      setScheduler(null);
    }
    if (vitalsRes.status === "fulfilled") {
      setVitals(vitalsRes.value);
    } else {
      setVitals(null);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowSec]);
  useVisiblePoll(load, refreshMs, { enabled: refreshMs > 0 });

  return html`
    <div>
      <div class="debug-header">
        <div>
          <p class="debug-sub">
            ${tRich("debug.metrics.intro", { endpoint: html`<code>/admin/metrics</code>`, wq: html`<code>wq</code>` })}
          </p>
        </div>
        <div class="debug-controls">
          <label class="debug-control">
            ${t("debug.metrics.windowLabel")}
            <select value=${windowSec} onChange=${(e) => setWindowSec(Number(e.target.value))}>
              ${WINDOW_OPTIONS.map((o) => html`<option value=${o.seconds}>${o.label}</option>`)}
            </select>
          </label>
          <label class="debug-control">
            ${t("debug.metrics.refreshLabel")}
            <select value=${refreshMs} onChange=${(e) => setRefreshMs(Number(e.target.value))}>
              ${REFRESH_OPTIONS.map((o) => html`<option value=${o.ms}>${o.label}</option>`)}
            </select>
          </label>
          <button class="debug-refresh" onClick=${load}>${t("debug.metrics.refreshNow")}</button>
        </div>
      </div>

      ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
      ${!data && !loadedOnce && html`<${Loading} variant="cards" label=${t("debug.metrics.loading")} />`}
      ${vitals && html`<${ProcessHealthSection} vitals=${vitals} />`}

      ${data && html`
        <section class="debug-section">
          <h2 class="debug-section-title">${t("debug.metrics.writerQueueTitle")}</h2>
          <div class="debug-queue-cards">
            <div class="debug-card">
              <div class="debug-card-label">${t("debug.metrics.currentDepth")}</div>
              <div class="debug-card-value">${data.writerQueue.currentDepth}</div>
            </div>
            <div class="debug-card">
              <div class="debug-card-label">${t("debug.metrics.peakWindow")}</div>
              <div class="debug-card-value">${data.writerQueue.peakDepth}</div>
            </div>
            <div class="debug-card">
              <div class="debug-card-label">${t("debug.metrics.meanWindow")}</div>
              <div class="debug-card-value">${data.writerQueue.meanDepth.toFixed(1)}</div>
            </div>
            <div class="debug-card debug-card-spark">
              <div class="debug-card-label">${t("debug.metrics.depthOverWindow")}</div>
              <${Sparkline} samples=${data.writerQueue.samples} peak=${data.writerQueue.peakDepth} />
            </div>
          </div>
          ${data.writerQueue.byOp && data.writerQueue.byOp.length > 0 && html`
            <div class="debug-byop">
              <div class="debug-byop-title">
                ${t("debug.metrics.pendingByOp")}
                <span class="debug-byop-hint">${t("debug.metrics.pendingByOpHint")}</span>
              </div>
              <div class="debug-table-scroll" role="region" aria-label="Diagnostics table" tabindex="0"><table class="debug-byop-table">
                <thead>
                  <tr>
                    <th>${t("debug.metrics.colOp")}</th>
                    <th>${t("debug.metrics.colPriority")}</th>
                    <th class="num">${t("debug.metrics.colCount")}</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.writerQueue.byOp.slice(0, 12).map((row) => html`
                    <tr>
                      <td><code>${row.op}</code></td>
                      <td>
                        <span class="debug-pill" style=${`background:${priorityColor(row.priority)}25; color:${priorityColor(row.priority)}`}>
                          ${row.priority}
                        </span>
                      </td>
                      <td class="num">${row.count}</td>
                    </tr>
                  `)}
                </tbody>
              </table></div>
            </div>
          `}
        </section>

        <section class="debug-section">
          <h2 class="debug-section-title">${t("debug.metrics.perRouteTitle")}</h2>
          <p class="debug-section-sub">
            ${tRich("debug.metrics.perRouteSub", {
              total: html`<strong>total</strong>`,
              wq: html`<strong>wq</strong>`,
              wx: html`<strong>wx</strong>`,
              calls: html`<strong>calls</strong>`,
            })}
          </p>
          ${data.routes.length === 0
            ? html`<div class="debug-empty">${t("debug.metrics.noRequests")}</div>`
            : html`
              <div class="debug-table-scroll" role="region" aria-label="Diagnostics table" tabindex="0"><table class="debug-table">
                <thead>
                  <tr>
                    <th>${t("debug.metrics.colRoute")}</th>
                    <th>${t("debug.metrics.colCaller")}</th>
                    <th class="num">N</th>
                    <th class="num">${t("debug.metrics.colTotalP50")}</th>
                    <th class="num">${t("debug.metrics.colTotalP95")}</th>
                    <th class="num">${t("debug.metrics.colTotalP99")}</th>
                    <th class="num">${t("debug.metrics.colWqP95")}</th>
                    <th class="num">${t("debug.metrics.colWxP95")}</th>
                    <th class="num">${t("debug.metrics.colCallsReq")}</th>
                    <th class="num">5xx</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.routes.map((r) => html`
                    <tr>
                      <td><code>${r.route}</code></td>
                      <td>
                        <span class="debug-pill" style=${`background:${callerColor(r.callerKind)}25; color:${callerColor(r.callerKind)}`}>
                          ${r.callerKind}
                        </span>
                      </td>
                      <td class="num">${r.count}</td>
                      <td class="num">${fmtMs(r.totalP50)}</td>
                      <td class="num">${fmtMs(r.totalP95)}</td>
                      <td class="num">${fmtMs(r.totalP99)}</td>
                      <td class="num">${fmtMs(r.writerQueueP95)}</td>
                      <td class="num">${fmtMs(r.writerExecP95)}</td>
                      <td class="num">${r.meanWriterCalls.toFixed(2)}</td>
                      <td class="num ${r.errorCount > 0 ? "debug-err" : ""}">${r.errorCount}</td>
                    </tr>
                  `)}
                </tbody>
              </table></div>
            `}
        </section>

        <${SchedulerPanels} snapshot=${scheduler} />

        <div class="debug-footer">${t("debug.metrics.footer", { time: new Date(data.generatedAt).toLocaleTimeString(), window: data.windowSeconds })}</div>
      `}
    </div>
  `;
}

function SchedulerPanels({ snapshot }) {
  if (!snapshot) {
    return html`
      <section class="debug-section">
        <h2 class="debug-section-title">${t("debug.metrics.schedulerTitle")}</h2>
        <div class="debug-empty">${t("debug.metrics.schedulerUnavailable")}</div>
      </section>
    `;
  }
  const { userSla, perRunner, perTask } = snapshot;
  return html`
    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.metrics.schedulerSlaTitle")}</h2>
      <p class="debug-section-sub">
        ${tRich("debug.metrics.schedulerSlaSub", {
          user: html`<strong>user</strong>`,
          budget: html`<code>${userSla.budgetMs}ms</code>`,
        })}
      </p>
      ${userSla.count === 0
        ? html`<div class="debug-empty">${t("debug.metrics.noUserTraffic")}</div>`
        : html`
          <div class="debug-queue-cards">
            ${[
              { label: "p50", value: userSla.p50 },
              { label: "p95", value: userSla.p95 },
              { label: "p99", value: userSla.p99 },
              { label: "p999", value: userSla.p999 },
            ].map((g) => html`
              <div class="debug-card">
                <div class="debug-card-label">${t("debug.metrics.budgetLabel", { label: g.label, ms: userSla.budgetMs })}</div>
                <div class="debug-card-value" style=${`color:${slaColor(g.value, userSla.budgetMs)}`}>
                  ${fmtMs(g.value)}
                </div>
              </div>
            `)}
            <div class="debug-card">
              <div class="debug-card-label">${t("debug.metrics.violationsN")}</div>
              <div class="debug-card-value">
                <span style=${`color:${userSla.violations > 0 ? "#fca5a5" : "var(--text-primary)"}`}>${userSla.violations}</span>
                <span style="color:var(--text-secondary); font-size:14px;"> / ${userSla.count}</span>
              </div>
            </div>
          </div>
        `}
    </section>

    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.metrics.perRunnerTitle")}</h2>
      <p class="debug-section-sub">
        ${tRich("debug.metrics.perRunnerSub", { threshold: html`<strong>5000ms</strong>` })}
      </p>
      ${perRunner.length === 0
        ? html`<div class="debug-empty">${t("debug.metrics.noRunners")}</div>`
        : html`
          <div class="debug-table-scroll" role="region" aria-label="Diagnostics table" tabindex="0"><table class="debug-table">
            <thead>
              <tr>
                <th>${t("debug.metrics.colRunner")}</th>
                <th class="num">${t("debug.metrics.colUtil")}</th>
                <th class="num">${t("debug.metrics.colInFlight")}</th>
                <th>${t("debug.metrics.colQueueDepth")}</th>
                <th>${t("debug.metrics.colQueueAge")}</th>
              </tr>
            </thead>
            <tbody>
              ${perRunner.map((r) => {
                const ages = r.queueAgeMaxByPriority;
                const starved = (ages.user ?? 0) > 5000 || (ages.realtime ?? 0) > 5000 || (ages.background ?? 0) > 5000;
                const depths = r.queueDepthByPriority;
                return html`
                  <tr style=${starved ? "background: rgba(252, 165, 165, 0.08);" : ""}>
                    <td><code>${r.runner}</code></td>
                    <td class="num">${r.utilization != null ? fmtPct(r.utilization) : "—"}</td>
                    <td class="num">${r.inFlight}</td>
                    <td>
                      ${["user", "realtime", "background"].map((p) => html`
                        <span class="debug-pill" style=${`background:${priorityColor(p)}25; color:${priorityColor(p)}; margin-right:4px;`}>
                          ${p[0]}:${depths[p] ?? 0}
                        </span>
                      `)}
                    </td>
                    <td>
                      ${["user", "realtime", "background"].map((p) => {
                        const age = ages[p] ?? 0;
                        const hot = age > 5000;
                        return html`
                          <span class="debug-pill" style=${`background:${priorityColor(p)}25; color:${hot ? "#fca5a5" : priorityColor(p)}; margin-right:4px;`}>
                            ${p[0]}:${fmtMs(age)}
                          </span>
                        `;
                      })}
                    </td>
                  </tr>
                `;
              })}
            </tbody>
          </table></div>
        `}
    </section>

    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.metrics.topTasksTitle")}</h2>
      <p class="debug-section-sub">
        ${tRich("debug.metrics.topTasksSub", {
          slow: html`<strong>${t("debug.metrics.colSlow")}</strong>`,
          budget: html`<code>latencyBudgetMs</code>`,
          yields: html`<strong>${t("debug.metrics.colYields")}</strong>`,
          err: html`<strong>${t("debug.metrics.colErr")}</strong>`,
        })}
      </p>
      ${perTask.length === 0
        ? html`<div class="debug-empty">${t("debug.metrics.noTasks")}</div>`
        : html`
          <div class="debug-table-scroll" role="region" aria-label="Diagnostics table" tabindex="0"><table class="debug-table">
            <thead>
              <tr>
                <th>${t("debug.metrics.colTask")}</th>
                <th>${t("debug.metrics.colRunner")}</th>
                <th>${t("debug.metrics.colPriority")}</th>
                <th class="num">N</th>
                <th class="num">p50</th>
                <th class="num">p95</th>
                <th class="num">p99</th>
                <th class="num">max</th>
                <th class="num">CPU%</th>
                <th class="num">${t("debug.metrics.colSlow")}</th>
                <th class="num">${t("debug.metrics.colYields")}</th>
                <th class="num">${t("debug.metrics.colErr")}</th>
              </tr>
            </thead>
            <tbody>
              ${perTask.slice(0, 15).map((t) => {
                // One pill per priority the task ran at. A task that ran at a
                // single priority shows its name alone — N already carries
                // the count — while a split row labels each pill with its share.
                const ran = ["user", "realtime", "background"].filter((p) => (t.countByPriority[p] ?? 0) > 0);
                return html`
                <tr>
                  <td><code>${t.name}</code></td>
                  <td><code>${t.runner}</code></td>
                  <td>
                    ${ran.map((p) => html`
                      <span class="debug-pill" style=${`background:${priorityColor(p)}25; color:${priorityColor(p)}; margin-right:4px;`}>
                        ${ran.length > 1 ? `${p}:${t.countByPriority[p]}` : p}
                      </span>
                    `)}
                  </td>
                  <td class="num">${t.count}</td>
                  <td class="num">${fmtMs(t.p50)}</td>
                  <td class="num">${fmtMs(t.p95)}</td>
                  <td class="num">${fmtMs(t.p99)}</td>
                  <td class="num">${fmtMs(t.max)}</td>
                  <td class="num">${t.cpuUtilization != null ? fmtPct(t.cpuUtilization) : "—"}</td>
                  <td class="num ${t.slowOpCount > 0 ? "debug-err" : ""}">${t.slowOpCount}</td>
                  <td class="num">${t.yieldCount}</td>
                  <td class="num ${t.errorCount > 0 ? "debug-err" : ""}">${t.errorCount}</td>
                </tr>
              `;
              })}
            </tbody>
          </table></div>
        `}
    </section>
  `;
}

// ── Background Jobs tab ──────────────────────────────────────────────

const JOB_STATE_COLOR = {
  running: "#86efac",
  idle: "#94a3b8",
  disabled: "#6b7280",
  erroring: "#fca5a5",
  unknown: "#fde68a",
};

const CATEGORY_ORDER = [
  "indexer",
  "graph",
  "people",
  "stats",
  "auth",
  "search",
  "watches",
  // Every Brain job reports this category. Absent from this list
  // they still render, but sorted into the unknown-category tail rather than
  // in a deliberate position among their neighbours.
  "briefs",
  "infra",
];

function fmtRelativeMs(ts) {
  if (!ts) return "—";
  const ageMs = Date.now() - ts;
  if (ageMs < 0) return t("debug.jobs.now");
  if (ageMs < 1000) return t("debug.jobs.lessThan1sAgo");
  if (ageMs < 60_000) return t("debug.jobs.sAgo", { n: Math.round(ageMs / 1000) });
  if (ageMs < 3600_000) return t("debug.jobs.mAgo", { n: Math.round(ageMs / 60_000) });
  return t("debug.jobs.hAgo", { n: Math.round(ageMs / 3600_000) });
}

function fmtCadence(c) {
  if (!c) return "—";
  switch (c.mode) {
    case "periodic":
      return t("debug.jobs.cadencePeriodic", { duration: fmtDurationMs(c.intervalMs) });
    case "drip":
      return t("debug.jobs.cadenceDrip", { active: fmtDurationMs(c.activeMs), idle: fmtDurationMs(c.idleMs) });
    case "wake-driven":
      return t("debug.jobs.cadenceWake", { ms: c.debounceMs });
    case "continuous":
      return c.nominalIntervalMs
        ? t("debug.jobs.cadenceContinuousInterval", { duration: fmtDurationMs(c.nominalIntervalMs) })
        : t("debug.jobs.cadenceContinuous");
    case "on-demand":
      return t("debug.jobs.cadenceOnDemand");
    default:
      return "—";
  }
}

function fmtDurationMs(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3600_000)}h`;
}

function BackgroundJobsTab() {
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [refreshMs, setRefreshMs] = useState(2000);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [, setTick] = useState(0);

  async function load() {
    try {
      const data = await getBackgroundJobs();
      setSnapshot(data);
      setError(null);
      setLoadedOnce(true);
    } catch (err) {
      const message = err?.message ?? String(err);
      const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
      setError(`${message}${reqId}`);
    }
  }

  useEffect(() => {
    load();
  }, []);
  useVisiblePoll(load, refreshMs, { enabled: refreshMs > 0 });

  // Independent re-render tick so the "last tick X seconds ago" labels
  // stay accurate even when the snapshot itself didn't move. This is
  // an animation tick (not a network poll), so it stays a raw
  // setInterval — useVisiblePoll would only complicate it.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => (n + 1) % 1_000_000), 1000);
    return () => clearInterval(t);
  }, []);

  const grouped = groupByCategory(snapshot?.jobs ?? []);

  return html`
    <div>
      <div class="debug-header">
        <div>
          <p class="debug-sub">
            ${tRich("debug.jobs.intro", {
              endpoint: html`<code>/admin/background-jobs</code>`,
              pills: html`
                <span class="debug-pill" style=${pillStyle("running")}>running</span>
                <span class="debug-pill" style=${pillStyle("idle")}>idle</span>
                <span class="debug-pill" style=${pillStyle("erroring")}>erroring</span>
                <span class="debug-pill" style=${pillStyle("unknown")}>unknown</span>
                <span class="debug-pill" style=${pillStyle("disabled")}>disabled</span>
              `,
            })}
          </p>
        </div>
        <div class="debug-controls">
          <label class="debug-control">
            ${t("debug.metrics.refreshLabel")}
            <select value=${refreshMs} onChange=${(e) => setRefreshMs(Number(e.target.value))}>
              ${REFRESH_OPTIONS.map((o) => html`<option value=${o.ms}>${o.label}</option>`)}
            </select>
          </label>
          <button class="debug-refresh" onClick=${load}>${t("debug.metrics.refreshNow")}</button>
        </div>
      </div>
      ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
      ${!snapshot && !loadedOnce && html`<${Loading} variant="cards" label=${t("debug.metrics.loading")} />`}
      ${snapshot && grouped.length === 0 && html`
        <div class="debug-empty">${t("debug.jobs.noJobs")}</div>
      `}
      ${grouped.map(([category, jobs]) => html`
        <section class="debug-section">
          <h2 class="debug-section-title">${category}</h2>
          <div class="debug-table-scroll" role="region" aria-label="Diagnostics table" tabindex="0"><table class="debug-table">
            <thead>
              <tr>
                <th>${t("debug.jobs.colJob")}</th>
                <th>${t("debug.jobs.colState")}</th>
                <th>${t("debug.jobs.colCadence")}</th>
                <th>${t("debug.jobs.colProgress")}</th>
                <th class="num">${t("debug.jobs.colLastTick")}</th>
                <th class="num">${t("debug.jobs.colAvgMs")}</th>
                <th class="num">${t("debug.jobs.colP99Ms")}</th>
                <th class="num">${t("debug.jobs.colTicksH")}</th>
                <th class="num">${t("debug.jobs.colErrors")}</th>
              </tr>
            </thead>
            <tbody>
              ${jobs.map((j) => html`<${JobRow} job=${j} />`)}
            </tbody>
          </table></div>
        </section>
      `)}
      ${snapshot && html`
        <div class="debug-footer">
          ${t("debug.jobs.footer", { time: new Date(snapshot.generatedAt).toLocaleTimeString(), count: snapshot.jobs.length })}
        </div>
      `}
    </div>
  `;
}

function pillStyle(state) {
  const c = JOB_STATE_COLOR[state] ?? "#94a3b8";
  return `background:${c}25; color:${c}`;
}

function groupByCategory(jobs) {
  const map = new Map();
  for (const j of jobs) {
    const cat = j.category ?? "infra";
    if (!map.has(cat)) map.set(cat, []);
    map.get(cat).push(j);
  }
  // Sort each group by id for stability so cards don't shuffle
  // between refreshes.
  for (const arr of map.values()) {
    arr.sort((a, b) => a.id.localeCompare(b.id));
  }
  return CATEGORY_ORDER
    .filter((c) => map.has(c))
    .map((c) => [c, map.get(c)])
    .concat([...map.entries()].filter(([c]) => !CATEGORY_ORDER.includes(c)));
}

function JobRow({ job }) {
  const obs = job.observation;
  const state = obs.state;
  const errorBg = obs.lastError ? "rgba(252, 165, 165, 0.06)" : "";
  return html`
    <tr style=${errorBg ? `background:${errorBg};` : ""}>
      <td>
        <div><code>${job.id}</code></div>
        <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;" title=${job.description}>
          ${job.displayName}
        </div>
      </td>
      <td>
        <span class="debug-pill" style=${pillStyle(state)}>
          ${state}${obs.inFlight && state !== "running" ? t("debug.jobs.inFlightSuffix") : ""}
        </span>
      </td>
      <td style="font-size:12px; color:var(--text-secondary);">
        ${fmtCadence(job.cadence)}
      </td>
      <td>
        <${ProgressCell} progress=${obs.progress} inFlight=${obs.inFlight} />
      </td>
      <td class="num" style="color:var(--text-secondary);">
        ${fmtRelativeMs(obs.lastTickAt)}
      </td>
      <td class="num">${fmtMs(obs.avgTickMs)}</td>
      <td class="num">${fmtMs(obs.p99TickMs)}</td>
      <td class="num">${obs.ticksLastHour}</td>
      <td class="num ${obs.lastError ? "debug-err" : ""}" title=${obs.lastError?.message ?? ""}>
        ${obs.lastError ? "!" : "0"}
      </td>
    </tr>
  `;
}

// A backlog's head-of-queue age. `remaining` says how much is outstanding;
// this says how late it is. When the job also reports the latency it is held
// to (`pendingSlaMs`), a breach is highlighted — the threshold comes from the
// server so this display can never disagree with the setting being enforced.
function OldestPending({ oldestPendingMs, pendingSlaMs }) {
  if (typeof oldestPendingMs !== "number") return null;
  const late = isBacklogLate(oldestPendingMs, pendingSlaMs);
  return html`
    <span
      class=${late ? "debug-err" : ""}
      title=${late
        ? t("debug.jobs.oldestLateTitle", { duration: formatDurationShort(pendingSlaMs) })
        : t("debug.jobs.oldestTitle")}
      style="font-size:11px; margin-left:6px; ${late
        ? "font-weight:600;"
        : "color:var(--text-secondary);"}"
      >${t("debug.jobs.oldestLabel", { duration: formatDurationShort(oldestPendingMs), warn: late ? " ⚠" : "" })}</span
    >
  `;
}

function ProgressCell({ progress, inFlight }) {
  if (!progress) return html`<span style="color:var(--text-tertiary, var(--text-secondary));">—</span>`;
  if (progress.kind === "queue") {
    const rate = progress.rateLastMin;
    const empty = progress.remaining === 0 && progress.processedSinceBoot === 0;
    const caughtUp = progress.remaining === 0 && progress.processedSinceBoot > 0;
    if (empty) {
      // Tick happened but nothing to do AND no historical work.
      // The state pill ("idle") already conveys "loop alive";
      // showing "0 remaining · 0.00/s rate" just adds noise.
      return html`<span style="color:var(--text-secondary); font-style:italic; opacity:0.6;">${t("debug.jobs.noBacklog")}</span>`;
    }
    if (caughtUp) {
      // Drip caught up: hide the noisy "0 remaining · 0.00/s rate"
      // line. Lead with a positive "caught up" pill, keep
      // processedSinceBoot for context.
      return html`
        <div>
          <span style=${pillStyle("idle")} class="debug-pill">${t("debug.jobs.caughtUp")}</span>
        </div>
        <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;">
          ${t("debug.jobs.processedSinceBoot", { count: progress.processedSinceBoot.toLocaleString() })}
        </div>
      `;
    }
    return html`
      <div>
        <strong>${progress.remaining.toLocaleString()}</strong>
        <span style="color:var(--text-secondary); font-size:12px;">${t("debug.jobs.remainingSuffix")}</span>
        ${OldestPending({
          oldestPendingMs: progress.oldestPendingMs,
          pendingSlaMs: progress.pendingSlaMs,
        })}
      </div>
      <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;">
        ${t("debug.jobs.processedRate", { count: progress.processedSinceBoot.toLocaleString(), rate: rate.toFixed(2) })}
      </div>
    `;
  }
  if (progress.kind === "watermark") {
    return html`
      <div style="font-size:12px;">
        <code>${progress.cursor || "—"}</code>
      </div>
      ${progress.lagDocs != null && html`
        <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;">
          ${t("debug.jobs.lagDocs", { count: progress.lagDocs.toLocaleString() })}
          ${progress.lagSec != null ? ` · ${progress.lagSec}s` : ""}
        </div>
      `}
    `;
  }
  if (progress.kind === "scan") {
    const pct = Math.round(progress.coverage * 100);
    const neverSwept = progress.lastSweepCompletedAt == null;
    // First-run case: state pill says "running" but coverage is 0 and
    // no prior sweep info exists — without special-casing, the row
    // reads as "running ... no sweep yet" which is contradictory.
    // Lead with "first sweep in progress" so the user knows the
    // sweep is happening *right now*.
    if (inFlight && neverSwept) {
      return html`
        <div>
          <strong style="color:var(--accent);">${t("debug.jobs.firstSweep")}</strong>
        </div>
        <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;">
          ${t("debug.jobs.firstSweepSub")}
        </div>
      `;
    }
    return html`
      <div>
        <strong>${pct}%</strong>
        <span style="color:var(--text-secondary); font-size:12px;">${t("debug.jobs.coverageSuffix")}</span>
      </div>
      <div style="font-size:11px; color:var(--text-secondary); margin-top:2px;">
        ${neverSwept
          ? t("debug.jobs.noSweepYet")
          : t("debug.jobs.lastSweep", {
              when: fmtRelativeMs(progress.lastSweepCompletedAt),
              affected: progress.itemsAffectedLastSweep != null
                ? t("debug.jobs.affectedSuffix", { count: progress.itemsAffectedLastSweep.toLocaleString() })
                : "",
            })}
      </div>
    `;
  }
  // stateless
  return html`<span style="color:var(--text-secondary); font-style:italic; opacity:0.6;">—</span>`;
}
