// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Observations — the Cognition inspector's view of what agent runs noted for
// the morning brief. An observation is never shown to the user directly: the
// morning run rechecks every live or held one, ships the best into that
// morning's message, holds the rest below the bar, or drops one with a
// reason. This view lists them with the decision model's scores, opens one
// with its decisions and provenance, shows the "would have pushed" log, and
// shows the item list one day's morning brief carried. Strictly read-only.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { useState } from "preact/hooks";
import { Segmented } from "../components/segmented.js";
import { InspectorClose, InspectorSections } from "./cognition-layout.js";
import { LoadMore } from "../components/load-more.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import {
  getCognitionMorningBrief,
  getCognitionObservation,
  getCognitionWouldPush,
  getCognitionObservations,
} from "../api.js";
import {
  ArtifactProvenance,
  DocList,
  EntityId,
  Field,
  ListRow,
  LoadState,
  MasterDetail,
  Pill,
  annotate,
  cognitionPath,
  fmtRel,
  fmtTs,
  useLoader,
} from "./cognition.js";
import { knowledgePath } from "./knowledge-reader.js";
import { DecisionList } from "../components/decision-card.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

export const OBSERVATION_STATE_FILTERS = [
  { value: "open", get label() { return t("brain.activity.observations.open"); } },
  { value: "live", get label() { return t("brain.activity.observations.live"); } },
  { value: "held", get label() { return t("brain.activity.observations.held"); } },
  { value: "shipped", get label() { return t("brain.activity.observations.shipped"); } },
  { value: "dropped", get label() { return t("brain.activity.observations.dropped"); } },
  { value: "all", get label() { return t("brain.activity.all"); } },
];

function observationStateLabel(state) {
  return ["live","held","shipped","dropped"].includes(state) ? t(`brain.activity.observations.status.${state}`) : state;
}

export function observationStateColor(state) {
  switch (state) {
    case "live": return "#86efac";
    case "held": return "#fde68a";
    case "shipped": return "#93c5fd";
    case "dropped": return "#cbd5e1";
    default: return "#94a3b8";
  }
}

const CLOSE_REASONS = {
  below_bar: "brain.activity.observations.closeReason.below_bar",
  expired: "brain.activity.observations.closeReason.expired",
  stale: "brain.activity.observations.closeReason.stale",
  superseded: "brain.activity.observations.closeReason.superseded",
  already_known: "brain.activity.observations.closeReason.already_known",
  unsupported: "brain.activity.observations.closeReason.unsupported",
  suppressed: "brain.activity.observations.closeReason.suppressed",
  withdrawn: "brain.activity.observations.closeReason.withdrawn",
};

/** Why an observation waits or closed, as a sentence; null without a reason. */
export function closeReasonLabel(reason) {
  if (!reason) return null;
  return CLOSE_REASONS[reason] ? t(CLOSE_REASONS[reason]) : String(reason).replaceAll("_", " ");
}

const levelText = (value, max) => (typeof value === "number" ? `${formatNumber(value)}/${formatNumber(max)}` : "—");

/**
 * The decision model's three judgements as display parts: consequence
 * (0–4), timing (0–3) and the probability the user already knows it.
 * Null scores — no judgement yet, or the judgement was unavailable —
 * read as dashes.
 */
export function observationScoreParts(scores) {
  return [
    { key: "consequence", get label() { return t("brain.activity.observations.consequence"); }, value: levelText(scores?.consequence, 4) },
    { key: "timing", get label() { return t("brain.activity.observations.timing"); }, value: levelText(scores?.timing, 3) },
    {
      key: "alreadyKnown",
      get label() { return t("brain.activity.observations.alreadyKnown"); },
      value: typeof scores?.alreadyKnown === "number" ? formatNumber(scores.alreadyKnown, {style:"percent",maximumFractionDigits:0}) : "—",
    },
  ];
}

/** Named scores keep list rows readable without learning abbreviations. */
export function observationScoreSummary(scores) {
  if (!scores) return t("brain.activity.observations.unscored");
  const parts = observationScoreParts(scores);
  return t("brain.activity.observations.summary", Object.fromEntries(parts.map((part) => [part.key,part.value])));
}

/** Where the brief message an observation shipped in opens; null when it never shipped. */
export function shippedMessageHref(observation) {
  const id = observation?.shippedConversationId;
  return id ? `/portal/agent/${encodeURIComponent(id)}` : null;
}

function navigateTo(href) {
  return (e) => {
    if ((e.button != null && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
}

/** A changed filter clears the selected inspector without adding a stale detail to browser history. */
export function applyObservationFilterChange(selectedId, currentValue, nextValue, setValue) {
  if (currentValue === nextValue) return false;
  setValue(nextValue);
  if (selectedId) replaceRoute(cognitionPath("observations"));
  return true;
}

// ── Components ───────────────────────────────────────────────────────

const VIEWS = [
  { value: "observations", get label() { return t("brain.activity.observations.title"); } },
  { value: "brief", get label() { return t("brain.activity.observations.brief"); } },
  { value: "would-push", get label() { return t("brain.activity.observations.wouldPush"); } },
];

export function ObservationsTab({ selectedId }) {
  const [view, setView] = useState("observations");
  return html`
    <section class=${`debug-operations cognition-observations${selectedId ? " has-selection" : ""}`}>
        <div class="cognition-filters">
        <${Segmented} options=${VIEWS} value=${selectedId ? "observations" : view} onChange=${(next) => applyObservationFilterChange(selectedId, selectedId ? "observations" : view, next, setView)} />
      </div>
      ${selectedId || view === "observations"
        ? html`<${ObservationList} selectedId=${selectedId} />`
        : view === "brief"
          ? html`<${MorningBriefPanel} />`
          : html`<${WouldPushLog} />`}
    </section>
  `;
}

function ScoreColumns({ scores, header = false }) {
  const parts = observationScoreParts(scores);
  return html`<span class="observation-score-grid">
    ${parts.map(({ key, label, value }) => html`<span key=${key}>
      ${header ? label : html`<span class="observation-score-key">${label} </span>${value}`}
    </span>`)}
  </span>`;
}

function ObservationList({ selectedId }) {
  const [state, setState] = useState("open");
  const page = useCursorPage({
    resetKey: `observations:${state}`,
    pageSize: 50,
    loadPage: ({ limit, cursor }) =>
      getCognitionObservations({ ...(state === "all" ? {} : { state }), limit, cursor }),
  });
  const items = page.items;
  const nowMs = Date.now();
  const list = html`<div class="observation-results">
    ${items.length > 0 && html`<div class="observation-columns" aria-hidden="true"><span>${t("brain.activity.observations.single")}</span><span>${t("brain.activity.state")}</span><${ScoreColumns} header /><span>${t("brain.activity.created")}</span></div>`}
    ${page.loaded && items.length === 0
      ? html`<div class="debug-empty" style="padding:24px 16px;">
          <p>${state === "all" ? t("brain.activity.observations.noRecords") : t("brain.activity.observations.noState")}</p>
          ${state === "all"
            ? html`<p>${t("brain.activity.observations.emptyHelp")}</p>`
            : html`<button type="button" class="btn-secondary" onClick=${() => applyObservationFilterChange(selectedId, state, "all", setState)}>${t("brain.activity.observations.showAll")}</button>`}
        </div>`
      : items.map((o) => html`
        <${ListRow} key=${o.id} section="observations" id=${o.id} selected=${o.id === selectedId} className="observation-row">
          <span class="observation-row-summary"><strong>${o.summary || t("brain.activity.observations.untitled")}</strong>${o.closeReason && html`<span>${closeReasonLabel(o.closeReason)}</span>`}</span>
          <span class="observation-row-state"><${Pill} color=${observationStateColor(o.state)}>${observationStateLabel(o.state)}</${Pill}></span>
          <span class="observation-row-scores" title=${o.scores ? t("brain.activity.latestScores") : o.notedScores ? t("brain.activity.observations.notedScores") : t("brain.activity.observations.unscored")}>
            <${ScoreColumns} scores=${o.scores ?? o.notedScores} />
          </span>
          <time class="observation-row-time" title=${fmtTs(o.createdAt)}>${fmtRel(o.createdAt, nowMs)}</time>
        </${ListRow}>`)}
    <${LoadMore}
      hasMore=${page.hasMore}
      loading=${page.loadingMore}
      error=${page.loadMoreError}
      onLoadMore=${page.loadMore}
      label=${t("brain.activity.loadObservations")}
    />
  </div>`;
  return html`
    <div class="cognition-filters">
      <${Segmented} options=${OBSERVATION_STATE_FILTERS} value=${state} onChange=${(next) => applyObservationFilterChange(selectedId, state, next, setState)} />
    </div>
    <div class="observation-result-count">
      ${page.loaded && html`<strong>${t("brain.activity.observations.count", { count: items.length, number: formatNumber(items.length), more: page.isPartial ? t("brain.activity.observations.more") : "" })}</strong>`}
      ${state === "open" && html`<span>${t("brain.records.delivery")}</span>`}
    </div>
    <${LoadState} loading=${page.loading} error=${page.error} onRetry=${page.reload} />
    <${MasterDetail}
      list=${list}
      detail=${selectedId
        ? html`<${ObservationDetail} key=${selectedId} id=${selectedId} />`
        : null}
    />
  `;
}

function ScoresField({ label, scores }) {
  if (!scores) return html`<${Field} label=${label}><span class="cognition-id-empty">${t("brain.activity.observations.unscored")}</span></${Field}>`;
  return html`<${Field} label=${label}>
    <span class="cognition-observation-scores">
      ${observationScoreParts(scores).map((part) => html`<span key=${part.key}>${part.label} <strong>${part.value}</strong></span>`)}
    </span>
    <div class="cognition-dim">${scores.modelId ? html`<code>${scores.modelId}</code> · ` : ""}${fmtTs(scores.at)}</div>
  </${Field}>`;
}

function ClaimList({ claims }) {
  if (!claims || claims.length === 0) return html`<span class="cognition-id-empty">—</span>`;
  return html`<div>
    ${claims.map((c, i) => html`<div class="meta-annotation" key=${`${c.docId}:${i}`}>
      <div class="meta-annotation-head">
        <span class="meta-annotation-verify" title=${t("brain.activity.observations.entailment")}>${c.verification}</span>
      </div>
      <div class="meta-enriched-phrase meta-annotation-quote" title=${c.quote}>“${c.quote}”</div>
      <${EntityId} kind="doc" id=${c.docId} />
    </div>`)}
  </div>`;
}

/**
 * One observation: its scores, claims, the brief message it shipped in,
 * related loops, the run that noted it, and every salience decision. The
 * Library embeds it (`embedded`, with the synthesis as `content`).
 */
export function ObservationDetail({ id, content = null, embedded = false, showHeading = !embedded }) {
  const [tab, setTab] = useState("content");
  const { data, error, loading, reload } = useLoader(() => getCognitionObservation(id), [id]);
  if (loading || error) return html`<div class="cognition-detail-body observation-inspector">${!embedded && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${cognitionPath("observations")} /></div>`}<${LoadState} loading=${loading} error=${error} onRetry=${reload} /></div>`;
  const { observation: o, relatedLoops, decisions, provenance } = data;
  const shippedHref = shippedMessageHref(o);
  return html`
    <div class="cognition-detail-body observation-inspector">
      <div class="cognition-detail-titlebar">
        ${showHeading && html`<h2 class="cognition-detail-title">${o.summary || t("brain.activity.observations.untitledDetail")}</h2>`}
        ${annotate({ targetType: "route", label: `Observation ${o.id}`, deepLink: cognitionPath("observations", o.id) })}
        ${!embedded && html`<${InspectorClose} href=${cognitionPath("observations")} />`}
      </div>
      <div class="observation-delivery">
        <strong>${observationStateLabel(o.state)}</strong>
        ${o.closeReason && html`<span>${closeReasonLabel(o.closeReason)}</span>`}
        ${!embedded && html`<a href=${`${knowledgePath(id)}?kind=observation`}>${t("brain.library.title")}</a>`}
      </div>
      <div class="observation-inspector-tabs">
        <${InspectorSections} options=${[{value:"content",label:t("brain.activity.content")},{value:"evidence",label:t("brain.activity.evidence")},{value:"decisions",label:t("brain.activity.decisions"),count:decisions?.length ?? 0},{value:"record",label:t("brain.activity.record")}]} value=${tab} onChange=${setTab} />
      </div>
      ${tab === "content" && html`<section aria-label=${t("brain.activity.observations.content")}>
        ${content ?? html`<div class="observation-reason"><h3>${t("brain.activity.observations.why")}</h3><p>${o.why || t("brain.activity.observations.noExplanation")}</p></div>`}
        <${Field} label=${t("brain.activity.observations.shippedIn")}>
          ${shippedHref && html`<a href=${shippedHref} onClick=${navigateTo(shippedHref)}>${t("brain.activity.observations.briefMessage")}</a> `}
          ${o.shippedAt ? fmtTs(o.shippedAt) : !shippedHref && (o.state === "shipped" ? t("brain.activity.observations.shipped") : t("brain.activity.observations.notShipped"))}
          ${o.shippedMessageId && html`<code> ${o.shippedMessageId}</code>`}
        </${Field}>
        <${ScoresField} label=${!o.scores && o.notedScores ? t("brain.activity.observations.notedScores") : t("brain.activity.latestScores")} scores=${o.scores ?? o.notedScores} />
        ${o.createdByRun && html`<${Field} label=${t("brain.activity.observations.notedBy")}><${EntityId} kind="run" id=${o.createdByRun} /></${Field}>`}
      </section>`}
      ${tab === "evidence" && html`<section aria-label=${t("brain.activity.observations.evidence")}>
      <${Field} label=${t("brain.activity.observations.citations")}><${DocList} docs=${o.citations} /></${Field}>
      <${Field} label=${t("brain.activity.observations.claims")}><${ClaimList} claims=${o.claims} /></${Field}>
      <${Field} label=${t("brain.activity.observations.relatedLoops")}>
        ${relatedLoops?.length
          ? html`<span class="cognition-idlist">${relatedLoops.map((loop) => html`<span key=${loop.id}>
              <${EntityId} kind="loop" id=${loop.id} />${loop.title ? ` ${loop.title}` : ""}${loop.state ? html` <span class="cognition-dim">(${loop.state})</span>` : ""}
            </span>`)}</span>`
          : html`<span class="cognition-id-empty">—</span>`}
      </${Field}>
      </section>`}
      ${tab === "record" && html`<section aria-label=${t("brain.activity.observations.record")}>
        <${ScoresField} label=${t("brain.activity.observations.notedScores")} scores=${o.notedScores} />
      <${Field} label=${t("brain.activity.observations.window")}>
        ${o.windowStart ? fmtTs(o.windowStart) : t("brain.activity.observations.fromNoting")} → ${o.relevantUntil ? fmtTs(o.relevantUntil) : t("brain.activity.observations.noEnd")}
      </${Field}>
      ${o.wouldPushAt && html`<${Field} label=${t("brain.activity.observations.wouldPush")}>${fmtTs(o.wouldPushAt)}</${Field}>`}
      ${o.userAction && html`<${Field} label=${t("brain.activity.observations.userAction")}>${o.userAction}</${Field}>`}
      <${Field} label=${t("brain.activity.observations.notedBy")}><${EntityId} kind="run" id=${o.createdByRun} /></${Field}>
      <${Field} label=${t("brain.activity.observations.provenance")}><${ArtifactProvenance} provenance=${provenance} /></${Field}>
      <${Field} label=${t("brain.activity.observations.userWriting")}>${o.userAuthored ? t("brain.activity.observations.userAuthoredYes") : t("brain.activity.observations.userAuthoredNo")}</${Field}>
      <${Field} label=${t("brain.activity.created")}>${fmtTs(o.createdAt)}</${Field}>
      <${Field} label=${t("brain.activity.updated")}>${fmtTs(o.updatedAt)}</${Field}>
      ${o.closedAt && html`<${Field} label=${t("brain.activity.observations.closed")}>${fmtTs(o.closedAt)}</${Field}>`}
        <${Field} label=${t("brain.activity.id")}><span class="cognition-mono">${o.id}</span></${Field}>
      </section>`}
      ${tab === "decisions" && html`<section aria-label=${t("brain.activity.observations.decisionSection")}>
      <h3 class="cognition-section">${t("brain.activity.observations.salience", {number:formatNumber(decisions?.length ?? 0)})}</h3>
      <${DecisionList} decisions=${decisions ?? []} showSubject=${false} emptyText=${t("brain.activity.observations.notJudged")} />
      </section>`}
    </div>
  `;
}

function ObservationLink({ id, children }) {
  const href = cognitionPath("observations", id);
  return html`<a href=${href} onClick=${navigateTo(href)}>${children}</a>`;
}

function MorningBriefPanel() {
  const [day, setDay] = useState("");
  const { data, error, loading } = useLoader(() => getCognitionMorningBrief(day || undefined), [day]);
  const sent = data?.sent ?? null;
  const items = data?.items ?? [];
  return html`<div class="cognition-morning-brief">
    <div class="cognition-filters">
      <label class="debug-operations-kind">${t("brain.activity.observations.day")}
        <input class="cognition-date-input" type="date" aria-label=${t("brain.activity.observations.briefDay")} value=${day} onInput=${(e) => setDay(e.currentTarget.value)} />
      </label>
      ${day && html`<button type="button" class="btn-tiny" onClick=${() => setDay("")}>${t("brain.activity.observations.latest")}</button>`}
    </div>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && html`
      ${sent
        ? html`<p class="debug-sub">
            ${t("brain.activity.observations.sent", {count:sent.itemCount,number:formatNumber(sent.itemCount),at:fmtTs(sent.sentAt),day:sent.day})} ·
            ${t("brain.activity.runs.runLabel")} <${EntityId} kind="run" id=${sent.runId} /> ·
            <a href=${`/portal/agent/${encodeURIComponent(sent.conversationId)}`} onClick=${navigateTo(`/portal/agent/${encodeURIComponent(sent.conversationId)}`)}>${t("brain.activity.observations.openConversation")}</a>
          </p>`
        : html`<p class="debug-sub">${day ? t("brain.activity.observations.noBriefDay", {day}) : t("brain.activity.observations.noBrief")}${items.length ? ` ${t("brain.activity.observations.waitingToSend")}` : ""}</p>`}
      ${items.length === 0
        ? sent ? html`<div class="debug-empty">${t("brain.activity.observations.noItems")}</div>` : null
        : html`<div class="debug-table-scroll" role="region" aria-label=${t("brain.activity.observations.briefItems")} tabindex="0"><table class="debug-table">
            <thead><tr><th class="num">${t("brain.activity.observations.rank")}</th><th>${t("brain.activity.observations.single")}</th><th>${t("brain.activity.state")}</th><th>${t("brain.activity.observations.scores")}</th></tr></thead>
            <tbody>
              ${items.map((item) => html`<tr key=${`${item.rank}:${item.observationId}`}>
                <td class="num">${formatNumber(item.rank)}</td>
                <td><${ObservationLink} id=${item.observationId}>${item.observation?.summary ?? item.observationId}</${ObservationLink}></td>
                <td>${item.observation ? html`<${Pill} color=${observationStateColor(item.observation.state)}>${observationStateLabel(item.observation.state)}</${Pill}>` : t("brain.activity.observations.pruned")}</td>
                <td class="cognition-dim">${observationScoreSummary(item.observation?.scores)}</td>
              </tr>`)}
            </tbody>
          </table></div>`}
    `}
  </div>`;
}

function WouldPushLog() {
  const { data, error, loading } = useLoader(() => getCognitionWouldPush({ limit: 200 }), []);
  const items = data?.items ?? [];
  return html`<div>
    <p class="debug-sub">
      ${t("brain.activity.observations.wouldPushHelp")}
    </p>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && (items.length === 0
      ? html`<div class="debug-empty">${t("brain.activity.observations.noWouldPush")}</div>`
      : html`<div class="debug-table-scroll" role="region" aria-label=${t("brain.activity.observations.wouldPush")} tabindex="0"><table class="debug-table">
          <thead><tr><th>${t("brain.activity.observations.single")}</th><th>${t("brain.activity.observations.wouldPushAt")}</th><th>${t("brain.activity.state")}</th><th>${t("brain.activity.observations.shipped")}</th><th>${t("brain.activity.observations.relevantUntil")}</th><th>${t("brain.activity.observations.notedScores")}</th></tr></thead>
          <tbody>
            ${items.map((entry) => html`<tr key=${entry.id}>
              <td><${ObservationLink} id=${entry.id}>${entry.summary}</${ObservationLink}></td>
              <td title=${fmtTs(entry.wouldPushAt)}>${fmtRel(entry.wouldPushAt)}</td>
              <td><${Pill} color=${observationStateColor(entry.state)}>${observationStateLabel(entry.state)}</${Pill}></td>
              <td>${entry.shippedAt ? fmtTs(entry.shippedAt) : "—"}</td>
              <td>${entry.relevantUntil ? fmtTs(entry.relevantUntil) : "—"}</td>
              <td class="cognition-dim">${observationScoreSummary(entry.notedScores)}</td>
            </tr>`)}
          </tbody>
        </table></div>`)}
  </div>`;
}
