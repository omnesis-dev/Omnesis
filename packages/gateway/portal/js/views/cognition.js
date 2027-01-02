// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Brain detail views share the grouped Debug navigation. Knowledge presents
// synthesis and evidence; operational views expose runs, lifecycle and controls.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { resolveSection } from "../lib/brain-sections.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
import { Fragment } from "preact";
import { BrainSplitView, InspectorClose, InspectorSections } from "./cognition-layout.js";
import { BrainOverview, BrainStatus } from "./cognition-overview.js";
import { ChatContext } from "./cognition-context.js";
import { QuestionIndex } from "./cognition-questions.js";
import { BackgroundReview } from "./cognition-review.js";
import { JsonCode } from "../components/json-code.js";
import { AssistantMarkdown } from "../components/agent/assistant-markdown.js";
import { runUsageLabel, TranscriptUsage } from "./cognition-run-usage.js";
import { TranscriptReading } from "./cognition-reading.js";
import { loopDeadlineLabel } from "./knowledge-loop-library.js";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { Segmented } from "../components/segmented.js";
import { LoadMore } from "../components/load-more.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { sourceIconUrl } from "../lib/format.js";
import { renderPart } from "../components/agent/parts.js";
import { transcriptEventsToTurns } from "./agent-reducer.js";
import {
  getKnowledgeNode,
  getCognitionLoopObservations,
  getCognitionLoopLedger,
  getCognitionLoopScheduled,
  getCognitionPulse,
  getCognitionNotes,
  getCognitionRun,
  getCognitionRunKinds,
  getCognitionRuns,
  getCognitionSpend,
  getCognitionMechanismSpend,
  getStatus,
  getCognitionTranscript,
} from "../api.js";
import { DocumentIcon } from "../components/document-icon.js";
import { DevAnnotateButton } from "../components/dev-annotate-button.js";
import { CalibrationTab } from "./cognition-calibration.js";
import { InterestTab } from "./cognition-interest.js";
import { KnowledgeMaintenanceTab } from "./cognition-maintenance.js";
import { KnowledgeTab } from "./cognition-knowledge.js";
import { BootstrapTab } from "./cognition-bootstrap.js";
import { DecisionCard, DecisionList } from "../components/decision-card.js";
import { ObservationsTab, observationStateColor } from "./cognition-observations.js";

// Developer mode for this page, mirrored from `CognitionView`'s `developer`
// prop so the per-item ⚑ annotate buttons in the detail panes and rows don't
// need prop-drilling through every tab. Set once at the top of each
// `CognitionView` render (synchronous, before children render); only ever true
// when the gateway runs with OMNESIS_DEV_MODE.
let pageDevMode = false;

/**
 * A per-item developer-annotation ⚑ for one cognition entity, or nothing when
 * not in developer mode. `target` is `{ targetType, targetId?, label? }`.
 */
export function annotate(target) {
  return pageDevMode ? html`<${DevAnnotateButton} target=${target} developer=${true} />` : null;
}

export { resolveSection };

export function cognitionPath(section, id) {
  if (section === "loops") return `/portal/debug/brain/knowledge${id ? `/${encodeURIComponent(id)}` : ""}?kind=loop`;
  return id
    ? `/portal/debug/brain/${section}/${encodeURIComponent(id)}`
    : `/portal/debug/brain/${section}`;
}

// ── Shared bits ──────────────────────────────────────────────────────

export function fmtTs(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return t("brain.activity.time.dateTime", { date: formatDate(d, {year:"numeric",month:"numeric",day:"numeric"}), time: formatTime(d, {hour:"numeric",minute:"2-digit",second:"2-digit"}) });
}

/**
 * Compact relative time, past or future: "12s ago", "3m 20s ago",
 * "in 2h 05m", "in 3d 4h". Two units max; the absolute time belongs in the
 * tooltip. Exported for tests.
 */
export function fmtRel(iso, nowMs = Date.now()) {
  if (!iso) return "—";
  const atMs = new Date(iso).getTime();
  if (Number.isNaN(atMs)) return String(iso);
  const diff = atMs - nowMs;
  const abs = Math.abs(diff);
  const s = Math.floor(abs / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  const unit = (name, value) => t(`brain.activity.time.${name}`, {value:formatNumber(value)});
  const pair = (first, second) => t("brain.activity.time.twoUnits", {first,second});
  let span;
  if (s < 60) span = unit("seconds",s);
  else if (m < 60) span = s % 60 && m < 10 ? pair(unit("minutes",m),unit("seconds",s%60)) : unit("minutes",m);
  else if (h < 24) span = m % 60 ? pair(unit("hours",h),unit("minutes",m%60)) : unit("hours",h);
  else span = h % 24 ? pair(unit("days",d),unit("hours",h%24)) : unit("days",d);
  return t(diff < 0 ? "brain.activity.time.ago" : "brain.activity.time.future", {span});
}

function fmt01(n) {
  return typeof n === "number" ? formatNumber(n, {minimumFractionDigits:2,maximumFractionDigits:2}) : "—";
}

function fmtTokens(n) {
  if (typeof n !== "number") return "—";
  if (n >= 1_000_000) return `${formatNumber(n/1_000_000,{minimumFractionDigits:1,maximumFractionDigits:1})}M`;
  if (n >= 10_000) return `${formatNumber(Math.round(n/1000))}k`;
  if (n >= 1_000) return `${formatNumber(n/1000,{minimumFractionDigits:1,maximumFractionDigits:1})}k`;
  return formatNumber(n);
}

// " · 38% cached" when the day's prompt tokens include cache hits; "" before
// the split existed (or when the provider returned no cache credit).
function cacheHitLabel(spendRow) {
  const read = spendRow.cacheReadTokens ?? 0;
  if (!read || !spendRow.promptTokens) return "";
  return t("brain.activity.cachedSuffix", {percent:formatNumber(Math.round((read/spendRow.promptTokens)*100))});
}

export function Pill({ color, children }) {
  return html`<span class="debug-pill" style=${`--pill-color:${color}`}>${children}</span>`;
}

function loopStateColor(state) {
  switch (state) {
    case "open": return "#86efac";
    case "snoozed": return "#fde68a";
    case "done": return "#93c5fd";
    case "dismissed": return "#cbd5e1";
    default: return "#94a3b8";
  }
}

/**
 * The queue's three stored statuses fanned out into the states an operator
 * actually distinguishes. A completed run the worth gate turned away
 * (`gateVerdict: "skip"`) is `gated`: it settled without an agent turn.
 * `pending` splits on the drainer's live word and the row's schedule:
 *   - running:   the drainer is executing it this instant (`run.running`);
 *   - retrying:  claimed at least once, soft-failed, waiting out back-off;
 *   - scheduled: never claimed, fire time in the future (a future check);
 *   - queued:    claimable now, waiting for the next drain tick.
 * Exported for tests.
 */
export function runDisplayStatus(run, nowMs = Date.now()) {
  if (run.status === "completed" && run.gateVerdict === "skip") return "gated";
  if (run.status !== "pending") return run.status; // completed | failed
  if (run.running) return "running";
  const due = run.nextAttemptAt ? new Date(run.nextAttemptAt).getTime() : 0;
  if (due > nowMs) return run.attempts > 0 ? "retrying" : "scheduled";
  return "queued";
}

const RUN_STATUS_COLOR = {
  running: "#7ee787",
  queued: "#fde68a",
  scheduled: "#93c5fd",
  retrying: "#fdba74",
  completed: "#86efac",
  gated: "#d2a8ff",
  failed: "#fca5a5",
};

function runStatusLabel(status) {
  return Object.hasOwn(RUN_STATUS_COLOR,status) ? t(`brain.activity.status.${status}`) : status;
}

function runStatusColor(displayStatus) {
  return RUN_STATUS_COLOR[displayStatus] ?? "#94a3b8";
}

/**
 * The one timestamp a run row should lead with, per display state: when it
 * fires (scheduled/retrying), when it settled (completed/gated/failed), when it
 * started (running) or entered the queue (queued). Exported for tests.
 */
export function runTimeLabel(run, nowMs = Date.now()) {
  switch (runDisplayStatus(run, nowMs)) {
    case "running":
      return { label: t("brain.activity.runs.started", {relative:fmtRel(run.lastAttemptAt, nowMs)}), iso: run.lastAttemptAt };
    case "scheduled":
      return { label: t("brain.activity.runs.fires", {relative:fmtRel(run.nextAttemptAt, nowMs)}), iso: run.nextAttemptAt };
    case "retrying":
      return { label: t("brain.activity.runs.retries", {relative:fmtRel(run.nextAttemptAt, nowMs)}), iso: run.nextAttemptAt };
    case "queued":
      return { label: t("brain.activity.runs.queued", {relative:fmtRel(run.enqueuedAt, nowMs)}), iso: run.enqueuedAt };
    case "failed": {
      const iso = run.completedAt ?? run.lastAttemptAt;
      return { label: t("brain.activity.runs.failedTime", {relative:fmtRel(iso, nowMs)}), iso };
    }
    case "gated":
      return { label: t("brain.activity.runs.gated", {relative:fmtRel(run.completedAt, nowMs)}), iso: run.completedAt };
    default:
      return { label: t("brain.activity.runs.completedTime", {relative:fmtRel(run.completedAt, nowMs)}), iso: run.completedAt };
  }
}

// A clickable entity id. `kind` names the target so the link points at the
// right surface — cross-entity navigation is the whole point of this view.
function entityHref(kind, id) {
  switch (kind) {
    case "loop": return cognitionPath("loops", id);
    case "run": return cognitionPath("runs", id);
    case "observation": return cognitionPath("observations", id);
    case "temporal-annotation": return `/portal/debug/calendar/${encodeURIComponent(id)}`;
    case "doc": return `/portal/doc/${encodeURIComponent(id)}`;
    case "person": return `/portal/people/${encodeURIComponent(id)}`;
    default: return "#";
  }
}

export function EntityId({ kind, id }) {
  if (!id) return html`<span class="cognition-id-empty">—</span>`;
  const href = entityHref(kind, id);
  return html`<a
    class="cognition-id"
    href=${href}
    title=${`${kind}: ${id}`}
    onClick=${(e) => {
        if ((e.button != null && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); navigate(href);
      }}
  >${["loop", "observation"].includes(kind) && html`<${KnowledgeIcon} kind=${kind} />`}${id}</a>`;
}

// A person reference rendered as its name linking to the person page. The
// backend enriches loop person refs to { id, name }; a value that resolves
// to no person (a legacy raw email) keeps name null and renders as plain
// dim text — a dead person link would 404. A plain-string ref (older
// response shape) falls back to the bare-id link.
function PersonChip({ person }) {
  if (typeof person === "string") return html`<${EntityId} kind="person" id=${person} />`;
  const id = person?.id;
  if (!id) return html`<span class="cognition-id-empty">—</span>`;
  if (!person.name) {
    return html`<span
      class="cognition-person-unresolved"
      title=${t("debug.cognition.matchesNoPerson")}
    >${id}</span>`;
  }
  const href = entityHref("person", id);
  return html`<a
    class="cognition-person-chip"
    href=${href}
    title=${`person: ${id}`}
    onClick=${(e) => {
        if ((e.button != null && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); navigate(href);
      }}
  >${person.name}</a>`;
}

// A list of person chips. Empty renders a dash. Exported for the
// structural render test.
export function PersonList({ people }) {
  if (!people || people.length === 0) return html`<span class="cognition-id-empty">—</span>`;
  return html`<span class="cognition-idlist">
    ${people.map(
      (p) => html`<${PersonChip} key=${typeof p === "string" ? p : p.id} person=${p} />`,
    )}
  </span>`;
}

// A list of clickable ids (loops / people / …). Empty renders a dash.
export function IdList({ kind, ids }) {
  if (!ids || ids.length === 0) return html`<span class="cognition-id-empty">—</span>`;
  return html`<span class="cognition-idlist">
    ${ids.map((id) => html`<${EntityId} key=${id} kind=${kind} id=${id} />`)}
  </span>`;
}

// A linked document reference rendered as its picture or source icon + title,
// still linking to the doc page. The icon comes from the source registry via
// `sourceIconUrl` (no hardcoded per-source glyphs); a doc whose enrichment
// is missing — a deleted document, or a plain-string id — falls back to the
// bare-id link, exactly like every other id in this view.
export function DocChip({ doc }) {
  const id = typeof doc === "string" ? doc : doc?.id;
  if (!id) return html`<span class="cognition-id-empty">—</span>`;
  const title = typeof doc === "string" ? null : doc?.title;
  const sourceType = typeof doc === "string" ? null : doc?.sourceType;
  if (!title) return html`<${EntityId} kind="doc" id=${id} />`;
  const href = entityHref("doc", id);
  const iconUrl = sourceType ? sourceIconUrl(sourceType) : null;
  return html`<a
    class="cognition-doc-chip"
    href=${href}
    title=${`doc: ${id}`}
    onClick=${(e) => {
      e.preventDefault();
      navigate(href);
    }}
  >
    <${DocumentIcon}
      documentId=${id}
      icon=${iconUrl
        ? html`<img class="source-icon" src=${iconUrl} alt=${sourceType} />`
        : html`<span class="cognition-doc-icon-fallback" aria-hidden="true">📄</span>`}
    />
    <span class="cognition-doc-chip-title">${title}</span>
  </a>`;
}

// A vertical list of document chips ([icon] title), each linking to the doc
// page. Empty renders a dash. Exported for the structural render test.
export function DocList({ docs }) {
  if (!docs || docs.length === 0) return html`<span class="cognition-id-empty">—</span>`;
  return html`<span class="cognition-doclist">
    ${docs.map(
      (doc) => html`<${DocChip} key=${typeof doc === "string" ? doc : doc.id} doc=${doc} />`,
    )}
  </span>`;
}

// One labelled field row in a detail pane.
export function Field({ label, children }) {
  return html`
    <div class="cognition-field">
      <div class="cognition-field-label">${label}</div>
      <div class="cognition-field-value">${children}</div>
    </div>
  `;
}

// The two-column master-detail frame shared by runs and observations.
export function MasterDetail({ list, detail }) {
  return html`
    <${BrainSplitView} selected=${!!detail} className="cognition-master-detail">
      <div class="cognition-list">${list}</div>
      <div class="cognition-detail">${detail}</div>
    </${BrainSplitView}>
  `;
}

export function ListRow({ section, id, selected, children, className = "" }) {
  const href = cognitionPath(section, id);
  return html`
    <a
      class=${`cognition-row${selected ? " selected" : ""} ${className}`.trim()}
      href=${href}
      aria-current=${selected ? "page" : undefined}
      onClick=${(e) => {
        if ((e.button != null && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); navigate(href);
      }}
    >${children}</a>
  `;
}

// A generic async loader: runs `fetcher` on `deps` change, exposes
// {data, error, loading, reload}. Keeps every section's fetch boilerplate
// small. A `deps` change (a different entity selected, a filter switched)
// drops the old data and shows the loading state — stale rows must never
// masquerade as the new selection; a `reload` tick refreshes in place —
// what the pollers need so auto-refresh never blanks the pane.
export function useLoader(fetcher, deps) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const depsKey = JSON.stringify(deps);
  const lastDepsKey = useRef(depsKey);
  const inFlight = useRef(false);
  useEffect(() => {
    let cancelled = false;
    inFlight.current = true;
    const depsChanged = lastDepsKey.current !== depsKey;
    lastDepsKey.current = depsKey;
    if (depsChanged || nonce === 0) {
      setData(null);
      setLoading(true);
    }
    setError(null);
    let request;
    try { request = fetcher(); } catch (err) { request = Promise.reject(err); }
    Promise.resolve(request)
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.message ?? String(err));
          setLoading(false);
        }
      })
      // A polling tick must not abandon a request slower than the interval:
      // otherwise every response can be discarded and the view never loads.
      .finally(() => { if (!cancelled) inFlight.current = false; });
    return () => { cancelled = true; inFlight.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depsKey, nonce]);
  return { data, error, loading, reload: () => { if (!inFlight.current) setNonce((n) => n + 1); } };
}

// Re-run `reload` every `ms` while the document is visible. The interval
// keeps ticking when hidden but skips the fetch, so backgrounded tabs stay
// cheap and the next visible tick catches up.
export function useAutoReload(reload, ms) {
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, ms);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ms]);
}

/**
 * `suppressed` hides the raw error when something on the page already explains
 * it in words. Every one of these routes 404s while the Brain is inactive, and
 * three copies of a raw JSON body beside a notice that says "Omnesis Brain is
 * not running" teaches nothing the notice has not already said — it just makes
 * an expected state look broken.
 */
export function LoadState({ loading, error, suppressed, onRetry }) {
  if (error && !suppressed) {
    const detail = error instanceof Error ? error.message : String(error);
    return html`<div class="debug-error" role="alert"><p>${detail}</p>${onRetry && html`<button class="kn-button" onClick=${onRetry}>${t("brain.activity.retry")}</button>`}</div>`;
  }
  if (loading) return html`<${Loading} label=${t("brain.activity.loading")} />`;
  return null;
}

// ── Brain feature gate ─────────────────────────────────────────────
//
// Read-only `/admin/brain/*` history serves whenever the feature is
// visible, even while the Brain is inactive (no usable model) — past loops, runs, observations and notes are audit history, not
// live engine state. So each tab that reads them checks `GET /status`
// first: when the gate says inactive the tab renders its stored items
// beneath the notice below instead of hiding them; on an empty store the
// notice stands alone. Endpoint errors are always shown — with history
// served, a failure is real (the gateway itself is unreachable), never
// an expected 404.
/**
 * Read the Brain gate verdict out of a `GET /status` payload. `null` is
 * "unknown" (still loading or predates the field) — never blocked, so
 * the tab renders normally until the verdict arrives. Exported for tests.
 */
export function brainGateFromStatus(data) {
  const gate = data?.brain ?? null;
  return { brainGate: gate, brainBlocked: gate !== null && gate.active === false };
}

// One shared poll of the gate verdict per mounted tab on the 60s gate
// cadence, so a model removed mid-session flips the tab to the disabled
// wording without a refresh.
export function useBrainGate() {
  const gate = useLoader(() => getStatus(), []);
  useAutoReload(gate.reload, 60_000);
  const { brainGate, brainBlocked } = brainGateFromStatus(gate.data);
  return { gate, brainGate, brainBlocked };
}

// ── The pulse — one shared poll of the agent's live state ────────────
//
// Run health and the Running filter share one live snapshot. The complete
// active set comes from the drainer, independently of historical list pagination.

const PULSE_MS = 15_000;

function useCognitionPulse() {
  const { data, error, loading, reload } = useLoader(getCognitionPulse, []);
  useAutoReload(reload, PULSE_MS);
  const counts = data?.counts ?? {};
  return {
    ready: data !== null,
    error,
    loading,
    reload,
    running: data?.runningRuns ?? [],
    upcoming: data?.upcomingRuns ?? [],
    recentSettled: data?.recentSettledRuns ?? [],
    queuedCount: counts.queuedRuns ?? 0,
    bufferedWakeCount: counts.bufferedWakes ?? 0,
    upcomingCount: counts.upcomingRuns ?? 0,
    failed24hCount: counts.failedRuns24h ?? 0,
  };
}

// ── Trigger rendering (runs and their details) ────────────────────

/** Keep the same short batch reference as the batch catalogue. The inspector
 * keeps the complete linked IDs and the original wire trigger. */
export function runHeadline(run) {
  const { trigger } = run;
  if (!trigger || trigger.type === "unknown") return t("debug.cognition.triggerUnavailable");
  switch (trigger.type) {
    case "data":
      return trigger.docId
        ? t("debug.cognition.triggerDataDoc", { docId: trigger.docId, event: trigger.event ? ` (${trigger.event})` : "" })
        : t("debug.cognition.triggerDataThread");
    case "daily-source": return t("debug.cognition.triggerDailySource", { sourceId: trigger.sourceId });
    case "daily-mayday": return t("debug.cognition.triggerDailyMayday", { date: trigger.date });
    case "daily-digest": return t("debug.cognition.triggerDailyDigest", { date: trigger.date });
    case "scheduled": return trigger.prompt;
    case "decay-check": return t("brain.runs.loop", { id: trigger.loopId.slice(-8) });
    case "feedback": return t("debug.cognition.triggerFeedback");
    case "provenance-recheck": return t("debug.cognition.triggerProvenanceRecheck", { kind: trigger.dependentKind, id: trigger.dependentId });
    case "knowledge-maintenance":
      return trigger.batchId
        ? t("brain.runs.review", { batch: t("brain.activity.maintenance.batchId", { id: trigger.batchId.slice(-8) }) })
        : t("debug.cognition.triggerKnowledgeMaintenance");
    case "synthesis-noticing": return t("brain.runs.patterns") + (trigger.date ? ` · ${trigger.date}` : "");
    case "synthesis-collision": return t("brain.runs.overlap", { number: formatNumber((trigger.loopIds?.length ?? 0) + (trigger.temporalAnnotationIds?.length ?? 0)) });
    case "synthesis-annotation-contradiction": return t("brain.runs.conflict", { number: formatNumber(trigger.annotationIds?.length ?? 0) });
    case "sweep": return t("debug.cognition.triggerSweep", { sweepId: trigger.sweepId, date: trigger.date ? ` (${trigger.date})` : "" });
    case "bootstrap": return trigger.docId ? t("debug.cognition.triggerBootstrapDoc", { docId: trigger.docId }) : t("debug.cognition.triggerBootstrap");
    case "verification": return t("debug.cognition.triggerReverify", { count: (trigger.annotationIds ?? []).length });
    case "merge-adjudication": return t("debug.cognition.triggerMergeCandidate", { candidateId: trigger.candidateId });
    case "notes-compaction": return trigger.reason ? t("debug.cognition.triggerNotesCompactionReason", { reason: trigger.reason }) : t("debug.cognition.triggerNotesCompaction");
    case "subscription-compile": return t("debug.cognition.triggerWatchCompile", { request: trigger.request });
    default: return t("debug.cognition.triggerUnavailable");
  }
}

function TriggerDetail({ trigger }) {
  if (!trigger || trigger.type === "unknown") {
    return html`<span class="cognition-id-empty">${t("debug.cognition.triggerDetailUnavailable")}</span>`;
  }
  switch (trigger.type) {
    case "data":
      if (!trigger.docId) return html`${t("debug.cognition.triggerDetailThreadUnknown")}`;
      // The detail endpoint enriches the doc to { id, title, sourceType }
      // (source icon + title chip); a bare id degrades to the id link.
      return html`${t("debug.cognition.triggerDetailDocument")}<${DocChip} doc=${trigger.doc ?? trigger.docId} />${
        trigger.event ? html` · ${trigger.event}` : ""}${
        trigger.diff ? t("debug.cognition.triggerDetailDiff", { added: trigger.diff.added, removed: trigger.diff.removed }) : ""}`;
    case "daily-source":
      return html`${t("debug.cognition.triggerDetailSource")}<code>${trigger.sourceId}</code>${
        trigger.dateFrom ? html` · ${trigger.dateFrom} → ${trigger.dateTo}` : ""}`;
    case "daily-mayday":
      return html`${t("debug.cognition.triggerDetailMayday", { date: trigger.date })}`;
    case "daily-digest":
      return html`${t("debug.cognition.triggerDetailDigest", { date: trigger.date })}`;
    case "scheduled":
      return html`${t("debug.cognition.triggerDetailScheduledPrompt")}<span style="white-space:pre-wrap;">${trigger.prompt}</span>`;
    case "decay-check":
      return html`${t("debug.cognition.triggerDetailDecayCheck")}<${EntityId} kind="loop" id=${trigger.loopId} />`;
    case "feedback":
      return html`${t("debug.cognition.triggerDetailFeedback")}`;
    case "provenance-recheck":
      return html`${t("debug.cognition.triggerDetailProvenanceRecheck", { kind: trigger.dependentKind })}<${EntityId} kind=${trigger.dependentKind} id=${trigger.dependentId} />`;
    case "knowledge-maintenance":
      return trigger.batchId
        ? html`<a href=${cognitionPath("maintenance", trigger.batchId)} title=${trigger.batchId}>${t("debug.cognition.inspectBatch")}</a> ${t("brain.index.batch")}`
        : html`${t("debug.cognition.triggerKnowledgeMaintenance")}`;
    case "synthesis-noticing":
      return html`${t("debug.cognition.triggerDetailNoticing", { date: trigger.date ? ` · ${trigger.date}` : "" })}`;
    case "synthesis-collision":
      return html`${t("debug.cognition.triggerDetailCollisionOver")}${
        [...(trigger.loopIds ?? []), ...(trigger.temporalAnnotationIds ?? [])].map((id) => html`<${EntityId} kind=${(trigger.loopIds ?? []).includes(id) ? "loop" : "temporal-annotation"} id=${id} /> `)
      }`;
    case "synthesis-annotation-contradiction":
      return html`${t("debug.cognition.triggerDetailContradiction")}${trigger.store ? t("debug.cognition.triggerDetailStore", { store: trigger.store }) : ""}${t("debug.cognition.triggerDetailOver")}${
        (trigger.annotationIds ?? []).map((id) => html`<code>${id}</code> `)
      }`;
    case "sweep":
      return html`${t("debug.cognition.triggerDetailSweep")}<code>${trigger.sweepId}</code>${trigger.date ? html` · ${trigger.date}` : ""}`;
    case "bootstrap":
      return trigger.docId
        ? html`${t("debug.cognition.triggerDetailBootstrapDoc")}<${DocChip} doc=${trigger.doc ?? trigger.docId} />`
        : html`${t("debug.cognition.triggerDetailBootstrapPass")}`;
    case "verification":
      return html`${t("debug.cognition.triggerDetailReverification")}${trigger.store ? t("debug.cognition.triggerDetailStore", { store: trigger.store }) : ""}${t("debug.cognition.triggerDetailOver")}${
        (trigger.annotationIds ?? []).map((id) => html`<code>${id}</code> `)
      }`;
    case "notes-compaction":
      return html`${t("debug.cognition.triggerNotesCompaction")}${trigger.reason ? html` · ${trigger.reason}` : ""}`;
    case "subscription-compile":
      return html`${t("debug.cognition.triggerDetailSubCompileBy", { authoredBy: trigger.authoredBy })}${
        trigger.compileOnly ? t("debug.cognition.triggerDetailSubCompilePreview") : ""}${
        trigger.path === "single-shot" ? t("debug.cognition.triggerDetailSubCompileSingleShot") : ""}${
        trigger.attempts > 1 ? t("debug.cognition.triggerDetailSubCompileAttempts", { attempts: trigger.attempts }) : ""}${
        t("debug.cognition.triggerDetailSubCompileRequest")}<span style="white-space:pre-wrap;">${trigger.request}</span>${
        trigger.replaces
          ? html`${t("debug.cognition.triggerDetailSubCompileRewrites")}<code>${trigger.replaces}</code>`
          : ""}${
        (trigger.refusalCodes ?? []).length > 0
          ? t("debug.cognition.triggerDetailSubCompileRefused", { codes: (trigger.refusalCodes ?? []).join(", ") })
          : ""}`;
    default:
      return html`<code>${JSON.stringify(trigger)}</code>`;
  }
}

// ── Agent health and spend ───────────────────────────────────────────

export function StatCard({ label, value, sub, tone }) {
  return html`
    <div class="cognition-card">
      <div class="debug-card-label">${label}</div>
      <div class=${`debug-card-value${tone ? ` cognition-card-${tone}` : ""}`}>${value}</div>
      ${sub && html`<div class="cognition-card-sub">${sub}</div>`}
    </div>
  `;
}

// Fold per-(day, mechanism, model) spend rows into one row per mechanism
// (runs + prompt/completion token totals), biggest spender first. The gateway
// supplies each mechanism's display label; fall back to the raw id so a row
// from a build the server labels differently still renders.
export function aggregateSpendByMechanism(rows) {
  const byMechanism = new Map();
  for (const row of rows) {
    const agg = byMechanism.get(row.mechanism) ?? {
      mechanism: row.mechanism,
      label: row.mechanismLabel || row.mechanism,
      runs: 0,
      tokens: 0,
    };
    agg.runs += row.runs;
    agg.tokens += row.promptTokens + row.completionTokens;
    byMechanism.set(row.mechanism, agg);
  }
  return [...byMechanism.values()].sort((a, b) => b.tokens - a.tokens);
}

function RunHealthSummary({ pulse }) {
  const spend = useLoader(() => getCognitionSpend({ days: 1 }), []);
  const mechanismSpend = useLoader(() => getCognitionMechanismSpend({ days: 14 }), []);
  useAutoReload(spend.reload, 60_000);
  useAutoReload(mechanismSpend.reload, 60_000);
  // The endpoint returns the most recent recorded day, which may be in the past.
  const latest = spend.error ? null : spend.data?.items?.[0];
  const spendByMechanism = aggregateSpendByMechanism(mechanismSpend.data?.rows ?? []);
  return html`<section class="brain-run-health" aria-label=${t("brain.activity.runs.health")}>
    <${LoadState} loading=${!pulse.ready && pulse.loading} error=${pulse.error || spend.error} />
    <dl class="brain-run-metrics" aria-label=${t("brain.activity.runs.queueUsage")}>
      <div><dt>${t("brain.activity.running")}</dt><dd>${pulse.ready && !pulse.error ? formatNumber(pulse.running.length) : "—"}</dd></div>
      <div><dt>${t("brain.activity.ready")}</dt><dd>${pulse.ready && !pulse.error ? formatNumber(pulse.queuedCount) : "—"}</dd></div>
      <div><dt>${t("brain.activity.scheduled")}</dt><dd>${pulse.ready && !pulse.error ? formatNumber(pulse.upcomingCount) : "—"}</dd></div>
      <div><dt>${t("brain.activity.failedDay")}</dt><dd>${pulse.ready && !pulse.error ? formatNumber(pulse.failed24hCount) : "—"}</dd></div>
      <div>
        <dt>${t("brain.activity.tokens")}${latest && ` · ${formatDate(latest.day, { timeZone: "UTC", dateStyle: "medium" })}`}</dt>
        <dd title=${latest ? t("brain.activity.runs.spendTitle", {count:latest.runs,number:formatNumber(latest.runs),cache:cacheHitLabel(latest),day:latest.day}) : t("brain.activity.runs.noSpendTitle")}>
          ${latest ? fmtTokens(latest.promptTokens + latest.completionTokens) : spend.loading || spend.error ? "—" : "0"}
        </dd>
      </div>
    </dl>
      <section class="brain-usage-breakdown" aria-label=${t("brain.activity.runs.breakdown")}>
        <details>
          <summary>${t("brain.activity.runs.breakdown")} <span>${t("brain.activity.runs.recordedDays")}</span></summary>
          <p class="brain-run-explanation">${t("brain.runs.spend")}</p>
          <${LoadState} loading=${mechanismSpend.loading} error=${mechanismSpend.error} onRetry=${mechanismSpend.reload} />
          ${!mechanismSpend.loading && !mechanismSpend.error && (spendByMechanism.length === 0
          ? html`<p class="brain-usage-empty">${t("brain.activity.runs.noSpend")}</p>`
          : html`
            <div class="debug-table-scroll" role="region" aria-label=${t("brain.activity.runs.table")} tabindex="0"><table class="debug-table">
              <thead>
                <tr><th>${t("brain.activity.runs.mechanism")}</th><th class="num">${t("brain.activity.runs")}</th><th class="num">${t("brain.activity.tokens")}</th></tr>
              </thead>
              <tbody>
                ${spendByMechanism.map(
                  (m) => html`
                    <tr key=${m.mechanism}>
                      <td title=${m.mechanism}>${m.label}</td>
                      <td class="num">${formatNumber(m.runs)}</td>
                      <td class="num">${fmtTokens(m.tokens)}</td>
                    </tr>
                  `,
                )}
              </tbody>
            </table></div>
          `)}
        </details>
      </section>
  </section>`;
}

// ── Loops ────────────────────────────────────────────────────────────

function KnowledgeOwnerLink({ id }) {
  const page = useLoader(() => getKnowledgeNode(id), [id]);
  return page.data && !page.error ? html`<p><a href=${`/portal/debug/brain/knowledge/${encodeURIComponent(id)}`}><${KnowledgeIcon} kind=${page.data.kind} /> ${t("debug.cognition.readSynthesisEvidence")}</a></p>` : null;
}

export function LoopDetail({ id, readLoop, embedded = false, synthesisText = null }) {
  const { data, error, loading } = useLoader(
    readLoop,
    [id],
  );
  const observationPage = useCursorPage({
    resetKey: `loop-observations:${id}`,
    pageSize: 25,
    loadPage: ({ limit, cursor }) => getCognitionLoopObservations(id, { limit, cursor }),
  });
  const ledgerPage = useCursorPage({
    resetKey: `loop-ledger:${id}`,
    pageSize: 25,
    loadPage: ({ limit, cursor }) => getCognitionLoopLedger(id, { limit, cursor }),
    itemKey: (entry) => entry.seq,
  });
  const scheduledPage = useCursorPage({
    resetKey: `loop-scheduled:${id}`,
    pageSize: 25,
    loadPage: ({ limit, cursor }) => getCognitionLoopScheduled(id, { limit, cursor }),
  });
  if (loading || error) return html`<div style="padding:8px;"><${LoadState} loading=${loading} error=${error} /></div>`;
  const { loop, provenance } = data;
  const observations = observationPage.items;
  const ledger = ledgerPage.items;
  const scheduledRuns = scheduledPage.items;
  return html`
    <div class="cognition-detail-body">
      <div class="cognition-detail-titlebar">
        ${!embedded && html`<h2 class="cognition-detail-title">${loop.title || t("debug.cognition.untitled")}</h2>`}
        ${annotate({ targetType: "open_loop", targetId: loop.id, label: loop.title || t("debug.cognition.loopFallbackLabel", { id: loop.id }) })}
      </div>
      ${!embedded && html`<div style="margin-bottom:12px;"><${Pill} color=${loopStateColor(loop.state)}>${loop.state}</${Pill}></div>`}
      ${!embedded && html`<${KnowledgeOwnerLink} id=${loop.id} />`}
      ${(!embedded || (loop.description ?? "").trim() !== (synthesisText ?? "").trim()) && html`<${Field} label="Description">${loop.description || "—"}</${Field}>`}
      ${!embedded && html`<${Field} label="Deadline">${loopDeadlineLabel(loop.deadline)}</${Field}>`}
      <${Field} label="Created by run"><${EntityId} kind="run" id=${loop.createdByRun} /></${Field}>
      <${Field} label="Actors"><${PersonList} people=${loop.actors} /></${Field}>
      <${Field} label=${t("brain.activity.observations.provenance")}
        ><${ArtifactProvenance} provenance=${provenance}
      /></${Field}>
      <${Field} label="Involved"><${PersonList} people=${loop.involved} /></${Field}>
      <${Field} label="Documents"><${DocList} docs=${loop.docs} /></${Field}>
      <${Field} label="Blocked by"><${IdList} kind="loop" ids=${loop.blockedBy} /></${Field}>
      <${Field} label=${t("brain.activity.created")}>${fmtTs(loop.createdAt)}</${Field}>
      <${Field} label="Last update">${fmtTs(loop.lastUpdate)}</${Field}>

      <h3 class="cognition-section">${t("debug.cognition.sectionObservations", { count: observations.length, loaded: observationPage.isPartial ? t("debug.cognition.loadedSuffix") : "" })}</h3>
      <${LoadState} loading=${observationPage.loading} error=${observationPage.error} />
      ${observationPage.loaded && observations.length === 0
        ? html`<div class="debug-empty">${t("debug.cognition.noLoopObservations")}</div>`
        : observations.map((o) => html`
          <div key=${o.id} class="cognition-inline-row">
            <${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}>
            <a href=${cognitionPath("observations", o.id)} onClick=${(e) => { e.preventDefault(); navigate(cognitionPath("observations", o.id)); }}>${o.summary || t("brain.activity.observations.untitled")}</a>
          </div>
        `)}
      <${LoadMore}
        hasMore=${observationPage.hasMore}
        loading=${observationPage.loadingMore}
        error=${observationPage.loadMoreError}
        onLoadMore=${observationPage.loadMore}
        label=${t("brain.activity.loadObservations")}
      />

      <h3 class="cognition-section">${t("debug.cognition.sectionScheduledChecks", { count: scheduledRuns.length, loaded: scheduledPage.isPartial ? t("debug.cognition.loadedSuffix") : "" })}</h3>
      <${LoadState} loading=${scheduledPage.loading} error=${scheduledPage.error} />
      ${scheduledPage.loaded && scheduledRuns.length === 0
        ? html`<div class="debug-empty">${t("debug.cognition.noneQueued")}</div>`
        : scheduledRuns.map((r) => html`
          <div key=${r.id} class="cognition-inline-row">
            <span class="cognition-inline-row-sub" title=${fmtTs(r.fireAt)}>${t("debug.cognition.timeFires", { rel: fmtRel(r.fireAt) })}</span>
            <${EntityId} kind="run" id=${r.id} />
          </div>
        `)}
      <${LoadMore}
        hasMore=${scheduledPage.hasMore}
        loading=${scheduledPage.loadingMore}
        error=${scheduledPage.loadMoreError}
        onLoadMore=${scheduledPage.loadMore}
        label=${t("debug.cognition.loadMoreScheduledChecks")}
      />

      <h3 class="cognition-section">${t("debug.cognition.sectionLedger", { count: ledger.length, loaded: ledgerPage.isPartial ? t("debug.cognition.loadedSuffix") : "" })}</h3>
      <${LoadState} loading=${ledgerPage.loading} error=${ledgerPage.error} />
      ${ledgerPage.loaded && ledger.length === 0
        ? html`<div class="debug-empty">${t("debug.cognition.noLedgerEntries")}</div>`
        : html`<div class="cognition-ledger">
          ${ledger.map((e) => html`
            <div key=${e.seq} class="cognition-ledger-entry">
              <div class="cognition-ledger-meta">
                #${e.seq} · ${fmtTs(e.at)} · ${t("debug.cognition.ledgerRun")}<${EntityId} kind="run" id=${e.runId} />
              </div>
              <div class="cognition-ledger-note">${e.note}</div>
            </div>
          `)}
        </div>`}
      <${LoadMore}
        hasMore=${ledgerPage.hasMore}
        loading=${ledgerPage.loadingMore}
        error=${ledgerPage.loadMoreError}
        onLoadMore=${ledgerPage.loadMore}
        label=${t("debug.cognition.loadMoreLedgerEntries")}
      />
      <section class="debug-operations-advanced"><h3 class="cognition-section">Advanced</h3>
      <${Field} label=${t("brain.activity.id")}><span class="cognition-mono">${loop.id}</span></${Field}>
      <${Field} label="Confidence">${fmt01(loop.confidence)}</${Field}>
      ${!embedded && html`<${Field} label="Importance">${fmt01(loop.importance)}</${Field}>`}
      <${Field} label="Last decay check">${fmtTs(loop.lastDecayCheck)}</${Field}>
      <${Field} label="Decay checks">${loop.decayCheckCount}</${Field}>
      </section>
    </div>
  `;
}

// ── Runs (the whole queue: running / queued / scheduled / history) ───

export const runViewFilterOptions = (runningCount) => [
  { value: "all", get label() { return t("brain.activity.all"); } },
  { value: "running", label: t("brain.activity.runs.runningFilter", {number:formatNumber(runningCount)}) },
  { value: "upcoming", get label() { return t("brain.activity.runs.upcoming"); } },
  { value: "completed", get label() { return t("brain.activity.runs.completed"); } },
  { value: "failed", get label() { return t("brain.activity.runs.failed"); } },
];
/** Pulse rows are the complete live set, not a filtered historical page. */
export function runningRunsForKind(running, kind) {
  return kind === "all" ? running : running.filter((run) => run.kind === kind);
}

const ALL_RUN_KINDS_FILTER = { value: "all", get label() { return t("brain.activity.runs.allKinds"); } };

/**
 * A real filter change leaves run-detail mode and returns to the runs index.
 * Clicking an already-active segment is a no-op, and the list route has
 * nothing to clear. Exported for tests.
 */
export function runFilterChangePath(selectedId, currentValue, nextValue) {
  return selectedId && currentValue !== nextValue ? cognitionPath("runs") : null;
}

/**
 * Apply one run-filter change. The setter runs before route replacement so the
 * chosen filter survives the detail-to-list render. Exported for tests.
 */
export function applyRunFilterChange(selectedId, currentValue, nextValue, setValue) {
  if (currentValue === nextValue) return false;
  setValue(nextValue);
  const path = runFilterChangePath(selectedId, currentValue, nextValue);
  if (path) replaceRoute(path);
  return true;
}

/** Build the kind control directly from the canonical server descriptors. */
export function runKindFilterOptions(definitions) {
  return [
    { ...ALL_RUN_KINDS_FILTER, label: t("debug.cognition.filterAllKinds") },
    ...definitions.map(({ kind: value, label }) => ({ value, label })),
  ];
}

/** Explanation shown only for a concrete queue kind, never for t("brain.activity.runs.allKinds"). */
export function RunKindDescription({ definition }) {
  if (!definition) return null;
  return html`<p class="debug-sub cognition-run-kind-description" aria-live="polite">
    <strong>${t("brain.activity.runs.kindDescription", {kind:definition.label})}</strong> ${definition.kind === "synthesis" ? t("brain.runs.synthesis") : definition.description}
  </p>`;
}

/**
 * A small note beside a run's kind when the worth gate let it through or
 * could not judge it. A skip needs no marker: the row's status is `gated`.
 * Exported for tests.
 */
export function GateMarker({ verdict }) {
  if (verdict === "pass") {
    return html`<span class="cognition-gate-marker" title=${t("brain.activity.runs.worthTitle")}>${t("brain.activity.runs.worth")}</span>`;
  }
  if (verdict === "unavailable") {
    return html`<span class="cognition-gate-marker cognition-gate-marker--warn" title=${t("brain.activity.runs.unjudgedTitle")}>${t("brain.activity.runs.unjudged")}</span>`;
  }
  return null;
}

/** Exported for tests. */
export function RunListRow({ run, selectedId, nowMs, definition }) {
  const status = runDisplayStatus(run, nowMs);
  const time = runTimeLabel(run, nowMs);
  const headline = runHeadline(run);
  return html`
    <${ListRow} section="runs" id=${run.id} selected=${run.id === selectedId} className="brain-run-row">
      <span class="brain-run-subject">
        <strong title=${headline}>${headline}</strong>
        ${run.context?.handoffReason && html`<span>${t("brain.runs.handoff")}</span>`}
        ${run.lastError && ["failed", "retrying"].includes(status) && html`<span class="brain-run-error">${run.lastError}</span>`}
      </span>
      <span class="brain-run-kind">${definition?.label ?? run.kind.replaceAll("_", " ")}<${GateMarker} verdict=${run.gateVerdict} /></span>
      <span class="brain-run-state" data-state=${status}><${Pill} color=${runStatusColor(status)}>${runStatusLabel(status)}</${Pill}></span>
      <time class="brain-run-time" dateTime=${time.iso} title=${fmtTs(time.iso)}>${fmtRel(time.iso, nowMs)}</time>
    </${ListRow}>
  `;
}

function RunsTab({ selectedId, pulse }) {
  const [view, setView] = useState("all");
  const [kind, setKind] = useState("all");
  const {
    data: kindData,
    error: kindError,
    loading: kindsLoading,
    reload: reloadKinds,
  } = useLoader(getCognitionRunKinds, []);
  const kindDefinitions = kindData?.items ?? [];
  const kindFilters = runKindFilterOptions(kindDefinitions);
  const selectedKind = kindDefinitions.find((definition) => definition.kind === kind);
  const query = {};
  if (view === "completed" || view === "failed") query.status = view;
  if (view === "upcoming") {
    query.status = "pending";
    query.order = "nextAttemptAt";
  }
  if (kind !== "all") query.kind = kind;
  const page = useCursorPage({
    resetKey: `${view}:${kind}`,
    enabled: view !== "running",
    pageSize: 50,
    loadPage: ({ limit, cursor }) => getCognitionRuns({ ...query, limit, cursor }),
  });

  const nowMs = Date.now();
  // Preserve the endpoint's cursor order. Re-sorting only the loaded subset
  // would move rows above the viewport whenever a later page arrived.
  const liveRuns = runningRunsForKind(pulse.running, kind);
  const runs = view === "running" ? liveRuns : page.items;
  const listLoading = view === "running" ? !pulse.ready && pulse.loading : page.loading;
  const listError = view === "running" ? pulse.error : page.error;

  // After a deep selection the catalogue shrinks and the inspector may start
  // above the viewport. Keep the selected item and the inspector in reach.
  const catalogue = useRef(null);
  useEffect(() => {
    if (!selectedId) return;
    const row = catalogue.current?.querySelector('[aria-current="page"]');
    row?.scrollIntoView?.({ block: "nearest" });
    catalogue.current?.closest(".cognition-master-detail")?.querySelector(".cognition-detail-titlebar")?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  const list = html`
    <div class="brain-run-results" ref=${catalogue}>
      ${runs.length > 0 && html`<div class="brain-run-columns" aria-hidden="true">
        <span>${t("brain.activity.runs.trigger")}</span><span>${t("brain.activity.runs.type")}</span>
        <span>${t("brain.activity.state")}</span><span>${t("brain.activity.runs.time")}</span>
      </div>`}
      ${runs.length === 0 && !listLoading && !listError
        ? view === "all" && kind === "all"
          ? html`<p class="brain-empty">${t("brain.runs.empty")}</p>`
          : html`<div class="debug-empty">
              <h3>${t("brain.activity.runs.noMatches")}</h3>
              <p>${t("brain.activity.runs.tryFilters")}</p>
              <button class="btn-secondary" onClick=${() => { setView("all"); setKind("all"); if (selectedId) replaceRoute(cognitionPath("runs")); }}>${t("brain.activity.resetFilters")}</button>
            </div>`
        : runs.map(
            (r) => html`<${RunListRow} key=${r.id} run=${r} selectedId=${selectedId} nowMs=${nowMs} definition=${kindDefinitions.find((item) => item.kind === r.kind)} />`,
          )}
      <${LoadMore}
        hasMore=${view !== "running" && page.hasMore}
        loading=${view !== "running" && page.loadingMore}
        error=${view !== "running" && page.loadMoreError}
        onLoadMore=${page.loadMore}
        label=${t("brain.activity.runs.loadMore")}
      />
    </div>
  `;

  return html`
    <section class=${`debug-operations${selectedId ? " has-selection" : ""}`}>
      <${RunHealthSummary} pulse=${pulse} />
      <div class="cognition-filters">
        <h2>${t("brain.library.runHistory")}</h2>
        <${Segmented}
          options=${runViewFilterOptions(liveRuns.length)}
          value=${view}
          onChange=${(nextView) => applyRunFilterChange(selectedId, view, nextView, setView)}
        />
        <label class="debug-operations-kind">${t("brain.activity.runs.type")}
          <select aria-label=${t("brain.activity.runs.type")} value=${kind}
            onChange=${(event) => applyRunFilterChange(selectedId, kind, event.target.value, setKind)}>
            ${kindFilters.map((option) => html`<option value=${option.value}>${option.label}</option>`)}
          </select>
        </label>
      </div>
      <${RunKindDescription} definition=${selectedKind} />
      <${LoadState} loading=${listLoading || kindsLoading} error=${listError || kindError} onRetry=${() => { page.reload(); pulse.reload(); reloadKinds(); }} />
      ${runs.length > 0 && html`<p class="debug-operations-count">${t(view === "running" ? "brain.activity.runs.runningCount" : "brain.activity.runs.count", {count:runs.length,number:formatNumber(runs.length)})}</p>`}
      <${MasterDetail}
        list=${list}
        detail=${selectedId ? html`<${RunDetail} key=${selectedId} id=${selectedId} />` : null}
      />
    </section>
  `;
}

export function RunDetail({ id }) {
  const [tab, setTab] = useState("transcript");
  const { data, error, loading, reload } = useLoader(() => getCognitionRun(id), [id]);
  useAutoReload(reload, 10_000);
  if (loading || error) return html`<div class="cognition-detail-body"><div class="cognition-detail-titlebar"><${InspectorClose} href=${cognitionPath("runs")} label=${t("brain.activity.runs.close")} /></div><${LoadState} loading=${loading} error=${error} onRetry=${reload} /></div>`;
  const { run, transcripts } = data;
  const decisions = data.decisions ?? [];
  const status = run ? runDisplayStatus(run) : null;
  const time = run && runTimeLabel(run);
  // Prompts, requests and compaction reasons can span paragraphs. Their full
  // text belongs in the trigger field, never in the inspector heading.
  const showTriggerTitle = run?.trigger?.type && !["scheduled", "subscription-compile", "notes-compaction", "unknown"].includes(run.trigger.type);
  const kindLabel = run?.kind ? t("brain.activity.runs.title", {kind:run.kind.replaceAll("_", " ")}) : t("brain.library.agentRun");
  return html`
    <div class="cognition-detail-body">
      <div class="cognition-detail-titlebar">
        <${InspectorClose} href=${cognitionPath("runs")} label=${t("brain.activity.runs.close")} />
        <h2 class="cognition-detail-title">${showTriggerTitle ? runHeadline(run) : kindLabel}</h2>
        ${annotate({ targetType: "agent_run", targetId: id, label: run ? `${run.kind} run ${id}` : `Run ${id}` })}
      </div>
      ${run
        ? html`
          <div class="brain-run-outcome">
            ${showTriggerTitle && html`<span>${kindLabel}</span>`}
            <span class="brain-run-state" data-state=${status}><${Pill} color=${runStatusColor(status)}>${runStatusLabel(status)}</${Pill}></span>
            <time dateTime=${time.iso} title=${time.label}>${fmtTs(time.iso)}</time>
            ${run.attempts > 1 && html`<span>${t("brain.activity.runs.attempts")} ${formatNumber(run.attempts)}</span>`}
          </div>
          ${run.context?.handoffReason && html`<p class="brain-run-explanation">${t("brain.runs.handoff")} · <code>${run.context.handoffReason}</code></p>`}
          ${status === "retrying" && run.lastError && html`<p class="brain-run-error">${run.lastError}</p>`}
          ${run.status === "failed" && run.lastError
            ? html`<div class="debug-error" style="margin-bottom:12px;">
                ${t("brain.activity.runs.failedError", {error:run.lastError})}
                ${run.failureCode
                  ? html`<span class="agent-msg-error-codes"><code>${run.failureCode}</code></span>`
                  : null}
              </div>`
            : ""}
          <${Field} label=${t("brain.activity.runs.triggeredBy")}><${TriggerDetail} trigger=${run.trigger} /></${Field}>
          ${run.loopId && run.trigger?.loopId !== run.loopId && html`<${Field} label=${t("brain.activity.runs.checksLoop")}><${EntityId} kind="loop" id=${run.loopId} /></${Field}>`}
        ` : !data.rebuilding && html`<div class="debug-empty">${t("brain.activity.runs.pruned")}</div>`}
      <div class="brain-inspector-tabs" aria-label=${t("brain.activity.runs.sections")}>
        <${InspectorSections} options=${[
          { value: "transcript", get label() { return t("brain.activity.runs.transcript"); }, count: transcripts.length },
          { value: "decisions", get label() { return t("brain.activity.decisions"); }, count: decisions.length + (data.knowledgeDecisions?.length ?? 0) },
          { value: "metadata", get label() { return t("brain.activity.runs.details"); } },
        ]} value=${tab} onChange=${setTab} />
      </div>
      ${tab === "metadata" && html`<section aria-label=${t("brain.activity.runs.details")}>
        ${run && html`
          <${Field} label=${t("brain.activity.runs.type")}><code>${run.kind}</code> ${run.kind === "synthesis" && t("brain.runs.synthesis")}</${Field}>
          <${Field} label=${t("brain.activity.tokens")}>${runUsageLabel(run, transcripts)}</${Field}>
          <${Field} label=${t("brain.activity.runs.enqueued")}>${fmtTs(run.enqueuedAt)}</${Field}>
          ${["scheduled", "retrying"].includes(status) && html`<${Field} label=${status === "retrying" ? t("brain.activity.runs.retriesAt") : t("brain.activity.runs.firesAt")}>${fmtTs(run.nextAttemptAt)}</${Field}>`}
          <${Field} label=${t("brain.activity.runs.lastAttempt")}>${fmtTs(run.lastAttemptAt)}</${Field}>
          <${Field} label=${t("brain.activity.runs.completed")}>${fmtTs(run.completedAt)}</${Field}>
        `}

      <${Field} label=${t("brain.activity.runs.runId")}><span class="cognition-mono">${id}</span></${Field}>
        ${run && html`<${Field} label=${t("brain.activity.runs.attempts")}>${formatNumber(run.attempts)}</${Field}>
          <${Field} label=${t("brain.activity.runs.dedupe")}>${run.dedupeKey ? html`<code>${run.dedupeKey}</code>` : "—"}</${Field}>
          <details class="brain-run-wire">
            <summary>${t("brain.activity.transcript.raw")}</summary>
            <pre><${JsonCode} text=${JSON.stringify(run, null, 2)} /></pre>
          </details>`}
      </section>`}
      ${tab === "decisions" && html`<section aria-label=${t("brain.activity.runs.decisionSection")}>
        <${DecisionSection} decisions=${decisions} />
        <${DecisionList} title=${t("brain.activity.runs.synthesisChecks")} decisions=${data.knowledgeDecisions} audit=${data.knowledgeDecisionAudit} />
        ${decisions.length === 0 && !(data.knowledgeDecisions?.length) && html`<p class="brain-empty">${t("brain.activity.runs.noChecks")}</p>`}
      </section>`}
      ${tab === "transcript" && html`<section aria-label=${t("brain.activity.runs.transcriptSection")}>
        <${TranscriptSlot} id=${id} transcripts=${transcripts} gated=${status === "gated"} pending=${run?.status === "pending"} rebuilding=${data.rebuilding} />
      </section>`}
    </div>
  `;
}

/**
 * The transcript area, or why there is none. A gated run settled on the
 * decision model's skip before any agent turn, so it has nothing to show — the
 * page says so rather than suggesting a transcript went missing. Exported for
 * tests.
 */
export function TranscriptSlot({ id, transcripts, gated, pending, rebuilding }) {
  if (transcripts.length > 0) return html`<${TranscriptViewer} key=${id} refs=${transcripts} />`;
  if (gated) {
    return html`<div class="debug-empty">
      ${t("brain.activity.runs.skippedTranscript")}
    </div>`;
  }
  if (rebuilding) return html`<${Loading} label=${t("brain.activity.loading")} />`;
  return html`<div class="debug-empty">${t(pending ? "brain.runs.pending" : "brain.activity.runs.noTranscript")}</div>`;
}

// ── Decision model ──

/** Every decision-model judgement for a run, or nothing when none was made. Exported for tests. */
export function DecisionSection({ decisions }) {
  if (!decisions || decisions.length === 0) return null;
  return html`
    <h3 class="cognition-section">${t("brain.activity.runs.decisionsCount", {countLabel:decisions.length > 1 ? ` (${formatNumber(decisions.length)})` : ""})}</h3>
    ${decisions.map((d) => html`<${DecisionCard} key=${d.id} decision=${d} />`)}
  `;
}

// Loads + renders the newest transcript for a run (attempt-picker if several).
// The transcript rectangle has two views, toggled just above it:
//   - Formatted (default): a readable turn-by-turn conversation, matching the
//     interactive `/portal/agent` view (thinking, tool calls, tool results,
//     assistant text — text as text, not JSON).
//   - Raw: the full-fidelity event-type + JSON-payload dump + final text.
// The mode is component state (a per-view default of Formatted; Raw is one
// click away). The attempt-picker sits above the toggle and switches attempts
// under BOTH modes.
//
// `loadTranscript` reads one transcript by file name: the Brain's own route by
// default, or a watch compile's, which the Watches pages read without the Brain.
export function TranscriptViewer({ refs, loadTranscript = getCognitionTranscript }) {
  const [fileName, setFileName] = useState(refs[0]?.fileName ?? null);
  const [mode, setMode] = useState("formatted");
  const { data, error, loading } = useLoader(
    () => (fileName ? loadTranscript(fileName) : Promise.resolve({ transcript: null })),
    [fileName],
  );
  const transcript = data?.transcript;
  return html`
    <div>
      ${refs.length > 1 && html`
        <div style="margin-bottom:10px;">
          <${Segmented}
            options=${refs.map((r) => ({ value: r.fileName, label: t("brain.activity.transcript.attempt", {number:formatNumber(r.attempt)}) }))}
            value=${fileName}
            onChange=${setFileName}
          />
        </div>
      `}
      <${LoadState} loading=${loading} error=${error} />
      ${transcript && html`
        <div class="cognition-transcript-block">
          <div class="cognition-transcript-toolbar">
            <span class="cognition-transcript-toolbar-label">${t("brain.activity.runs.transcript")}</span>
            <${Segmented}
              className="cognition-transcript-mode"
              options=${[
                { value: "formatted", get label() { return t("brain.activity.transcript.formatted"); } },
                { value: "raw", get label() { return t("brain.activity.transcript.raw"); } },
              ]}
              value=${mode}
              onChange=${setMode}
            />
          </div>
          <div class="cognition-transcript">
            <div class="cognition-transcript-meta">
              ${t("brain.activity.transcript.receipt", {attempt:formatNumber(transcript.attempt),kind:transcript.kind,started:fmtTs(new Date(transcript.startedAt).toISOString()),finished:fmtTs(new Date(transcript.finishedAt).toISOString()),outcome:transcript.outcome})}
            </div>
            <${TranscriptUsage} transcript=${transcript} />
            ${transcript.kind === "synthesis" && html`<${TranscriptReading} key=${fileName} transcript=${transcript} />`}
            ${mode === "raw"
              ? html`<${RawTranscriptBody} t=${transcript} />`
              : html`<${FormattedTranscript} t=${transcript} />`}
          </div>
        </div>
      `}
    </div>
  `;
}

// Raw view — the full-fidelity event dump: one line per event (its type +
// JSON payload), then the assistant's final text. The debugging fallback.
function RawTranscriptBody({ t: transcript }) {
  return html`
    ${(transcript.events ?? []).length > 0 && html`
      <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:10px;">
        ${transcript.events.map((ev, i) => html`
          <div key=${i} class="cognition-transcript-raw-line">
            <span style="color:var(--accent);">${ev.type}</span> ${ev.payload ? html`<${JsonCode} text=${JSON.stringify(ev.payload)} />` : ""}
          </div>
        `)}
      </div>
    `}
    <div class="cognition-transcript-final-label">${t("brain.activity.transcript.finalText")}</div>
    <${AssistantMarkdown} text=${transcript.finalText || "—"} />
  `;
}

// A dimmed reasoning section. The interactive view's `ThinkingBlock`
// is a live-stream affordance that renders nothing once its turn has settled,
// so a settled transcript needs its own always-showable rendering.
function TranscriptThinking({ text }) {
  return html`
    <section class="cognition-transcript-thinking" style="margin:4px 0;" aria-label=${t("brain.activity.transcript.thinking")}>
      <h4 style="color:var(--text-secondary); font-size:12px; font-weight:500; margin:0;">${t("brain.activity.transcript.thinking")}</h4>
      <div style="white-space:pre-wrap; color:var(--text-secondary); font-size:12px; margin-top:4px; padding-left:8px; border-left:2px solid var(--border-subtle,rgba(255,255,255,0.12));">${text}</div>
    </section>
  `;
}

// Graceful degradation for any event the fold doesn't model: one dim monospace
// line carrying the event type (and a short payload preview). Visible, never
// blank — the requirement the Formatted view must honour on an unknown type.
function TranscriptUnknownPart({ type, payload }) {
  let preview = "";
  try {
    preview = payload && Object.keys(payload).length > 0 ? JSON.stringify(payload) : "";
  } catch {
    preview = "";
  }
  if (preview.length > 120) preview = preview.slice(0, 117) + "…";
  return html`
    <div class="cognition-transcript-unknown" style="font-family:var(--font-mono,monospace); font-size:11px; color:var(--text-secondary); opacity:0.7; padding:2px 0;">
      <span style="color:var(--accent);">${type}</span>${preview ? html` ${" "}<${JsonCode} text=${preview} />` : ""}
    </div>
  `;
}

const TRANSCRIPT_NOOP = () => {};

// One folded turn, rendered in the interactive agent's chat-bubble language.
// Text + tool parts reuse `renderPart` from the agent components at `live=false`
// (static chips — no rolling-card timers, no causality gate), so tool calls and
// results look identical to the `/portal/agent` view. Thinking and unknown
// parts are rendered here (the interactive renderer has no static counterpart).
function FormattedTurn({ turn }) {
  return html`
    <div class=${`agent-msg agent-msg-${turn.role}`}>
      <div class="agent-msg-body">
        ${turn.parts.map((part, i) => {
          if (part.kind === "thinking") {
            return html`<${TranscriptThinking} key=${i} text=${part.text} />`;
          }
          if (part.kind === "unknown") {
            return html`<${TranscriptUnknownPart} key=${i} type=${part.type} payload=${part.payload} />`;
          }
          // text + tool parts → the shared static renderer.
          return renderPart(part, i, [], TRANSCRIPT_NOOP, null, false, false, true);
        })}
        ${turn.error
          ? html`<div class="agent-msg-error">
              <span>${turn.error}</span>
              ${turn.failure?.code || turn.failure?.detail
                ? html`<span class="agent-msg-error-codes">
                    ${turn.failure.code ? html`<code>${turn.failure.code}</code>` : null}
                    ${turn.failure.detail ? html`<span>${turn.failure.detail}</span>` : null}
                  </span>`
                : null}
            </div>`
          : null}
      </div>
    </div>
  `;
}

// Formatted view — the event stream folded into readable turns. When the fold
// produced no assistant text (e.g. a tool-only run, or a backend that emitted
// only a final answer) the stored `finalText` is surfaced as a highlighted
// final-answer block so the answer is never lost.
function FormattedTranscript({ t: transcript }) {
  const turns = transcriptEventsToTurns(transcript.events ?? []);
  const hasText = turns.some((turn) => turn.parts.some((p) => p.kind === "text"));
  const finalText = transcript.finalText || "";
  const isEmpty = turns.length === 0 && !finalText;
  return html`
    <div class="cognition-transcript-formatted">
      ${isEmpty
        ? html`<div class="debug-empty">${t("brain.activity.transcript.empty")}</div>`
        : turns.map((turn, i) => html`<${FormattedTurn} key=${i} turn=${turn} />`)}
      ${!hasText && finalText
        ? html`
          <div class="cognition-transcript-final" style="margin-top:10px;">
            <div class="cognition-transcript-final-label">${t("brain.activity.transcript.finalAnswer")}</div>
            <div class="agent-msg agent-msg-assistant">
              <div class="agent-msg-body">
                <${AssistantMarkdown} text=${finalText} />
              </div>
            </div>
          </div>`
        : null}
    </div>
  `;
}

// ── Provenance ───────────────────────────────────────────────────────

// Artifact provenance — the procedure behind a durable artifact, named.
// A run id alone answers nothing: it is opaque, and its queue row is pruned.
// An artifact created before attribution existed reports that plainly rather
// than showing a plausible-looking guess.
export function ArtifactProvenance({ provenance }) {
  if (!provenance) return html`<span class="cognition-id-empty">—</span>`;
  const { workflow, modelId, settledAt, runId } = provenance;
  if (!workflow) {
    return html`<span class="cognition-id-empty"
      >${t("debug.cognition.provenanceNotRecorded", { runId })}</span
    >`;
  }
  return html`
    <span>
      <strong>${workflow.label}</strong>
      <span class="cognition-provenance-meta">
        ${` v${workflow.version}`}${modelId ? ` · ${modelId}` : ""}${settledAt
          ? ` · ${fmtTs(settledAt)}`
          : ""}
      </span>
    </span>
  `;
}

// ── Memory ───────────────────────────────────────────────────────────

function NotesReader({ text }) {
  const reader = useRef(null);
  const [sections, setSections] = useState([]);
  // Derive navigation from sanitized, rendered headings. Raw Markdown may
  // contain fenced examples, repeated titles and non-Latin characters.
  useEffect(() => {
    setSections([...reader.current.querySelectorAll("h1,h2,h3")].filter((node) => node.textContent.trim()));
  }, [text]);
  return html`<div class="brain-notes-layout">
    ${sections.length > 1 && html`<nav aria-label=${t("brain.index.outline")}>
      <strong>${t("brain.index.outline")}</strong>
      ${sections.map((heading, index) => html`<button type="button" key=${index} onClick=${() => {
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "start" });
      }}>${heading.textContent}</button>`)}
    </nav>`}
    <div ref=${reader} class="brain-notes-reader"><${AssistantMarkdown} text=${text} blockImages=${true} /></div>
  </div>`;
}

export function BehavioralNotesTab() {
  const [mode, setMode] = useState("readable");
  const notes = useLoader(() => getCognitionNotes(), []);
  const notesText = notes.data?.content ?? "";

  return html`<section class="cognition-memory" aria-label=${t("brain.activity.notes.title")}>
    <div class="brain-notes-toolbar">
      <${Segmented} options=${[{ value: "readable", get label() { return t("brain.activity.notes.readable"); } }, { value: "raw", get label() { return t("brain.activity.notes.raw"); } }]} value=${mode} onChange=${setMode} />
      <span>${t("brain.activity.notes.characters", {count:notesText.length,number:formatNumber(notesText.length)})}</span>
      <button class="kn-button" disabled=${notes.loading} onClick=${notes.reload}>${t("brain.activity.notes.refresh")}</button>
      ${annotate({ targetType: "agent_notes", label: "Agent notes" })}
    </div>
    <p class="debug-sub">${t("brain.activity.notes.guidance")} <a href="/portal/debug/brain/knowledge">${t("brain.activity.notes.libraryGuidance")}</a></p>
    <${LoadState} loading=${notes.loading} error=${notes.error} onRetry=${notes.reload} />
    ${!notes.loading && !notes.error && (notesText.length > 0
      ? mode === "raw" ? html`<pre class="cognition-notes">${notesText}</pre>` : html`<${NotesReader} text=${notesText} />`
      : html`<div class="brain-notes-empty"><h2>${t("brain.activity.notes.emptyTitle")}</h2><p>${t("brain.activity.notes.emptyBody")}</p></div>`)}
  </section>`;
}

// ── Rail + root ──────────────────────────────────────────────────────

const SECTION_INTROS = {
  context: ["brain.navigation.context", "brain.context.intro"],
  questions: ["brain.inspect.index", "brain.inspect.indexHelp"],
  review: ["brain.review.title", "brain.index.review"],
  overview: ["brain.activity.intro.overview.title", "brain.activity.intro.overview.description"],
  runs: ["brain.activity.intro.runs.title", "brain.index.run"],
  notes: ["brain.activity.intro.notes.title", "brain.activity.intro.notes.description"],
  observations: ["brain.activity.intro.observations.title", "brain.activity.intro.observations.description"],
  interest: ["brain.activity.intro.interest.title", "brain.activity.intro.interest.description"],
  calibration: ["brain.activity.intro.calibration.title", "brain.activity.intro.calibration.description"],
  bootstrap: ["brain.activity.intro.bootstrap.title", "brain.activity.intro.bootstrap.description"],
};

export function CognitionView({ subTab, selectedId, developer = false, navigation } = {}) {
  // Mirror developer mode for the per-item annotate buttons rendered deep in
  // this page's detail panes (see `pageDevMode` / `annotate`). Synchronous,
  // before children render.
  pageDevMode = developer;
  const section = resolveSection(subTab);
  const pulse = useCognitionPulse();

  return html`
    <${Fragment}>
    ${navigation && navigation(html`<${BrainStatus} pulse=${pulse} />`)}
    <div class=${`cognition-view brain-workbench brain-section-${section}`}>
      ${SECTION_INTROS[section] && html`<header class="debug-section-heading"><h1>${t(SECTION_INTROS[section][0])}</h1><p>${t(SECTION_INTROS[section][1])}</p></header>`}
        <div class="cognition-content">
          ${section === "overview" && html`<${BrainOverview} pulse=${pulse} />`}
          ${section === "context" && html`<${ChatContext} />`}
          ${section === "questions" && html`<${QuestionIndex} selectedId=${selectedId} />`}
          ${section === "review" && html`<${BackgroundReview} />`}
          ${section === "knowledge" && html`<${KnowledgeTab} selectedId=${selectedId} developer=${developer} />`}
          ${section === "observations" && html`<${ObservationsTab} selectedId=${selectedId} />`}
          ${section === "maintenance" && html`<${KnowledgeMaintenanceTab} selectedId=${selectedId} />`}
          ${section === "runs" && html`<${RunsTab} selectedId=${selectedId} pulse=${pulse} />`}
          ${section === "notes" && html`<${BehavioralNotesTab} />`}
          ${section === "interest" && html`<${InterestTab} />`}
          ${section === "calibration" && html`<${CalibrationTab} />`}
          ${section === "bootstrap" && html`<${BootstrapTab} />`}
        </div>
    </div>
    </${Fragment}>
  `;
}
