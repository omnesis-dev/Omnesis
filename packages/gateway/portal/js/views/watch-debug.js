// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The watch runtime, seen by an engineer.
 *
 * Two views live here. `WatchDebugTab` is Debug › Watch: the runtime as a
 * whole — whether it is evaluating, where it is in the journal, compiles, the
 * judge, today's delivery allowance, and how far each watch has read. Nothing
 * about one watch is inspected here; every row links to that watch's page.
 *
 * `WatchTechnicalView` is the Technical tab of one watch's page: the graph of
 * keyed nodes the runtime evaluates, its live state, and the path each journal
 * event took across it. Until you can see the graph, "why did this not fire"
 * is answered by reading a JSON document top to bottom and holding the edges
 * in your head.
 *
 * Read-only, and deliberately: probing, firing by hand, pausing and resuming
 * all stay in the CLI (pausing is also on the watch's page). Nothing here
 * changes anything.
 *
 * The definition comes from `GET /admin/watch/watches/:id`, which serves the
 * stored DSL verbatim; the live state from `GET .../state`, which returns one
 * consistent snapshot per call. That whole route family 404s outside
 * experimental mode, so a miss is read as "this install has no such watch"
 * rather than as a failure of the read.
 *
 * State refreshes as one snapshot while the page is visible. Selecting a
 * historical event pauses automatic refresh, preserving the moment being read.
 */

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

import { getWatchV2Report, getWatchV2Watch, getWatchV2WatchState, listWatchV2Watches } from "../api.js";
import { navigate } from "../lib/router.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { layoutWatchDag, readWatchDag } from "../lib/watch-dag.js";
import {
  cellsForKey,
  litNodeIds,
  readWatchStateSnapshot,
  watchStateNames,
} from "../lib/watch-state.js";
import { watchTechnicalHref } from "../lib/watch-paths.js";
import {
  errorMessage,
  formatPrivacyRelativeDate,
  privacyCollection,
} from "./shared/privacy-vocabulary.js";
import {
  installedWatchDocument,
  installedWatchLiveness,
  installedWatchStatusLabel,
  installedWatchSummary,
} from "./watches/vocabulary.js";
import { WatchDagCanvas } from "./watch-debug/canvas.js";
import {
  WatchHistoryList,
  WatchHistoryPane,
  useWatchHistoryLens,
} from "./watch-debug/history.js";
import { WatchDagPane, WatchRawJson } from "./watch-debug/pane.js";
import { WatchStateBar } from "./watch-debug/state.js";
import { useWatchFiringAuditHref } from "./watch-debug/firing-audit.js";
import { t, tRich } from "../lib/i18n.js";

export function WatchDebugTab() {
  return html`<${WatchEngineReport} />`;
}

// ── The runtime as a whole ──────────────────────────────────────────────────

/** A count of milliseconds as the report reads it: whole ms below a second. */
function formatMs(value) {
  if (!Number.isFinite(value)) return "—";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function ReportCard({ label, value, tone = null, note = null }) {
  return html`<div class="debug-card">
    <div class="debug-card-label">${label}</div>
    <div class=${`debug-card-value${tone ? ` watch-engine-${tone}` : ""}`}>${value}</div>
    ${note ? html`<p class="watch-engine-note">${note}</p>` : null}
  </div>`;
}

/**
 * Engine-wide state, from `GET /admin/watch/report` and the watch listing's
 * journal positions. Each part reads defensively: an older gateway that lacks
 * a block leaves its cards out rather than printing a broken number.
 */
function WatchEngineReport() {
  const [report, setReport] = useState(null);
  const [watches, setWatches] = useState([]);
  const [journalHead, setJournalHead] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const generation = useRef(0);
  const [refresh, setRefresh] = useState(0);
  useVisiblePoll(() => setRefresh((count) => count + 1), 5_000);

  useEffect(() => {
    const current = ++generation.current;
    Promise.all([
      getWatchV2Report().catch((err) => (err?.status === 404 ? null : Promise.reject(err))),
      listWatchV2Watches().catch((err) => (err?.status === 404 ? null : Promise.reject(err))),
    ])
      .then(([reportPayload, listPayload]) => {
        if (generation.current !== current) return;
        setReport(reportPayload && typeof reportPayload === "object" ? reportPayload : null);
        const items = privacyCollection(listPayload, "watches") ?? [];
        setWatches(items.map(installedWatchDocument).filter((watch) => watch !== null));
        setJournalHead(Number.isInteger(listPayload?.journalHead) ? listPayload.journalHead : null);
        setError(null);
      })
      .catch((err) => {
        if (generation.current === current) setError(errorMessage(err));
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [refresh]);

  if (loading) return html`<${Loading} label=${t("debug.watch.loadingEngine")} />`;
  if (error) return html`<div class="debug-error" role="alert">${error}</div>`;

  const health = report?.health ?? null;
  const liveness = health?.liveness ?? null;
  const head = Number.isFinite(report?.journalHead) ? report.journalHead : journalHead;
  const latency = report?.evaluation ?? null;
  const delivery = report?.delivery ?? null;
  const judge = report?.judge ?? null;
  const active = Array.isArray(report?.watches)
    ? report.watches.filter((watch) => watch?.status === "active")
    : [];
  const needsJudge = active.some((watch) => watch.judgeRequired !== false);
  const decision = active.some((watch) => ["required", "optional"].includes(watch.decisionUse))
    ? report?.decision
    : null;
  const needsDecision = active.some((watch) => watch.decisionUse === "required");
  const compiles = report?.compiles ?? null;

  return html`<div class="watch-engine">
    ${health
      ? html`<div class=${`privacy-banner ${health.alarm ? "warning" : "success"}`} role="status">
          ${health.alarm ?? t("debug.watch.healthy")}
        </div>`
      : null}
    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.watch.engineTitle")}</h2>
      <div class="debug-queue-cards">
        ${health ? html`
          <${ReportCard} label=${t("debug.watch.active")} value=${health.active} />
          <${ReportCard} label=${t("debug.watch.paused")} value=${health.paused} />
          <${ReportCard} label=${t("debug.watch.stopped")} value=${health.stopped?.total ?? 0}
            tone=${health.stopped?.total > 0 ? "warning" : null} />` : null}
        ${liveness ? html`<${ReportCard}
          label=${t("debug.watch.lastEvaluated")}
          value=${liveness.lastEvaluatedAt ? formatPrivacyRelativeDate(Date.parse(liveness.lastEvaluatedAt)) : t("debug.watch.notSinceBoot")}
          tone=${liveness.stalled ? "warning" : null} />` : null}
        ${latency && latency.samples > 0 ? html`
          <${ReportCard} label=${t("debug.watch.evaluationP50")} value=${formatMs(latency.p50Ms)} />
          <${ReportCard} label=${t("debug.watch.evaluationP95")} value=${formatMs(latency.p95Ms)} />` : null}
      </div>
    </section>
    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.watch.journalTitle")}</h2>
      <div class="debug-queue-cards">
        ${head !== null && head !== undefined ? html`<${ReportCard} label=${t("debug.watch.journalHead")} value=${head} />` : null}
        ${Number.isFinite(report?.journalEvents) ? html`<${ReportCard} label=${t("debug.watch.journalEvents")} value=${report.journalEvents} />` : null}
        ${liveness?.journalHeadAt ? html`<${ReportCard} label=${t("debug.watch.journalHeadAt")} value=${formatPrivacyRelativeDate(Date.parse(liveness.journalHeadAt))} />` : null}
      </div>
    </section>
    ${compiles || judge || decision || delivery ? html`<section class="debug-section">
      <h2 class="debug-section-title">${t("debug.watch.workTitle")}</h2>
      <div class="debug-queue-cards">
        ${compiles ? html`<${ReportCard} label=${t("debug.watch.compiles")}
          value=${compiles.accepting === false ? t("debug.watch.compilesClosed", { count: compiles.running }) : compiles.running}
          tone=${compiles.accepting === false ? "warning" : null} />` : null}
        ${judge ? html`<${ReportCard} label=${t("debug.watch.judge")}
          value=${needsJudge && judge.loadable === false ? t("debug.watch.judgeUnavailable") : t("debug.watch.judgeCalls", { calls: judge.calls ?? 0, deferrals: judge.deferrals ?? 0 })}
          tone=${(needsJudge && judge.loadable === false) || judge.errors > 0 ? "warning" : null}
          note=${needsJudge && judge.loadable === false ? judge.reason ?? null : null} />` : null}
        ${decision ? html`<${ReportCard} label=${t("debug.watch.decision")}
          value=${decision.loadable ? t("debug.watch.decisionReady") : t("debug.watch.judgeUnavailable")}
          tone=${needsDecision && !decision.loadable ? "warning" : null}
          note=${!decision.loadable ? (needsDecision ? decision.reason ?? null : t("debug.watch.decisionFallback")) : null} />` : null}
        ${delivery ? html`<${ReportCard} label=${t("debug.watch.deliveryToday")}
          value=${t("debug.watch.deliveryOfCap", { attempted: delivery.attempted ?? 0, cap: delivery.dailyCap ?? "—" })} />` : null}
      </div>
    </section>` : null}
    <section class="debug-section">
      <h2 class="debug-section-title">${t("debug.watch.positionsTitle")}</h2>
      <p class="debug-section-sub">${t("debug.watch.positionsSub")}</p>
      ${watches.length === 0
        ? html`<div class="debug-empty">${tRich("debug.watch.noWatches", { cmd: html`<code>omnesis watch add</code>` })}</div>`
        : html`<ul class="watch-dag-picker">
            ${watches.map((watch) => {
              const href = watchTechnicalHref(watch.id);
              return html`<li key=${watch.id}>
                <a href=${href} onClick=${(event) => {
                  if (isModifiedClick(event)) return;
                  event.preventDefault();
                  navigate(href);
                }}>
                  <span class="watch-dag-picker-main">
                    <strong class="watch-dag-picker-title">${installedWatchSummary(watch)}</strong>
                    <span class="watch-dag-picker-meta">
                      ${installedWatchStatusLabel(watch.status)} ·${" "}
                      <${Liveness} watch=${watch} journalHead=${journalHead} />
                    </span>
                  </span>
                  <span class="privacy-row-chevron" aria-hidden="true">›</span>
                </a>
              </li>`;
            })}
          </ul>`}
    </section>
  </div>`;
}

/**
 * Whether this watch is holding anything, in one glance.
 *
 * A filled dot against a hollow one is the whole point: the list splits into
 * watches that are tracking something and watches sitting empty, before any
 * number is read. The count says how much, and the soonest deadline is the only
 * thing here that predicts behaviour — it is the difference between a watch
 * that will act on its own and one that can only react to what arrives.
 *
 * Deliberately not a health signal. An empty watch is the ordinary resting
 * state of one waiting for something to happen, so the hollow dot is dimmed
 * rather than coloured, and nothing here reorders the list.
 *
 * The count is of keys still holding something, which is usually the whole
 * population and sometimes less than it. Where it is less, the state tab lists
 * cells this line has just declined to count, so the difference is named on the
 * mark itself rather than left to look like a contradiction. Named in cells,
 * because cells are what that tab enumerates.
 */
function Liveness({ watch, journalHead }) {
  const live = installedWatchLiveness(watch, journalHead);
  const remembering = Math.max(0, live.cells - live.holdingCells);
  const kept =
    remembering === 0
      ? null
      : t("debug.watch.keptBookkeeping", { count: remembering, noun: t(remembering === 1 ? "debug.watch.cellIs" : "debug.watch.cellsAre") });
  return html`<span class="watch-liveness" title=${kept ?? ""}>
    ${/* The spaces are explicit because the template collapses a newline
          between two interpolations, which is how "15 armedtimers" happens. */
    live.holding
      ? html`<span class="watch-liveness-mark is-holding" aria-hidden="true">●</span>${" "}${live.keys >
        0
          ? `${live.keys} ${t(live.keys === 1 ? "debug.watch.keySingular" : "debug.watch.keyPlural")}`
          : // Holding a timer and no cell: a watch on a clock, which is the one
            // kind that acts with nothing arriving at all.
            t("debug.watch.armed")}`
      : html`<span class="watch-liveness-mark" aria-hidden="true">○</span>${" "}<span
            class="watch-liveness-idle"
            >${t("debug.watch.nothingLive")}</span
          >`}
    ${live.nextDueAt === null
      ? null
      : live.nextDueAt <= Date.now()
        ? html` ·${" "}<span
              class="watch-liveness-behind"
              title=${t("debug.watch.dueNowTitle")}
              >${t("debug.watch.dueNow")}</span
            >`
        : html` · <span title=${t("debug.watch.nextDueTitle")}
              >${t("debug.watch.nextDue", { when: formatPrivacyRelativeDate(live.nextDueAt) })}</span
            >`}
    ${live.behind === 0
      ? null
      : html` ·${" "}
          <span
            class="watch-liveness-behind"
            title=${t("debug.watch.behindTitle")}
            >${t("debug.watch.behindCount", { count: live.behind })}</span
          >`}
  </span>`;
}

// ── One watch's definition: the Technical tab ───────────────────────────────

/**
 * The Technical tab of one watch's page. `compileRunId`, when the watch was
 * compiled from a request, links how that compile went.
 */
export function WatchTechnicalView({ watchId, seq = null, compileRunId = null }) {
  const [watch, setWatch] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // What the right pane is showing: nothing, the watch as a whole, or one node.
  const [selection, setSelection] = useState(null);
  // The live state, as of one moment. Null until the first read returns, and
  // deliberately never replaced piecemeal — a snapshot is all or nothing.
  const [state, setState] = useState(null);
  const [stateError, setStateError] = useState(null);
  const [stateLoading, setStateLoading] = useState(true);
  // The key lens: which key the canvas is dimmed to, and the selector's filter.
  const [selectedKeyHash, setSelectedKeyHash] = useState(null);
  const [keyQuery, setKeyQuery] = useState("");
  const generation = useRef(0);
  const stateGeneration = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setSelection(null);
    getWatchV2Watch(watchId)
      .then((payload) => {
        if (generation.current !== current) return;
        const full = payload?.watch;
        if (!full?.dsl) throw new Error(t("debug.watch.missingDefinition"));
        setWatch(full);
        setError(null);
      })
      .catch((err) => {
        if (generation.current !== current) return;
        setWatch(null);
        setError(
          err?.status === 404 ? t("debug.watch.notFound") : errorMessage(err),
        );
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
    return () => {
      if (generation.current === current) generation.current += 1;
    };
  }, [watchId]);

  const refreshState = useCallback(() => {
    const current = ++stateGeneration.current;
    setStateLoading(true);
    getWatchV2WatchState(watchId)
      .then((payload) => {
        if (stateGeneration.current !== current) return;
        setState(readWatchStateSnapshot(payload));
        setStateError(null);
      })
      .catch((err) => {
        if (stateGeneration.current !== current) return;
        // The definition rendered, so the page is not broken — only the state
        // half of it is, and saying so beside the canvas is better than
        // replacing a readable graph with an error.
        setState(null);
        setStateError(errorMessage(err));
      })
      .finally(() => {
        if (stateGeneration.current === current) setStateLoading(false);
      });
  }, [watchId]);

  useEffect(() => {
    // A key selected on one watch means nothing on another.
    setSelectedKeyHash(null);
    setKeyQuery("");
    refreshState();
    return () => {
      stateGeneration.current += 1;
    };
  }, [refreshState]);

  useVisiblePoll(refreshState, 5_000, { enabled: seq === null });

  // Escape closes the pane, which is the reflex a slide-in panel earns. A pane
  // opened on an event closes by navigating, because that is where its
  // selection lives.
  useLayoutEffect(() => {
    if (!selection && seq === null) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      if (selection) setSelection(null);
      else navigate(watchTechnicalHref(watchId));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, seq, watchId]);

  // What the watch has done, and whichever event the path names. Selecting one
  // is a navigation, so arriving from a firing in the ledger and picking a row
  // here land in exactly the same state.
  const history = useWatchHistoryLens(watchId, seq);
  const auditHref = useWatchFiringAuditHref(watch, history.path);

  // A newly selected event opens the pane on itself. Without this the pane
  // would stay on whichever node was last clicked, and the evidence and
  // delivery — the half of a firing that is not on the canvas — would never
  // show.
  useEffect(() => {
    if (seq !== null) setSelection(null);
  }, [seq]);

  const read = useMemo(() => (watch ? readWatchDag(watch.dsl) : null), [watch]);
  const layout = useMemo(() => (read?.ok ? layoutWatchDag(read.dag) : null), [read]);
  // What each node's badge counts, which the key lens narrows. With a key
  // selected the reader has asked to see one key's slice, and a node still
  // reporting its whole population answers a question they stopped asking —
  // on a watch where every node holds every key, that badge is the only thing
  // on the canvas that would change, so leaving it whole makes selecting a key
  // look like it did nothing at all.
  const counts = useMemo(
    () =>
      new Map(
        (state?.nodes ?? []).map((node) => [
          node.id,
          selectedKeyHash ? cellsForKey(state, node.id, selectedKeyHash).length : node.count,
        ]),
      ),
    [state, selectedKeyHash],
  );
  // Null rather than an empty set when no key is selected: the canvas reads a
  // set as "dim everything outside this", and with no lens nothing is outside.
  const lit = useMemo(
    () =>
      selectedKeyHash && read?.ok ? litNodeIds(state, read.dag, selectedKeyHash) : null,
    [state, read, selectedKeyHash],
  );
  // The state read is what resolves an id to a name, and the history lens shows
  // the same keys on the same page — so it borrows the resolution rather than
  // printing ids beside the selector's names.
  const names = useMemo(() => watchStateNames(state), [state]);

  if (loading) return html`<${Loading} variant="detail" label=${t("debug.watch.loadingDef")} />`;
  if (error || !watch) {
    return html`<div class="debug-section">
      <div class="debug-error" role="alert">${error ?? t("debug.watch.couldNotRead")}</div>
    </div>`;
  }

  const compileHref = compileRunId
    ? `/portal/watches/compiles/${encodeURIComponent(compileRunId)}`
    : null;
  return html`<div class="debug-section watch-dag-view watch-technical">
    <p class="watch-technical-intro">
      <span>${t("debug.watch.technicalIntro")}</span>
      ${" "}<button type="button" class="watch-dag-header-button watch-technical-name"
        title=${t("debug.watch.inspectWatch")}
        onClick=${() => setSelection({ kind: "watch" })}><code>${watch.name}</code></button>
      ${compileHref
        ? html` · <a class="watch-link" href=${compileHref} onClick=${(event) => {
            if (isModifiedClick(event)) return;
            event.preventDefault();
            navigate(compileHref);
          }}>${t("debug.watch.compileTrace")}</a>`
        : null}
    </p>
    ${watch.note
      ? html`<div class="privacy-banner warning">
          ${installedWatchStatusLabel(watch.status)}: ${watch.note}
        </div>`
      : null}
    ${read.ok
      ? html`
          <${WatchStateBar}
            state=${state}
            error=${stateError}
            loading=${stateLoading}
            selectedKeyHash=${selectedKeyHash}
            query=${keyQuery}
            onQuery=${setKeyQuery}
            onSelectKey=${setSelectedKeyHash}
            onRefresh=${refreshState}
            onOpenWatch=${() => setSelection({ kind: "watch" })}
          />
          <${WatchDagCanvas}
            layout=${layout}
            selectedId=${selection?.kind === "node" ? selection.id : null}
            counts=${counts}
            dimmed=${lit}
            verdicts=${history.verdicts}
            names=${names}
            paneOpen=${selection !== null || history.path !== null}
            onSelect=${(id) => setSelection({ kind: "node", id })}
          />
          <${CanvasLegend} />
        `
      : html`<div class="watch-dag-unreadable">
          <div class="debug-error" role="alert">
            <strong>${t("debug.watch.cannotDrawTitle")}</strong> ${read.reason}
          </div>
          <p class="watch-pane-note">${t("debug.watch.cannotDrawNote")}</p>
          <${WatchRawJson} value=${watch.dsl} />
        </div>`}
    ${seq !== null && !history.loading && !history.path
      ? html`<div class="privacy-banner warning">${t("debug.watch.seqNotOnPage", { seq })}</div>`
      : null}
    <${WatchHistoryList} lens=${history} names=${names} onSelect=${() => setSelection(null)} />
    ${selection === null && history.path
      ? html`<${WatchHistoryPane}
          path=${history.path}
          auditHref=${auditHref}
          names=${names}
          lineage=${history.lineage}
          documents=${history.documents}
          exchanges=${history.exchanges}
          onClose=${() => navigate(watchTechnicalHref(watchId))}
        />`
      : html`<${WatchDagPane}
          selection=${selection}
          watch=${watch}
          dag=${read.ok ? read.dag : null}
          state=${state}
          selectedKeyHash=${selectedKeyHash}
          onSelectKey=${setSelectedKeyHash}
          onClose=${() => setSelection(null)}
        />`}
  </div>`;
}

/**
 * What the line styles mean. The three edge kinds carry different consequences
 * — an arm starts or advances a cell, a cancel kills one, a broadcast reaches
 * every live key at once — and none of that is guessable from a line.
 */
function CanvasLegend() {
  return html`<div class="watch-dag-legend">
    <span><i class="watch-dag-legend-line arm"></i>${t("debug.watch.legendArm")}</span>
    <span><i class="watch-dag-legend-line cancel"></i>${t("debug.watch.legendCancel")}</span>
    <span><i class="watch-dag-legend-line broadcast"></i>${t("debug.watch.legendBroadcast")}</span>
    <span><i class="watch-dag-legend-line sink"></i>${t("debug.watch.legendSink")}</span>
  </div>`;
}

function isModifiedClick(event) {
  return (
    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
  );
}
