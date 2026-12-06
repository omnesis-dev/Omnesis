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
import { DecisionList } from "../components/decision-card.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

export const OBSERVATION_STATE_FILTERS = [
  { value: "open", label: "Open" },
  { value: "live", label: "Live" },
  { value: "held", label: "Held" },
  { value: "shipped", label: "Shipped" },
  { value: "dropped", label: "Dropped" },
  { value: "all", label: "All" },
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
  below_bar: "Below the bar this morning",
  expired: "Its window ended before it shipped",
  stale: "Cited evidence changed or disappeared",
  superseded: "Its loops resolved or a newer observation replaced it",
  already_known: "The user already knows it",
  unsupported: "The entailment check rejected its claims",
  suppressed: "The user asked not to see it",
  withdrawn: "The noting agent withdrew it",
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
    { key: "consequence", label: "Consequence", value: levelText(scores?.consequence, 4) },
    { key: "timing", label: "Timing", value: levelText(scores?.timing, 3) },
    {
      key: "alreadyKnown",
      label: "Already known",
      value: typeof scores?.alreadyKnown === "number" ? `${Math.round(scores.alreadyKnown * 100)}%` : "—",
    },
  ];
}

/** Named scores keep list rows readable without learning abbreviations. */
export function observationScoreSummary(scores) {
  if (!scores) return "not scored";
  return observationScoreParts(scores).map((part) => `${part.label} ${part.value}`).join(" · ");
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
  { value: "observations", label: "Observations" },
  { value: "brief", label: "Morning brief" },
  { value: "would-push", label: "Would have pushed" },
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
    <div class="observation-columns" aria-hidden="true"><span>Observation</span><span>State</span><span>Latest scores</span><span>Created</span></div>
    ${page.loaded && items.length === 0
      ? html`<div class="debug-empty" style="padding:24px 16px;">
          <p>${state === "all" ? "No observations recorded yet." : "No observations in this state."}</p>
          ${state === "all"
            ? html`<p>Agent runs add observations when they find something worth considering for the morning brief.</p>`
            : html`<button type="button" class="btn-secondary" onClick=${() => applyObservationFilterChange(selectedId, state, "all", setState)}>Show all observations</button>`}
        </div>`
      : items.map((o) => html`
        <${ListRow} key=${o.id} section="observations" id=${o.id} selected=${o.id === selectedId} className="observation-row">
          <span class="observation-row-summary"><strong>${o.summary || "Untitled observation"}</strong>${o.closeReason && html`<span>${closeReasonLabel(o.closeReason)}</span>`}</span>
          <span class="observation-row-state"><${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}></span>
          <span class="observation-row-scores">${observationScoreSummary(o.scores ?? o.notedScores)}</span>
          <time class="observation-row-time" title=${fmtTs(o.createdAt)}>${fmtRel(o.createdAt, nowMs)}</time>
        </${ListRow}>`)}
    <${LoadMore}
      hasMore=${page.hasMore}
      loading=${page.loadingMore}
      error=${page.loadMoreError}
      onLoadMore=${page.loadMore}
      label="Load more observations"
    />
  </div>`;
  return html`
    <div class="cognition-filters">
      <${Segmented} options=${OBSERVATION_STATE_FILTERS} value=${state} onChange=${(next) => applyObservationFilterChange(selectedId, state, next, setState)} />
    </div>
    <div class="observation-result-count">${items.length} ${items.length === 1 ? "observation" : "observations"}${page.isPartial ? " · More available" : ""}</div>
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
  if (!scores) return html`<${Field} label=${label}><span class="cognition-id-empty">not scored</span></${Field}>`;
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
        <span class="meta-annotation-verify" title="Entailment verdict from the morning recheck">${c.verification}</span>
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
  const [tab, setTab] = useState("content");
  const { data, error, loading, reload } = useLoader(() => getCognitionObservation(id), [id]);
  if (loading || error) return html`<div class="cognition-detail-body observation-inspector">${!embedded && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${cognitionPath("observations")} /></div>`}<${LoadState} loading=${loading} error=${error} onRetry=${reload} /></div>`;
  const { observation: o, relatedLoops, decisions, provenance } = data;
  const shippedHref = shippedMessageHref(o);
  return html`
    <div class="cognition-detail-body observation-inspector">
      <div class="cognition-detail-titlebar">
        ${!embedded && html`<h2 class="cognition-detail-title">${o.summary || "(untitled)"}</h2>`}
        ${annotate({ targetType: "route", label: `Observation ${o.id}`, deepLink: cognitionPath("observations", o.id) })}
        ${!embedded && html`<${InspectorClose} href=${cognitionPath("observations")} />`}
      </div>
      <div style="margin-bottom:12px;">
        <${Pill} color=${observationStateColor(o.state)}>${o.state}</${Pill}>
        ${o.closeReason && html`<span style="color:var(--text-secondary);">${closeReasonLabel(o.closeReason)}</span>`}
      </div>
      <div class="observation-inspector-tabs">
        <${InspectorSections} options=${[{value:"content",label:"Content"},{value:"evidence",label:"Evidence"},{value:"decisions",label:"Decisions",count:decisions?.length ?? 0},{value:"record",label:"Record"}]} value=${tab} onChange=${setTab} />
      </div>
      ${tab === "content" && html`<section aria-label="Observation content">
        ${content ?? html`<div class="observation-reason"><h3>Why it matters</h3><p>${o.why || "No explanation was recorded."}</p></div>`}
        <${ScoresField} label="Latest scores" scores=${o.scores} />

      <${Field} label="Shipped in">
        ${shippedHref
          ? html`<a href=${shippedHref} onClick=${navigateTo(shippedHref)}>Morning brief message</a>
              <span class="cognition-dim"> · ${fmtTs(o.shippedAt)}${o.shippedMessageId ? html` · <code>${o.shippedMessageId}</code>` : ""}</span>`
          : html`<span class="cognition-id-empty">not shipped</span>`}
      </${Field}>
      </section>`}
      ${tab === "evidence" && html`<section aria-label="Observation evidence">
      <${Field} label="Citations"><${DocList} docs=${o.citations} /></${Field}>
      <${Field} label="Claims"><${ClaimList} claims=${o.claims} /></${Field}>
      <${Field} label="Related loops">
        ${relatedLoops?.length
          ? html`<span class="cognition-idlist">${relatedLoops.map((loop) => html`<span key=${loop.id}>
              <${EntityId} kind="loop" id=${loop.id} />${loop.title ? ` ${loop.title}` : ""}${loop.state ? html` <span class="cognition-dim">(${loop.state})</span>` : ""}
            </span>`)}</span>`
          : html`<span class="cognition-id-empty">—</span>`}
      </${Field}>
      </section>`}
      ${tab === "record" && html`<section aria-label="Observation record">
        <${ScoresField} label="Scores when noted" scores=${o.notedScores} />
      <${Field} label="Window">
        ${o.windowStart ? fmtTs(o.windowStart) : "from noting"} → ${o.relevantUntil ? fmtTs(o.relevantUntil) : "no end"}
      </${Field}>
      ${o.wouldPushAt && html`<${Field} label="Would have pushed">${fmtTs(o.wouldPushAt)}</${Field}>`}
      ${o.userAction && html`<${Field} label="User action">${o.userAction}</${Field}>`}
      <${Field} label="Noted by run"><${EntityId} kind="run" id=${o.createdByRun} /></${Field}>
      <${Field} label="Why am I seeing this?"><${ArtifactProvenance} provenance=${provenance} /></${Field}>
      <${Field} label="User's own writing">${o.userAuthored ? "Yes — every citation is the user's" : "No"}</${Field}>
      <${Field} label="Created">${fmtTs(o.createdAt)}</${Field}>
      <${Field} label="Updated">${fmtTs(o.updatedAt)}</${Field}>
      ${o.closedAt && html`<${Field} label="Closed">${fmtTs(o.closedAt)}</${Field}>`}
        <${Field} label="Id"><span class="cognition-mono">${o.id}</span></${Field}>
      </section>`}
      ${tab === "decisions" && html`<section aria-label="Observation decisions">
      <h3 class="cognition-section">Salience decisions (${decisions?.length ?? 0})</h3>
      <${DecisionList} decisions=${decisions ?? []} showSubject=${false} emptyText="No salience judgements recorded." />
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
      <label class="debug-operations-kind">Day
        <input class="cognition-date-input" type="date" aria-label="Morning brief day" value=${day} onInput=${(e) => setDay(e.currentTarget.value)} />
      </label>
      ${day && html`<button type="button" class="btn-tiny" onClick=${() => setDay("")}>Latest</button>`}
    </div>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && html`
      ${sent
        ? html`<p class="debug-sub">
            Sent ${fmtTs(sent.sentAt)} for ${sent.day} with ${sent.itemCount} ${sent.itemCount === 1 ? "item" : "items"} ·
            run <${EntityId} kind="run" id=${sent.runId} /> ·
            <a href=${`/portal/agent/${encodeURIComponent(sent.conversationId)}`} onClick=${navigateTo(`/portal/agent/${encodeURIComponent(sent.conversationId)}`)}>open the conversation</a>
          </p>`
        : html`<p class="debug-sub">${day ? `No morning brief was sent for ${day}.` : "No morning brief has been sent yet."}${items.length ? " The ranked items below are waiting to be sent." : ""}</p>`}
      ${items.length === 0
        ? sent ? html`<div class="debug-empty">No items.</div>` : null
        : html`<div class="debug-table-scroll" role="region" aria-label="Morning brief items" tabindex="0"><table class="debug-table">
            <thead><tr><th class="num">Rank</th><th>Observation</th><th>State</th><th>Scores</th></tr></thead>
            <tbody>
              ${items.map((item) => html`<tr key=${`${item.rank}:${item.observationId}`}>
                <td class="num">${item.rank}</td>
                <td><${ObservationLink} id=${item.observationId}>${item.observation?.summary ?? item.observationId}</${ObservationLink}></td>
                <td>${item.observation ? html`<${Pill} color=${observationStateColor(item.observation.state)}>${item.observation.state}</${Pill}>` : "pruned"}</td>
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
      Observations noted at the top consequence level with a deadline before the next morning brief.
      Omnesis sends no same-day push; this log records when one would have fired.
    </p>
    <${LoadState} loading=${loading} error=${error} />
    ${!loading && !error && (items.length === 0
      ? html`<div class="debug-empty">No observation would have pushed.</div>`
      : html`<div class="debug-table-scroll" role="region" aria-label="Would have pushed" tabindex="0"><table class="debug-table">
          <thead><tr><th>Observation</th><th>Would push</th><th>State</th><th>Shipped</th><th>Relevant until</th><th>Scores when noted</th></tr></thead>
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
