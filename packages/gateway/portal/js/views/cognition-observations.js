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
import { useState } from "preact/hooks";
import { Segmented } from "../components/segmented.js";
import { LoadMore } from "../components/load-more.js";
import { navigate } from "../lib/router.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import {
  getCognitionMorningBrief,
  getCognitionObservation,
  getCognitionWouldPush,
  getCognitionObservations,
} from "../api.js";
import {
  ArtifactProvenance,
  BrainInactiveBanner,
  DocList,
  EmptyDetail,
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
import { DecisionList } from "../components/decision-card.js";
import { t, tRich } from "../lib/i18n.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

export const OBSERVATION_STATE_FILTERS = [
  { value: "open", get label() { return t("debug.obs.filterOpen"); } },
  { value: "live", get label() { return t("debug.obs.filterLive"); } },
  { value: "held", get label() { return t("debug.obs.filterHeld"); } },
  { value: "shipped", get label() { return t("debug.obs.filterShipped"); } },
  { value: "dropped", get label() { return t("debug.obs.filterDropped"); } },
  { value: "all", get label() { return t("debug.obs.filterAll"); } },
];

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
  get below_bar() { return t("debug.obs.closeBelowBar"); },
  get expired() { return t("debug.obs.closeExpired"); },
  get stale() { return t("debug.obs.closeStale"); },
  get superseded() { return t("debug.obs.closeSuperseded"); },
  get already_known() { return t("debug.obs.closeAlreadyKnown"); },
  get unsupported() { return t("debug.obs.closeUnsupported"); },
  get suppressed() { return t("debug.obs.closeSuppressed"); },
  get withdrawn() { return t("debug.obs.closeWithdrawn"); },
};

/** Why an observation waits or closed, as a sentence; null without a reason. */
export function closeReasonLabel(reason) {
  if (!reason) return null;
  return CLOSE_REASONS[reason] ?? String(reason).replaceAll("_", " ");
}

const levelText = (value, max) => (typeof value === "number" ? `${value}/${max}` : "—");

/**
 * The decision model's three judgements as display parts: consequence
 * (0–4), timing (0–3) and the probability the user already knows it.
 * Null scores — no judgement yet, or the judgement was unavailable —
 * read as dashes.
 */
export function observationScoreParts(scores) {
  return [
    { key: "consequence", label: t("debug.obs.scoreConsequence"), value: levelText(scores?.consequence, 4) },
    { key: "timing", label: t("debug.obs.scoreTiming"), value: levelText(scores?.timing, 3) },
    {
      key: "alreadyKnown",
      label: t("debug.obs.scoreAlreadyKnown"),
      value: typeof scores?.alreadyKnown === "number" ? `${Math.round(scores.alreadyKnown * 100)}%` : "—",
    },
  ];
}

/** "C 3/4 · T 2/3 · K 20%" — the compact score line a list row shows. */
export function observationScoreSummary(scores) {
  if (!scores) return t("debug.obs.notScored");
  const [c, tm, k] = observationScoreParts(scores);
  return `C ${c.value} · T ${tm.value} · K ${k.value}`;
}

/** Where the brief message an observation shipped in opens; null when it never shipped. */
export function shippedMessageHref(observation) {
  const id = observation?.shippedConversationId;
  return id ? `/portal/agent/${encodeURIComponent(id)}` : null;
}

function navigateTo(href) {
  return (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
}

// ── Components ───────────────────────────────────────────────────────

const VIEWS = [
  { value: "observations", get label() { return t("debug.obs.viewObservations"); } },
  { value: "brief", get label() { return t("debug.obs.viewBrief"); } },
  { value: "would-push", get label() { return t("debug.obs.viewWouldPush"); } },
];

export function ObservationsTab({ selectedId }) {
  const [view, setView] = useState("observations");
  return html`
    <section class=${`debug-operations${selectedId ? " has-selection" : ""}`}>
      <${BrainInactiveBanner} />
      <div class="cognition-filters">
        <${Segmented} options=${VIEWS} value=${selectedId ? "observations" : view} onChange=${(next) => {
          setView(next);
          if (selectedId) navigate(cognitionPath("observations"));
        }} />
      </div>
      ${selectedId || view === "observations"
        ? html`<${ObservationList} selectedId=${selectedId} />`
        : view === "brief"
          ? html`<${MorningBriefPanel} />`
          : html`<${WouldPushLog} />`}
    </section>
  `;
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
  const list = html`<div>
    ${page.loaded && items.length === 0
      ? html`<div class="debug-empty" style="padding:16px;">${t("debug.obs.emptyInState")}</div>`
      : items.map((o) => html`
        <${ListRow} key=${o.id} section="observations" id=${o.id} selected=${o.id === selectedId}>
          <div class="cognition-row-top">
            <span class="cognition-row-pills">
              <${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}>
              <span class="cognition-row-kind">${observationScoreSummary(o.scores ?? o.notedScores)}</span>
            </span>
            <span class="cognition-row-time" title=${fmtTs(o.createdAt)}>${fmtRel(o.createdAt, nowMs)}</span>
          </div>
          <div class="cognition-row-title">${o.summary || t("debug.obs.untitledObs")}</div>
          ${o.closeReason && html`<div class="cognition-row-sub">${closeReasonLabel(o.closeReason)}</div>`}
        </${ListRow}>`)}
    <${LoadMore}
      hasMore=${page.hasMore}
      loading=${page.loadingMore}
      error=${page.loadMoreError}
      onLoadMore=${page.loadMore}
      label=${t("debug.obs.loadMore")}
    />
  </div>`;
  return html`
    <div class="cognition-filters">
      <${Segmented} options=${OBSERVATION_STATE_FILTERS} value=${state} onChange=${setState} />
    </div>
    <${LoadState} loading=${page.loading} error=${page.error} />
    ${selectedId && html`<a class="debug-operations-back" href=${cognitionPath("observations")} onClick=${navigateTo(cognitionPath("observations"))}>${t("debug.obs.backToObs")}</a>`}
    <${MasterDetail}
      list=${list}
      detail=${selectedId
        ? html`<${ObservationDetail} id=${selectedId} />`
        : items.length ? html`<${EmptyDetail} noun=${t("debug.obs.emptyDetailNoun")} />` : null}
    />
  `;
}

function ScoresField({ label, scores }) {
  if (!scores) return html`<${Field} label=${label}><span class="cognition-id-empty">${t("debug.obs.notScored")}</span></${Field}>`;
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
        <span class="meta-annotation-verify" title=${t("debug.obs.claimVerdictTitle")}>${c.verification}</span>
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
export function ObservationDetail({ id, content = null, embedded = false }) {
  const { data, error, loading } = useLoader(() => getCognitionObservation(id), [id]);
  if (loading || error) return html`<div style="padding:8px;"><${LoadState} loading=${loading} error=${error} /></div>`;
  const { observation: o, relatedLoops, decisions, provenance } = data;
  const shippedHref = shippedMessageHref(o);
  return html`
    <div class="cognition-detail-body">
      <div class="cognition-detail-titlebar">
        ${!embedded && html`<h2 class="cognition-detail-title">${o.summary || t("debug.obs.untitledParens")}</h2>`}
        ${annotate({ targetType: "route", label: t("debug.obs.annotateLabel", { id: o.id }), deepLink: cognitionPath("observations", o.id) })}
      </div>
      <div style="margin-bottom:12px;">
        <${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}>
        ${o.closeReason && html`<span style="color:var(--text-secondary);">${closeReasonLabel(o.closeReason)}</span>`}
      </div>
      ${content ?? html`<${Field} label=${t("debug.obs.fieldWhy")}>${o.why || "—"}</${Field}>`}
      <${ScoresField} label=${t("debug.obs.fieldLatestScores")} scores=${o.scores} />
      <${ScoresField} label=${t("debug.obs.fieldNotedScores")} scores=${o.notedScores} />
      <${Field} label=${t("debug.obs.fieldShippedIn")}>
        ${shippedHref
          ? html`<a href=${shippedHref} onClick=${navigateTo(shippedHref)}>${t("debug.obs.morningBriefMessage")}</a>
              <span class="cognition-dim"> · ${fmtTs(o.shippedAt)}${o.shippedMessageId ? html` · <code>${o.shippedMessageId}</code>` : ""}</span>`
          : html`<span class="cognition-id-empty">${t("debug.obs.notShipped")}</span>`}
      </${Field}>
      <${Field} label=${t("debug.obs.fieldWindow")}>
        ${o.windowStart ? fmtTs(o.windowStart) : t("debug.obs.fromNoting")} → ${o.relevantUntil ? fmtTs(o.relevantUntil) : t("debug.obs.noEnd")}
      </${Field}>
      ${o.wouldPushAt && html`<${Field} label=${t("debug.obs.fieldWouldPush")}>${fmtTs(o.wouldPushAt)}</${Field}>`}
      ${o.userAction && html`<${Field} label=${t("debug.obs.fieldUserAction")}>${o.userAction}</${Field}>`}
      <${Field} label=${t("debug.obs.fieldCitations")}><${DocList} docs=${o.citations} /></${Field}>
      <${Field} label=${t("debug.obs.fieldClaims")}><${ClaimList} claims=${o.claims} /></${Field}>
      <${Field} label=${t("debug.obs.fieldRelatedLoops")}>
        ${relatedLoops?.length
          ? html`<span class="cognition-idlist">${relatedLoops.map((loop) => html`<span key=${loop.id}>
              <${EntityId} kind="loop" id=${loop.id} />${loop.title ? ` ${loop.title}` : ""}${loop.state ? html` <span class="cognition-dim">(${loop.state})</span>` : ""}
            </span>`)}</span>`
          : html`<span class="cognition-id-empty">—</span>`}
      </${Field}>
      <${Field} label=${t("debug.obs.fieldNotedByRun")}><${EntityId} kind="run" id=${o.createdByRun} /></${Field}>
      <${Field} label=${t("debug.obs.fieldWhySeeing")}><${ArtifactProvenance} provenance=${provenance} /></${Field}>
      <${Field} label=${t("debug.obs.fieldUserAuthored")}>${o.userAuthored ? t("debug.obs.userAuthoredYes") : t("debug.obs.userAuthoredNo")}</${Field}>
      <${Field} label=${t("debug.obs.fieldCreated")}>${fmtTs(o.createdAt)}</${Field}>
      <${Field} label=${t("debug.obs.fieldUpdated")}>${fmtTs(o.updatedAt)}</${Field}>
      ${o.closedAt && html`<${Field} label=${t("debug.obs.fieldClosed")}>${fmtTs(o.closedAt)}</${Field}>`}
      <h3 class="cognition-section">${t("debug.obs.salienceHeading", { count: decisions?.length ?? 0 })}</h3>
      <${DecisionList} decisions=${decisions ?? []} showSubject=${false} emptyText=${t("debug.obs.salienceEmpty")} />
      <details class="debug-operations-advanced"><summary>${t("debug.obs.advanced")}</summary>
        <${Field} label=${t("debug.obs.fieldId")}><span class="cognition-mono">${o.id}</span></${Field}>
      </details>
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
      <label class="debug-operations-kind">${t("debug.obs.briefDayLabel")}
        <input class="cognition-date-input" type="date" aria-label=${t("debug.obs.briefDayAria")} value=${day} onInput=${(e) => setDay(e.currentTarget.value)} />
      </label>
      ${day && html`<button type="button" class="btn-tiny" onClick=${() => setDay("")}>${t("debug.obs.briefLatest")}</button>`}
    </div>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && html`
      ${sent
        ? html`<p class="debug-sub">
            ${tRich("debug.obs.briefSentSummary", {
              sentAt: fmtTs(sent.sentAt),
              day: sent.day,
              count: sent.itemCount,
              itemNoun: t(sent.itemCount === 1 ? "debug.obs.itemSingular" : "debug.obs.itemPlural"),
              run: html`<${EntityId} kind="run" id=${sent.runId} />`,
              link: html`<a href=${`/portal/agent/${encodeURIComponent(sent.conversationId)}`} onClick=${navigateTo(`/portal/agent/${encodeURIComponent(sent.conversationId)}`)}>${t("debug.obs.openConversation")}</a>`,
            })}
          </p>`
        : html`<p class="debug-sub">${day ? t("debug.obs.noBriefForDay", { day }) : t("debug.obs.noBriefYet")}${items.length ? t("debug.obs.waitingToBeSent") : ""}</p>`}
      ${items.length === 0
        ? sent ? html`<div class="debug-empty">${t("debug.obs.noItems")}</div>` : null
        : html`<div class="debug-table-scroll" role="region" aria-label=${t("debug.obs.briefTableAria")} tabindex="0"><table class="debug-table">
            <thead><tr><th class="num">${t("debug.obs.colRank")}</th><th>${t("debug.obs.colObservation")}</th><th>${t("debug.obs.colState")}</th><th>${t("debug.obs.colScores")}</th></tr></thead>
            <tbody>
              ${items.map((item) => html`<tr key=${`${item.rank}:${item.observationId}`}>
                <td class="num">${item.rank}</td>
                <td><${ObservationLink} id=${item.observationId}>${item.observation?.summary ?? item.observationId}</${ObservationLink}></td>
                <td>${item.observation ? html`<${Pill} color=${observationStateColor(item.observation.state)}>${item.observation.state}</${Pill}>` : t("debug.obs.pruned")}</td>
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
    <p class="debug-sub">${t("debug.obs.wouldPushIntro")}</p>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && (items.length === 0
      ? html`<div class="debug-empty">${t("debug.obs.wouldPushEmpty")}</div>`
      : html`<div class="debug-table-scroll" role="region" aria-label=${t("debug.obs.wouldPushAria")} tabindex="0"><table class="debug-table">
          <thead><tr><th>${t("debug.obs.colObservation")}</th><th>${t("debug.obs.colWouldPush")}</th><th>${t("debug.obs.colState")}</th><th>${t("debug.obs.colShipped")}</th><th>${t("debug.obs.colRelevantUntil")}</th><th>${t("debug.obs.colNotedScores")}</th></tr></thead>
          <tbody>
            ${items.map((entry) => html`<tr key=${entry.id}>
              <td><${ObservationLink} id=${entry.id}>${entry.summary}</${ObservationLink}></td>
              <td title=${fmtTs(entry.wouldPushAt)}>${fmtRel(entry.wouldPushAt)}</td>
              <td><${Pill} color=${observationStateColor(entry.state)}>${entry.state}</${Pill}></td>
              <td>${entry.shippedAt ? fmtTs(entry.shippedAt) : "—"}</td>
              <td>${entry.relevantUntil ? fmtTs(entry.relevantUntil) : "—"}</td>
              <td class="cognition-dim">${observationScoreSummary(entry.notedScores)}</td>
            </tr>`)}
          </tbody>
        </table></div>`)}
  </div>`;
}
