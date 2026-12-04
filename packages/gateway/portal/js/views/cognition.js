// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Brain detail views share the grouped Debug navigation. Knowledge presents
// synthesis and evidence; operational views expose runs, lifecycle and controls.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { JsonCode } from "../components/json-code.js";
import { AssistantMarkdown } from "../components/agent/assistant-markdown.js";
import { runUsageLabel, TranscriptUsage } from "./cognition-run-usage.js";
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
  getCognitionLoop,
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

const SECTIONS = [
  { key: "runs", label: "Runs" },
  { key: "notes", label: "Behavioral notes" },
  { key: "knowledge", label: "Knowledge" },
  { key: "observations", label: "Observations" },
  { key: "interest", label: "Interest" },
  { key: "maintenance", label: "Maintenance" },
  { key: "calibration", label: "Confidence & feedback" },
  { key: "bootstrap", label: "Bootstrap" },
];
const VALID_SECTIONS = new Set(SECTIONS.map((s) => s.key));

/**
 * Resolve the routed sub-tab to a rail section. "scheduled" is the legacy
 * alias from when future checks had their own tab — those rows live on the
 * Runs surface now (same ids, same store), so old deep links land there.
 * Exported for tests.
 */
export function resolveSection(subTab) {
  if (subTab === "memory") return "notes";
  if (subTab === "loops") return "knowledge";
  if (subTab === "scheduled") return "runs";
  return subTab && VALID_SECTIONS.has(subTab) ? subTab : "runs";
}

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
  return d.toLocaleString();
}

/**
 * Compact relative time, past or future: "12s ago", "3m 20s ago",
 * "in 2h 05m", "in 3d 4h". Two units max; the absolute time belongs in the
 * tooltip. Exported for tests.
 */
export function fmtRel(iso, nowMs = Date.now()) {
  if (!iso) return "—";
  const tsMs = new Date(iso).getTime();
  if (Number.isNaN(tsMs)) return String(iso);
  const diff = tsMs - nowMs;
  const abs = Math.abs(diff);
  const s = Math.floor(abs / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  let span;
  if (s < 60) span = `${s}s`;
  else if (m < 60) span = s % 60 && m < 10 ? `${m}m ${s % 60}s` : `${m}m`;
  else if (h < 24) span = m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  else span = h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
  return diff < 0 ? t("debug.cognition.relAgo", { span }) : t("debug.cognition.relIn", { span });
}

function fmt01(n) {
  return typeof n === "number" ? n.toFixed(2) : "—";
}

function fmtTokens(n) {
  if (typeof n !== "number") return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

// " · 38% cached" when the day's prompt tokens include cache hits; "" before
// the split existed (or when the provider returned no cache credit).
function cacheHitLabel(spendRow) {
  const read = spendRow.cacheReadTokens ?? 0;
  if (!read || !spendRow.promptTokens) return "";
  return t("debug.cognition.cacheHit", { pct: Math.round((read / spendRow.promptTokens) * 100) });
}

export function Pill({ color, children }) {
  return html`<span class="debug-pill" style=${`background:${color}25; color:${color}`}>${children}</span>`;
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
      return { label: t("debug.cognition.timeStarted", { rel: fmtRel(run.lastAttemptAt, nowMs) }), iso: run.lastAttemptAt };
    case "scheduled":
      return { label: t("debug.cognition.timeFires", { rel: fmtRel(run.nextAttemptAt, nowMs) }), iso: run.nextAttemptAt };
    case "retrying":
      return { label: t("debug.cognition.timeRetries", { rel: fmtRel(run.nextAttemptAt, nowMs) }), iso: run.nextAttemptAt };
    case "queued":
      return { label: t("debug.cognition.timeQueued", { rel: fmtRel(run.enqueuedAt, nowMs) }), iso: run.enqueuedAt };
    case "failed": {
      const iso = run.completedAt ?? run.lastAttemptAt;
      return { label: t("debug.cognition.timeFailed", { rel: fmtRel(iso, nowMs) }), iso };
    }
    case "gated":
      return { label: t("debug.cognition.timeGated", { rel: fmtRel(run.completedAt, nowMs) }), iso: run.completedAt };
    default:
      return { label: t("debug.cognition.timeCompleted", { rel: fmtRel(run.completedAt, nowMs) }), iso: run.completedAt };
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
    onClick=${(e) => { e.preventDefault(); navigate(href); }}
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
    onClick=${(e) => { e.preventDefault(); navigate(href); }}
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

// A linked document reference rendered as its source icon + title, still
// linking to the doc page. The icon comes from the source registry via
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
    ${iconUrl
      ? html`<img class="source-icon" src=${iconUrl} alt=${sourceType} />`
      : html`<span class="cognition-doc-icon-fallback" aria-hidden="true">📄</span>`}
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
    <div class="cognition-master-detail">
      <div class="cognition-list">${list}</div>
      <div class="cognition-detail">${detail}</div>
    </div>
  `;
}

export function EmptyDetail({ noun }) {
  return html`<div class="cognition-detail-empty debug-empty">
    ${t("debug.cognition.selectToReadDetails", { noun })}
  </div>`;
}

export function ListRow({ section, id, selected, children }) {
  const href = cognitionPath(section, id);
  return html`
    <a
      class=${`cognition-row${selected ? " selected" : ""}`}
      href=${href}
      aria-current=${selected ? "page" : undefined}
      onClick=${(e) => { e.preventDefault(); navigate(href); }}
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
  useEffect(() => {
    let cancelled = false;
    const depsChanged = lastDepsKey.current !== depsKey;
    lastDepsKey.current = depsKey;
    if (depsChanged || nonce === 0) {
      setData(null);
      setLoading(true);
    }
    setError(null);
    fetcher()
      .then((d) => { if (!cancelled) { setData(d); setLoading(false); } })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.message ?? String(err));
          setLoading(false);
        }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depsKey, nonce]);
  return { data, error, loading, reload: () => setNonce((n) => n + 1) };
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
export function LoadState({ loading, error, suppressed }) {
  if (error && !suppressed) {
    const detail = error instanceof Error ? error.message : String(error);
    return html`<div class="debug-error">⚠️ ${detail}</div>`;
  }
  if (loading) return html`<div class="debug-loading">${t("debug.cognition.loading")}</div>`;
  return null;
}

// ── Brain feature gate ─────────────────────────────────────────────
//
// Read-only `/admin/brain/*` history serves whenever the feature is
// visible, even while the Brain is inactive (no background-agent model
// assigned) — past loops, runs, observations and notes are audit history, not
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
function useBrainGate() {
  const gate = useLoader(() => getStatus(), []);
  useAutoReload(gate.reload, 60_000);
  const { brainGate, brainBlocked } = brainGateFromStatus(gate.data);
  return { gate, brainGate, brainBlocked };
}

function BrainInactiveNotice({ gate }) {
  return html`<div class="cognition-gate-notice">
    <strong>${t("debug.cognition.brainNotRunning")}</strong>
    ${gate?.reason ?? t("debug.cognition.showingStoredHistory")}
    <a class="cognition-gate-action" href="/portal/settings/models">${t("debug.cognition.openModelSettings")}</a>
  </div>`;
}

/**
 * Self-sufficient disabled-Brain banner: polls the gate itself and renders
 * the notice only while blocked, so list sections render it with no props
 * and no hook.
 */
export function BrainInactiveBanner() {
  const { brainGate, brainBlocked } = useBrainGate();
  if (!brainBlocked) return null;
  return html`<${BrainInactiveNotice} gate=${brainGate} />`;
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
    upcomingCount: counts.upcomingRuns ?? 0,
    totalRunCount: counts.totalRuns ?? 0,
    openLoopCount: counts.openLoops ?? 0,
    snoozedLoopCount: counts.snoozedLoops ?? 0,
    totalLoopCount: counts.totalLoops ?? 0,
    failed24hCount: counts.failedRuns24h ?? 0,
  };
}

// ── Trigger rendering (runs and their details) ────────────────────

function triggerSummary(trigger) {
  if (!trigger) return "—";
  switch (trigger.type) {
    case "data":
      return trigger.docId
        ? t("debug.cognition.triggerDataDoc", { docId: trigger.docId, event: trigger.event ? ` (${trigger.event})` : "" })
        : t("debug.cognition.triggerDataThread");
    case "daily-source": return t("debug.cognition.triggerDailySource", { sourceId: trigger.sourceId });
    case "daily-mayday": return t("debug.cognition.triggerDailyMayday", { date: trigger.date });
    case "daily-digest": return t("debug.cognition.triggerDailyDigest", { date: trigger.date });
    case "scheduled": return trigger.prompt;
    case "decay-check": return t("debug.cognition.triggerDecayCheck", { loopId: trigger.loopId });
    case "feedback": return t("debug.cognition.triggerFeedback");
    case "provenance-recheck": return t("debug.cognition.triggerProvenanceRecheck", { kind: trigger.dependentKind, id: trigger.dependentId });
    case "knowledge-maintenance": return t("debug.cognition.triggerKnowledgeMaintenance");
    case "synthesis-noticing": return t("debug.cognition.triggerNoticing", { date: trigger.date ?? "?" });
    case "synthesis-collision": return t("debug.cognition.triggerCollision", { count: [...(trigger.loopIds ?? []), ...(trigger.temporalAnnotationIds ?? [])].length });
    case "synthesis-annotation-contradiction": return t("debug.cognition.triggerContradiction", { count: (trigger.annotationIds ?? []).length });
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
        ? html`${t("debug.cognition.triggerKnowledgeMaintenance")} · <a href=${cognitionPath("maintenance", trigger.batchId)}>${t("debug.cognition.inspectBatch")}</a>`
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
  const { gate, brainGate, brainBlocked } = useBrainGate();
  useAutoReload(gate.reload, 60_000);
  useAutoReload(spend.reload, 60_000);
  useAutoReload(mechanismSpend.reload, 60_000);
  const spendToday = spend.data?.items?.[0] ?? null;
  const spendByMechanism = aggregateSpendByMechanism(mechanismSpend.data?.rows ?? []);
  return html`<section aria-label=${t("debug.cognition.healthAria")}>
    <${LoadState} loading=${!pulse.ready && pulse.loading} error=${pulse.error || spend.error} />
    ${brainBlocked && html`<${BrainInactiveNotice} gate=${brainGate} />`}
    <div class="cognition-cards">
      <${StatCard} label=${t("debug.cognition.statAgent")} value=${brainBlocked ? t("debug.cognition.statusInactive") : pulse.running.length ? t("debug.cognition.statusRunning") : pulse.queuedCount ? t("debug.cognition.statusWaking") : t("debug.cognition.statusIdle")}
        sub=${t("debug.cognition.runningCountSub", { count: pulse.running.length })} tone=${pulse.running.length ? "live" : null} />
      <${StatCard} label=${t("debug.cognition.statQueue")} value=${pulse.queuedCount + pulse.upcomingCount}
        sub=${t("debug.cognition.queueSub", { due: pulse.queuedCount, scheduled: pulse.upcomingCount })} />
      <${StatCard} label=${t("debug.cognition.statFailed24h")} value=${pulse.failed24hCount} sub=${t("debug.cognition.failed24hSub")} />
      <${StatCard} label=${t("debug.cognition.statTokensToday")} value=${spendToday ? fmtTokens(spendToday.promptTokens + spendToday.completionTokens) : "0"}
        sub=${spendToday ? t("debug.cognition.spendTodaySub", { runs: spendToday.runs, cacheHit: cacheHitLabel(spendToday), day: spendToday.day }) : t("debug.cognition.noSpendRecorded")} />
    </div>
      <details class="debug-operations-advanced">
        <summary>${t("debug.cognition.tokenBreakdownSummary")}</summary>
        <${LoadState} loading=${mechanismSpend.loading} error=${mechanismSpend.error} />
        ${!mechanismSpend.loading && spendByMechanism.length === 0
          ? html`<div class="debug-empty">${t("debug.cognition.noSpendRecordedPeriod")}</div>`
          : html`
            <div class="debug-table-scroll" role="region" aria-label=${t("debug.cognition.diagnosticsTableAria")} tabindex="0"><table class="debug-table">
              <thead>
                <tr><th>${t("debug.cognition.colMechanism")}</th><th class="num">${t("debug.cognition.colRuns")}</th><th class="num">${t("debug.cognition.colTokens")}</th></tr>
              </thead>
              <tbody>
                ${spendByMechanism.map(
                  (m) => html`
                    <tr key=${m.mechanism}>
                      <td title=${m.mechanism}>${m.label}</td>
                      <td class="num">${m.runs}</td>
                      <td class="num">${fmtTokens(m.tokens)}</td>
                    </tr>
                  `,
                )}
              </tbody>
            </table></div>
          `}
      </details>

  </section>`;
}

// ── Loops ────────────────────────────────────────────────────────────

function KnowledgeOwnerLink({ id }) {
  const page = useLoader(() => getKnowledgeNode(id), [id]);
  return page.data && !page.error ? html`<p><a href=${`/portal/debug/brain/knowledge/${encodeURIComponent(id)}`}><${KnowledgeIcon} kind=${page.data.kind} /> ${t("debug.cognition.readSynthesisEvidence")}</a></p>` : null;
}

export function LoopDetail({ id, embedded = false, synthesisText = null }) {
  const { data, error, loading } = useLoader(
    () => getCognitionLoop(id, { includeChildren: false }),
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
      ${(!embedded || (loop.description ?? "").trim() !== (synthesisText ?? "").trim()) && html`<${Field} label=${t("debug.cognition.fieldDescription")}>${loop.description || "—"}</${Field}>`}
      ${!embedded && html`<${Field} label=${t("debug.cognition.fieldDeadline")}>${loopDeadlineLabel(loop.deadline)}</${Field}>`}
      <${Field} label=${t("debug.cognition.fieldCreatedByRun")}><${EntityId} kind="run" id=${loop.createdByRun} /></${Field}>
      <${Field} label=${t("debug.cognition.fieldActors")}><${PersonList} people=${loop.actors} /></${Field}>
      <${Field} label=${t("debug.cognition.fieldWhySeeing")}
        ><${ArtifactProvenance} provenance=${provenance}
      /></${Field}>
      <${Field} label=${t("debug.cognition.fieldInvolved")}><${PersonList} people=${loop.involved} /></${Field}>
      <${Field} label=${t("debug.cognition.fieldDocuments")}><${DocList} docs=${loop.docs} /></${Field}>
      <${Field} label=${t("debug.cognition.fieldBlockedBy")}><${IdList} kind="loop" ids=${loop.blockedBy} /></${Field}>
      <${Field} label=${t("debug.cognition.fieldCreated")}>${fmtTs(loop.createdAt)}</${Field}>
      <${Field} label=${t("debug.cognition.fieldLastUpdate")}>${fmtTs(loop.lastUpdate)}</${Field}>

      <h3 class="cognition-section">${t("debug.cognition.sectionObservations", { count: observations.length, loaded: observationPage.isPartial ? t("debug.cognition.loadedSuffix") : "" })}</h3>
      <${LoadState} loading=${observationPage.loading} error=${observationPage.error} />
      ${observationPage.loaded && observations.length === 0
        ? html`<div class="debug-empty">${t("debug.cognition.noLoopObservations")}</div>`
        : observations.map((o) => html`
          <div key=${o.id} class="cognition-inline-row">
            <${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}>
            <a href=${cognitionPath("observations", o.id)} onClick=${(e) => { e.preventDefault(); navigate(cognitionPath("observations", o.id)); }}>${o.summary || t("debug.cognition.untitledObservation")}</a>
          </div>
        `)}
      <${LoadMore}
        hasMore=${observationPage.hasMore}
        loading=${observationPage.loadingMore}
        error=${observationPage.loadMoreError}
        onLoadMore=${observationPage.loadMore}
        label=${t("debug.cognition.loadMoreObservations")}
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
      <section class="debug-operations-advanced"><h3 class="cognition-section">${t("debug.cognition.sectionAdvanced")}</h3>
      <${Field} label=${t("debug.cognition.fieldId")}><span class="cognition-mono">${loop.id}</span></${Field}>
      <${Field} label=${t("debug.cognition.fieldConfidence")}>${fmt01(loop.confidence)}</${Field}>
      ${!embedded && html`<${Field} label=${t("debug.cognition.fieldImportance")}>${fmt01(loop.importance)}</${Field}>`}
      <${Field} label=${t("debug.cognition.fieldLastDecayCheck")}>${fmtTs(loop.lastDecayCheck)}</${Field}>
      <${Field} label=${t("debug.cognition.fieldDecayChecks")}>${loop.decayCheckCount}</${Field}>
      </section>
    </div>
  `;
}

// ── Runs (the whole queue: running / queued / scheduled / history) ───

export const runViewFilterOptions = (runningCount) => [
  { value: "all", label: t("debug.cognition.filterAll") },
  { value: "running", label: t("debug.cognition.filterRunning", { count: runningCount }) },
  { value: "upcoming", label: t("debug.cognition.filterUpcoming") },
  { value: "completed", label: t("debug.cognition.filterCompleted") },
  { value: "failed", label: t("debug.cognition.filterFailed") },
];
/** Pulse rows are the complete live set, not a filtered historical page. */
export function runningRunsForKind(running, kind) {
  return kind === "all" ? running : running.filter((run) => run.kind === kind);
}

const ALL_RUN_KINDS_FILTER = { value: "all", label: "All kinds" };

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

/** Explanation shown only for a concrete queue kind, never for "All kinds". */
export function RunKindDescription({ definition }) {
  if (!definition) return null;
  return html`<p class="debug-sub cognition-run-kind-description" aria-live="polite">
    <strong>${t("debug.cognition.kindRunsTitle", { label: definition.label })}</strong> ${definition.description}
  </p>`;
}

/**
 * A small note beside a run's kind when the worth gate let it through or
 * could not judge it. A skip needs no marker: the row's status is `gated`.
 * Exported for tests.
 */
export function GateMarker({ verdict }) {
  if (verdict === "pass") {
    return html`<span class="cognition-gate-marker" title=${t("debug.cognition.gatePassTitle")}>${t("debug.cognition.gatePass")}</span>`;
  }
  if (verdict === "unavailable") {
    return html`<span class="cognition-gate-marker cognition-gate-marker--warn" title=${t("debug.cognition.gateUnavailableTitle")}>${t("debug.cognition.gateUnavailable")}</span>`;
  }
  return null;
}

/** Exported for tests. */
export function RunListRow({ run, selectedId, nowMs }) {
  const status = runDisplayStatus(run, nowMs);
  const time = runTimeLabel(run, nowMs);
  return html`
    <${ListRow} section="runs" id=${run.id} selected=${run.id === selectedId}>
      <div class="cognition-row-top">
        <span class="cognition-row-pills">
          ${status === "running" && html`<span class="cognition-live-dot" aria-hidden="true"></span>`}
          <${Pill} color=${runStatusColor(status)}>${status}</${Pill}>
          <span class="cognition-row-kind">${run.kind}</span>
          <${GateMarker} verdict=${run.gateVerdict} />
        </span>
        <span class="cognition-row-time" title=${fmtTs(time.iso)}>${time.label}</span>
      </div>
      <div class="cognition-row-sub">${triggerSummary(run.trigger)}</div>
      ${run.usage &&
      html`<div class="cognition-row-tokens">
        ${t("debug.cognition.tokSuffix", { tokens: fmtTokens(run.usage.promptTokens + run.usage.completionTokens) })}
      </div>`}
    </${ListRow}>
  `;
}

function RunsTab({ selectedId, pulse }) {
  const [view, setView] = useState("all");
  const [kind, setKind] = useState("all");
  // The disabled-Brain banner below polls the gate itself.
  const {
    data: kindData,
    error: kindError,
    loading: kindsLoading,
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

  const list = html`
    <div>
      ${runs.length === 0 && !listLoading && !listError
        ? html`<div class="debug-empty" style="padding:16px;">${t("debug.cognition.noRunsMatch")}</div>`
        : runs.map(
            (r) => html`<${RunListRow} key=${r.id} run=${r} selectedId=${selectedId} nowMs=${nowMs} />`,
          )}
      <${LoadMore}
        hasMore=${view !== "running" && page.hasMore}
        loading=${view !== "running" && page.loadingMore}
        error=${view !== "running" && page.loadMoreError}
        onLoadMore=${page.loadMore}
        label=${t("debug.cognition.loadMoreRuns")}
      />
    </div>
  `;

  return html`
    <section class=${`debug-operations${selectedId ? " has-selection" : ""}`}>
      <${RunHealthSummary} pulse=${pulse} />
      <div class="cognition-filters">
        <${Segmented}
          options=${runViewFilterOptions(liveRuns.length)}
          value=${view}
          onChange=${(nextView) => applyRunFilterChange(selectedId, view, nextView, setView)}
        />
        <label class="debug-operations-kind">${t("debug.cognition.runTypeLabel")}
          <select aria-label=${t("debug.cognition.runTypeLabel")} value=${kind}
            onChange=${(event) => applyRunFilterChange(selectedId, kind, event.target.value, setKind)}>
            ${kindFilters.map((option) => html`<option value=${option.value}>${option.label}</option>`)}
          </select>
        </label>
      </div>
      <${RunKindDescription} definition=${selectedKind} />
      <${LoadState} loading=${listLoading || kindsLoading} error=${listError || kindError} />
      <p class="debug-operations-count">${t(
        view === "running" ? "debug.cognition.runsCountRunning" : "debug.cognition.runsCountLoaded",
        {
          count: runs.length,
          noun: runs.length === 1 ? t("debug.cognition.runSingular") : t("debug.cognition.runPlural"),
        },
      )}</p>
      ${selectedId && html`<a class="debug-operations-back" href=${cognitionPath("runs")} onClick=${(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(cognitionPath("runs"));
      }}>${t("debug.cognition.backToRuns")}</a>`}
      <${MasterDetail}
        list=${list}
        detail=${selectedId ? html`<${RunDetail} id=${selectedId} />` : runs.length ? html`<${EmptyDetail} noun=${t("debug.cognition.emptyDetailRunNoun")} />` : null}
      />
    </section>
  `;
}

function RunDetail({ id }) {
  const { data, error, loading, reload } = useLoader(() => getCognitionRun(id), [id]);
  useAutoReload(reload, 10_000);
  if (loading || error) return html`<div style="padding:8px;"><${LoadState} loading=${loading} error=${error} /></div>`;
  const { run, transcripts } = data;
  const decisions = data.decisions ?? [];
  const status = run ? runDisplayStatus(run) : null;
  return html`
    <div class="cognition-detail-body">
      <div class="cognition-detail-titlebar">
        <h2 class="cognition-detail-title">${t("debug.cognition.runDetailTitle", { kind: run?.kind ? run.kind.replaceAll("_", " ") : t("debug.cognition.agentFallback") })}</h2>
        ${annotate({ targetType: "agent_run", targetId: id, label: run ? t("debug.cognition.runLabel", { kind: run.kind, id }) : t("debug.cognition.runFallbackLabel", { id }) })}
      </div>
      ${run
        ? html`
          <div style="margin-bottom:12px; display:flex; align-items:center; gap:8px;">
            ${status === "running" && html`<span class="cognition-live-dot" aria-hidden="true"></span>`}
            <${Pill} color=${runStatusColor(status)}>${status}</${Pill}>
            <span style="color:var(--text-secondary);">${run.kind}</span>
          </div>
          ${run.status === "failed" && run.lastError
            ? html`<div class="debug-error" style="margin-bottom:12px;">
                ⚠️ ${t("debug.cognition.failedPrefix", { error: run.lastError })}
                ${run.failureCode
                  ? html`<span class="agent-msg-error-codes"><code>${run.failureCode}</code></span>`
                  : null}
              </div>`
            : ""}
          <${Field} label=${t("debug.cognition.fieldTriggeredBy")}><${TriggerDetail} trigger=${run.trigger} /></${Field}>
          ${run.loopId && html`<${Field} label=${t("debug.cognition.fieldChecksLoop")}><${EntityId} kind="loop" id=${run.loopId} /></${Field}>`}
          <${Field} label=${t("debug.cognition.fieldTokens")}>${runUsageLabel(run, transcripts)}</${Field}>
          <${Field} label=${t("debug.cognition.fieldEnqueued")}>${fmtTs(run.enqueuedAt)}</${Field}>
          ${status === "scheduled" || status === "retrying"
            ? html`<${Field} label=${status === "retrying" ? t("debug.cognition.fieldRetriesAt") : t("debug.cognition.fieldFiresAt")}>
                ${fmtTs(run.nextAttemptAt)}
                <span class="cognition-dim"> (${fmtRel(run.nextAttemptAt)})</span>
              </${Field}>`
            : ""}
          <${Field} label=${t("debug.cognition.fieldLastAttempt")}>${fmtTs(run.lastAttemptAt)}</${Field}>
          <${Field} label=${t("debug.cognition.fieldCompleted")}>${fmtTs(run.completedAt)}</${Field}>
        `
        : html`<div class="debug-empty" style="margin-bottom:12px;">${t("debug.cognition.runPrunedNotice")}</div>`}

      <${Field} label=${t("debug.cognition.fieldRunId")}><span class="cognition-mono">${id}</span></${Field}>
        ${run && html`<${Field} label=${t("debug.cognition.fieldAttempts")}>${run.attempts}</${Field}>
          <${Field} label=${t("debug.cognition.fieldDedupeKey")}>${run.dedupeKey ? html`<code>${run.dedupeKey}</code>` : "—"}</${Field}>`}
      ${decisions.length > 0 && html`<details class="cognition-decision-details"><summary>${t("debug.cognition.admissionChecks", { count: decisions.length })}</summary><${DecisionSection} decisions=${decisions} /></details>`}
      <${DecisionList} title=${t("debug.cognition.synthesisChecks")} decisions=${data.knowledgeDecisions} audit=${data.knowledgeDecisionAudit} />

      <h3 class="cognition-section">${t(transcripts.length > 1 ? "debug.cognition.transcriptHeadingPlural" : "debug.cognition.transcriptHeadingSingle", { count: transcripts.length })}</h3>
      <${TranscriptSlot} id=${id} transcripts=${transcripts} gated=${status === "gated"} />
    </div>
  `;
}

/**
 * The transcript area, or why there is none. A gated run settled on the
 * decision model's skip before any agent turn, so it has nothing to show — the
 * page says so rather than suggesting a transcript went missing. Exported for
 * tests.
 */
export function TranscriptSlot({ id, transcripts, gated }) {
  if (transcripts.length > 0) return html`<${TranscriptViewer} key=${id} refs=${transcripts} />`;
  if (gated) {
    return html`<div class="debug-empty">
      ${t("debug.cognition.transcriptGated")}
    </div>`;
  }
  return html`<div class="debug-empty">${t("debug.cognition.noTranscriptStored")}</div>`;
}

// ── Decision model ──

/** Every decision-model judgement for a run, or nothing when none was made. Exported for tests. */
export function DecisionSection({ decisions }) {
  if (!decisions || decisions.length === 0) return null;
  return html`
    <h3 class="cognition-section">${decisions.length > 1 ? t("debug.cognition.decisionModelCount", { count: decisions.length }) : t("debug.cognition.decisionModel")}</h3>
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
            options=${refs.map((r) => ({ value: r.fileName, label: t("debug.cognition.attemptOption", { attempt: r.attempt }) }))}
            value=${fileName}
            onChange=${setFileName}
          />
        </div>
      `}
      <${LoadState} loading=${loading} error=${error} />
      ${transcript && html`
        <div class="cognition-transcript-block">
          <div class="cognition-transcript-toolbar">
            <span class="cognition-transcript-toolbar-label">${t("debug.cognition.transcriptToolbar")}</span>
            <${Segmented}
              className="cognition-transcript-mode"
              options=${[
                { value: "formatted", label: t("debug.cognition.modeFormatted") },
                { value: "raw", label: t("debug.cognition.modeRaw") },
              ]}
              value=${mode}
              onChange=${setMode}
            />
          </div>
          <div class="cognition-transcript">
            <div class="cognition-transcript-meta">
              ${t("debug.cognition.transcriptMeta", {
                attempt: transcript.attempt,
                kind: transcript.kind,
                start: fmtTs(new Date(transcript.startedAt).toISOString()),
                end: fmtTs(new Date(transcript.finishedAt).toISOString()),
                outcome: transcript.outcome,
              })}
            </div>
            <${TranscriptUsage} transcript=${transcript} />
            ${mode === "raw"
              ? html`<${RawTranscriptBody} transcript=${transcript} />`
              : html`<${FormattedTranscript} transcript=${transcript} />`}
          </div>
        </div>
      `}
    </div>
  `;
}

// Raw view — the full-fidelity event dump: one line per event (its type +
// JSON payload), then the assistant's final text. The debugging fallback.
function RawTranscriptBody({ transcript }) {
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
    <div class="cognition-transcript-final-label">${t("debug.cognition.finalText")}</div>
    <${AssistantMarkdown} text=${transcript.finalText || "—"} />
  `;
}

// A dimmed, collapsible reasoning block. The interactive view's `ThinkingBlock`
// is a live-stream affordance that renders nothing once its turn has settled,
// so a settled transcript needs its own always-showable rendering.
function TranscriptThinking({ text }) {
  return html`
    <details class="cognition-transcript-thinking" style="margin:4px 0;">
      <summary style="cursor:pointer; color:var(--text-secondary); font-size:12px;">${t("debug.cognition.thinking")}</summary>
      <div style="white-space:pre-wrap; color:var(--text-secondary); font-size:12px; margin-top:4px; padding-left:8px; border-left:2px solid var(--border-subtle,rgba(255,255,255,0.12));">${text}</div>
    </details>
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
function FormattedTranscript({ transcript }) {
  const turns = transcriptEventsToTurns(transcript.events ?? []);
  const hasText = turns.some((turn) => turn.parts.some((p) => p.kind === "text"));
  const finalText = transcript.finalText || "";
  const isEmpty = turns.length === 0 && !finalText;
  return html`
    <div class="cognition-transcript-formatted">
      ${isEmpty
        ? html`<div class="debug-empty">${t("debug.cognition.noTranscriptEvents")}</div>`
        : turns.map((turn, i) => html`<${FormattedTurn} key=${i} turn=${turn} />`)}
      ${!hasText && finalText
        ? html`
          <div class="cognition-transcript-final" style="margin-top:10px;">
            <div class="cognition-transcript-final-label">${t("debug.cognition.finalAnswer")}</div>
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

// "Why am I seeing this?" — the procedure behind a durable artifact, named.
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

function BehavioralNotesTab() {
  // The disabled-Brain banner below polls the gate itself.
  const notes = useLoader(() => getCognitionNotes(), []);
  const notesText = notes.data?.content ?? "";

  return html`
    <div class="cognition-memory">
      <${BrainInactiveBanner} />
      <section style="margin-bottom:24px;">
        <div class="cognition-detail-titlebar">
          ${annotate({ targetType: "agent_notes", label: t("debug.cognition.agentNotesTargetLabel") })}
        </div>
        <p class="debug-sub" style="margin:0 0 10px;">
          ${t("debug.cognition.notesIntroPrefix")}<a href="/portal/debug/brain/knowledge">${t("debug.cognition.notesLibraryLink")}</a>.
        </p>
        <${LoadState} loading=${notes.loading} error=${notes.error} />
        ${!notes.loading && !notes.error && html`
          <pre class="cognition-notes">${
            notesText.length > 0 ? notesText : t("debug.cognition.notesEmpty")}</pre>
        `}
      </section>
    </div>
  `;
}

// ── Rail + root ──────────────────────────────────────────────────────

const SECTION_INTROS = {
  runs: ["debug.cognition.introRunsTitle", "debug.cognition.introRunsDesc"],
  notes: ["debug.cognition.introNotesTitle", "debug.cognition.introNotesDesc"],
  observations: ["debug.cognition.introObservationsTitle", "debug.cognition.introObservationsDesc"],
  interest: ["debug.cognition.introInterestTitle", "debug.cognition.introInterestDesc"],
  calibration: ["debug.cognition.introCalibrationTitle", "debug.cognition.introCalibrationDesc"],
  bootstrap: ["debug.cognition.introBootstrapTitle", "debug.cognition.introBootstrapDesc"],
};

export function CognitionView({ subTab, selectedId, developer = false } = {}) {
  // Mirror developer mode for the per-item annotate buttons rendered deep in
  // this page's detail panes (see `pageDevMode` / `annotate`). Synchronous,
  // before children render.
  pageDevMode = developer;
  const section = resolveSection(subTab);
  const pulse = useCognitionPulse();

  return html`
    <div class="cognition-view">
      ${SECTION_INTROS[section] && html`<header class="debug-section-heading"><h1>${t(SECTION_INTROS[section][0])}</h1><p>${t(SECTION_INTROS[section][1])}</p></header>`}
        <div class="cognition-content">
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
  `;
}
