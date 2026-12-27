// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Interest — the ledger of what the owner told Omnesis they care about, on
// the Cognition debug page. Every signal is one deliberate reaction (a task
// accepted, created or ignored; a thumbs on a brief item; a statement in the
// Morning brief conversation), kept with the text it was about and, once the
// embedder has seen it, a vector. The tab shows the ledger, whether each
// signal has its vector yet, a probe that runs one lookup the way a decision
// gate does, and the suggestion-gate verdicts the ledger fed. Read-only: a
// reaction is only ever written through the product surfaces.
//
// Self-contained module (own loader, own formatting) so its host,
// cognition.js, carries only an import and a mount line.

import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getBrainInterest, probeBrainInterest, undoTask } from "../api.js";
import { DecisionList } from "../components/decision-card.js";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";
import { LoadState, Pill, cognitionPath, fmtRel, fmtTs, useLoader } from "./cognition.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

const SOURCE_LABELS = {
  task_accepted: "brain.diagnostics.interest.source.task_accepted",
  task_created: "brain.diagnostics.interest.source.task_created",
  task_ignored: "brain.diagnostics.interest.source.task_ignored",
  task_adopt_undone: "brain.diagnostics.interest.source.task_adopt_undone",
  brief_thumbs_up: "brain.diagnostics.interest.source.brief_thumbs_up",
  brief_not_interested: "brain.diagnostics.interest.source.brief_not_interested",
  statement: "brain.diagnostics.interest.source.statement",
};

/** What the owner did, in words; an unknown source renders as itself. */
export function sourceLabel(source) {
  return SOURCE_LABELS[source] ? t(SOURCE_LABELS[source]) : source;
}

function signalKindLabel(kind) {
  const labels = { task: "brain.diagnostics.interest.kindTask", observation: "brain.diagnostics.interest.kindObservation", statement: "brain.diagnostics.interest.kindStatement" };
  return labels[kind] ? t(labels[kind]) : kind;
}

/** The polarity badge: what it says and the colour it wears. */
export function polarityBadge(signal) {
  if (signal.kind === "statement")
    return signal.polarity === 1 ? { label: t("brain.diagnostics.interest.more"), color: "#86efac" } : { label: t("brain.diagnostics.interest.less"), color: "#fca5a5" };
  return signal.polarity === 1 ? { label: t("brain.diagnostics.interest.wanted"), color: "#86efac" } : { label: t("brain.diagnostics.interest.notWanted"), color: "#fca5a5" };
}

/** Where a signal's subject lives: its task or its observation, when it has one. */
export function signalHref(signal) {
  if (signal.loopId) return { label: t("brain.diagnostics.interest.task"), href: internalKnowledgeHref(`loop:${signal.loopId}`) };
  if (signal.observationId)
    return { label: t("brain.diagnostics.interest.observation"), href: cognitionPath("observations", signal.observationId) };
  return null;
}

/** "3 signals waiting for a vector", or null when nothing waits. */
export function backlogLabel(backlog) {
  if (!Number.isInteger(backlog) || backlog <= 0) return null;
  return t("brain.diagnostics.interest.backlog", { count: backlog, value: formatNumber(backlog) });
}

/** "12 live · 3 superseded · 8 wanted · 3 not wanted · 1 statement". */
export function countsLine(counts) {
  const c = counts ?? {};
  const n = (value) => (Number.isInteger(value) ? value : 0);
  return t("brain.diagnostics.interest.counts", { count: n(c.statements), live: formatNumber(n(c.live)), superseded: formatNumber(n(c.superseded)), positive: formatNumber(n(c.positive)), negative: formatNumber(n(c.negative)), statements: formatNumber(n(c.statements)) });
}

/** "3d" / "today" from an example's age in days. */
export function ageDaysLabel(ageDays) {
  if (!Number.isInteger(ageDays) || ageDays < 0) return "—";
  return ageDays === 0 ? t("brain.diagnostics.interest.today") : t("brain.diagnostics.interest.ageDays", { value: formatNumber(ageDays) });
}

/** Two-decimal similarity, or an em dash. */
export function similarityLabel(similarity) {
  return typeof similarity === "number" && Number.isFinite(similarity) ? formatNumber(similarity, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—";
}

/** "similarity 0.71 by vector" — how the example was matched, when the gateway says. */
export function similarityText(example) {
  const key = example?.basis === "vector" ? "brain.diagnostics.interest.similarityVector" : example?.basis === "words" ? "brain.diagnostics.interest.similarityWords" : "brain.diagnostics.interest.similarity";
  return t(key, { value: similarityLabel(example?.similarity) });
}

/**
 * The probe's answer as the three lists the gate state carries. Every list
 * is present, empty when nothing of that kind resembled the text, so a null
 * result reads as three empty lists rather than a missing one.
 */
export function probeSections(result) {
  return [
    { key: "positive", title: t("brain.diagnostics.interest.positiveExamples"), items: result?.positive ?? [] },
    { key: "negative", title: t("brain.diagnostics.interest.negativeExamples"), items: result?.negative ?? [] },
    { key: "statements", title: t("brain.diagnostics.interest.statementExamples"), items: result?.statements ?? [] },
  ];
}

export function emptyLedgerText() { return t("brain.diagnostics.interest.emptyLedger"); }

/** Filters only the loaded ledger; server totals remain separate from this local result. */
export function filterInterestSignals(signals, query = "", direction = "all") {
  const search = query.trim().toLocaleLowerCase();
  return signals.filter((signal) =>
    (direction === "all" || (direction === "positive" ? signal.polarity === 1 : signal.polarity === -1)) &&
    (!search || `${signal.text ?? ""} ${signal.note ?? ""} ${sourceLabel(signal.source)}`.toLocaleLowerCase().includes(search)),
  );
}

// ── Panel ────────────────────────────────────────────────────────────

function LookupProbe() {
  const [text, setText] = useState("");
  const [probe, setProbe] = useState(null); // { status, text, result?, error? }
  const run = (e) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setProbe({ status: "loading", text: trimmed });
    probeBrainInterest(trimmed).then(
      (data) => setProbe({ status: "ok", text: data.text, result: data.result }),
      (err) => setProbe({ status: "error", text: trimmed, error: err?.message ?? String(err) }),
    );
  };
  return html`<section class="cognition-interest-probe">
    <h3 class="cognition-section">${t("brain.diagnostics.interest.lookup")}</h3>
    <p class="debug-sub" style="margin:0 0 8px;">${t("brain.diagnostics.interest.lookupHelp")}</p>
    <form class="cognition-filters" onSubmit=${run}>
      <input
        class="cognition-interest-probe-input"
        type="text"
        aria-label=${t("brain.diagnostics.interest.lookupText")}
        placeholder=${t("brain.diagnostics.interest.lookupPlaceholder")}
        value=${text}
        onInput=${(e) => setText(e.currentTarget.value)}
      />
      <button type="submit" class="btn-secondary" disabled=${!text.trim() || probe?.status === "loading"}>
        ${probe?.status === "loading" ? t("brain.diagnostics.interest.looking") : t("brain.diagnostics.interest.lookUp")}
      </button>
    </form>
    ${probe?.status === "error" && html`<div class="debug-error">⚠️ ${probe.error}</div>`}
    ${probe?.status === "ok" && html`<div class="cognition-interest-probe-result">
      ${probe.result === null
        ? html`<div class="debug-empty">${t("brain.diagnostics.interest.emptyLookup", { text: probe.text })}</div>`
        : probeSections(probe.result).map((section) => html`<div key=${section.key}>
            <h4 class="cognition-interest-probe-title">${section.title} (${formatNumber(section.items.length)})</h4>
            ${section.items.length === 0
              ? html`<p class="cognition-dim">${t("brain.diagnostics.interest.none")}</p>`
              : html`<ul class="cognition-interest-examples">
                  ${section.items.map((example, index) => html`<li key=${index}>
                    <span class="cognition-interest-example-text">${example.text}</span>
                    ${example.note && html`<span class="cognition-dim"> — “${example.note}”</span>`}
                    <span class="cognition-dim"> · ${example.direction === "more" ? t("brain.diagnostics.interest.more") : example.direction === "less" ? t("brain.diagnostics.interest.less") : example.direction ?? sourceLabel(example.source)} · ${ageDaysLabel(example.ageDays)} · ${similarityText(example)}</span>
                  </li>`)}
                </ul>`}
          </div>`)}
    </div>`}
  </section>`;
}

function SignalRow({ signal, nowMs, searching }) {
  const [expanded, setExpanded] = useState(false);
  const badge = polarityBadge(signal);
  const link = signalHref(signal);
  return html`<tr class=${signal.supersededAt ? "cognition-interest-superseded" : ""}>
    <td><${Pill} color=${badge.color}>${badge.label}</${Pill}></td>
    <td>${signalKindLabel(signal.kind)}</td>
    <td>${sourceLabel(signal.source)}</td>
    <td class="cognition-interest-text">
      ${!searching && signal.text?.length > 145
        ? html`<span>${expanded ? signal.text : Array.from(signal.text).slice(0, 140).join("").trimEnd() + "…"} <button type="button" class="brain-signal-toggle" aria-expanded=${expanded} onClick=${() => setExpanded(!expanded)}>${t(expanded ? "content.mergeCand.collapse" : "content.loadMore.showMore")}</button></span>`
        : html`<span>${signal.text}</span>`}
      <span class="brain-signal-mobile-origin">${signalKindLabel(signal.kind)} · ${sourceLabel(signal.source)} · ${fmtRel(signal.createdAt, nowMs)} · ${signal.embedded ? t("brain.diagnostics.interest.vectorAvailable") : t("brain.diagnostics.interest.wordMatching")}</span>
      ${signal.note && html`<div class="cognition-dim">“${signal.note}”</div>`}
    </td>
    <td title=${fmtTs(signal.createdAt)}>${fmtRel(signal.createdAt, nowMs)}</td>
    <td class="num" title=${signal.embedded ? t("brain.diagnostics.interest.hasVector") : t("brain.diagnostics.interest.noVector")}>${signal.embedded ? "✓" : "—"}</td>
    <td>
      ${link?.href && html`<a href=${link.href}>${link.label}</a>`}
      ${signal.supersededAt && html`<div class="cognition-dim" title=${fmtTs(signal.supersededAt)}>${t("brain.diagnostics.interest.supersededAt", { time: fmtRel(signal.supersededAt, nowMs) })}</div>`}
    </td>
  </tr>`;
}

/**
 * Brain suggestions the gate kept out of Tasks. t("brain.diagnostics.interest.offerAgain") undoes the
 * withholding through the task ledger, so the suggestion appears in Tasks as
 * if the gate had let it through; the list is read again once it lands.
 */
function WithheldSection({ withheld, nowMs, onChanged }) {
  const [busySeq, setBusySeq] = useState(null);
  const [error, setError] = useState(null);
  const offer = (entry) => {
    setBusySeq(entry.seq);
    setError(null);
    undoTask(entry.seq).then(
      () => {
        setBusySeq(null);
        onChanged();
      },
      (err) => {
        setBusySeq(null);
        setError(err?.message ?? String(err));
      },
    );
  };
  return html`<section class="cognition-interest-withheld">
    <h3 class="cognition-section">${t("brain.diagnostics.interest.withheldCount", { value: formatNumber(withheld.length) })}</h3>
    <p class="debug-sub" style="margin:0 0 8px;">${t("brain.diagnostics.interest.withheldHelp")}</p>
    ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
    ${withheld.length === 0
      ? html`<p class="cognition-dim cognition-interest-withheld-empty">${t("brain.diagnostics.interest.nothingWithheld")}</p>`
      : html`<ul class="cognition-interest-withheld-list">
          ${withheld.map((entry) => html`<li key=${entry.seq} class="cognition-interest-withheld-row">
            <div class="cognition-interest-withheld-body">
              <a href=${internalKnowledgeHref(`loop:${entry.loopId}`)} class="cognition-interest-withheld-title">${entry.title}</a>
              ${entry.note && html`<div class="cognition-dim">${entry.note}</div>`}
              <div class="cognition-dim" title=${fmtTs(entry.at)}>${fmtRel(entry.at, nowMs)}</div>
            </div>
            <button
              type="button"
              class="btn-secondary cognition-interest-offer"
              disabled=${busySeq !== null}
              onClick=${() => offer(entry)}
            >${busySeq === entry.seq ? t("brain.diagnostics.interest.offering") : t("brain.diagnostics.interest.offerAgain")}</button>
          </li>`)}
        </ul>`}
  </section>`;
}

export function InterestTab() {
  const { data, error, loading, reload } = useLoader(() => getBrainInterest({ limit: 200 }), []);
  const [section, setSection] = useState("signals");
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState("all");
  const nowMs = Date.now();
  const signals = data?.signals ?? [];
  const filteredSignals = filterInterestSignals(signals, query, direction);
  const decisions = data?.decisions ?? [];
  const backlog = backlogLabel(data?.backlog);
  return html`<div class="cognition-interest">
    <${LoadState} loading=${loading} error=${error} onRetry=${reload} />
    ${data && html`
      <p class="debug-sub cognition-interest-status" style="margin:0 0 12px;">
        <strong>${data.enabled ? t("brain.diagnostics.interest.ledgerOn") : t("brain.diagnostics.interest.ledgerOff")}</strong>
        ${!data.enabled && html`<span class="cognition-dim">${t("brain.diagnostics.interest.disabledHelp")}</span>`}
        <span class="cognition-dim"> · ${countsLine(data.counts)}</span>
        ${backlog && html`<span class="cognition-interest-backlog"> · ${backlog}</span>`}
        <button type="button" class="btn-tiny" style="margin-left:8px;" onClick=${reload}>${t("brain.diagnostics.interest.refresh")}</button>
      </p>
      <nav class="brain-diagnostic-tabs" aria-label=${t("brain.diagnostics.interest.sections")}>
        ${[["signals", t("brain.diagnostics.interest.signalsTab"), signals.length], ["decisions", t("brain.diagnostics.interest.decisionsTab"), decisions.length], ["withheld", t("brain.diagnostics.interest.withheldTab"), (data.withheld ?? []).length], ["lookup", t("brain.diagnostics.interest.lookupTab"), null]].map(([key, label, count]) => html`<button type="button" aria-pressed=${section === key} onClick=${() => setSection(key)}>${label}${count !== null && html`<span>${formatNumber(count)}</span>`}</button>`)}
      </nav>
      <section class="brain-interest-panel" hidden=${section !== "signals"} aria-label=${t("brain.diagnostics.interest.signals")}>
      <div class="brain-diagnostic-toolbar"><label class="brain-diagnostic-search">${t("brain.diagnostics.interest.search")}<input type="search" value=${query} onInput=${(event) => setQuery(event.currentTarget.value)} placeholder=${t("brain.diagnostics.interest.searchPlaceholder")} /></label><label>${t("brain.diagnostics.interest.direction")}<select value=${direction} onChange=${(event) => setDirection(event.currentTarget.value)}><option value="all">${t("brain.diagnostics.interest.allReactions")}</option><option value="positive">${t("brain.diagnostics.interest.positiveFilter")}</option><option value="negative">${t("brain.diagnostics.interest.negativeFilter")}</option></select></label><span>${t("brain.diagnostics.interest.loaded", { visible: formatNumber(filteredSignals.length), total: formatNumber(signals.length) })}</span></div>
      <h3 class="cognition-section">${t(data.counts && signals.length < data.counts.live + data.counts.superseded ? "brain.diagnostics.interest.signalsNewest" : "brain.diagnostics.interest.signalsCount", { value: formatNumber(signals.length) })}</h3>
      ${filteredSignals.length === 0
        ? html`<div class="debug-empty">${signals.length ? t("brain.diagnostics.interest.noMatches") : emptyLedgerText()}${signals.length > 0 && html`<button class="kn-button" onClick=${() => { setQuery(""); setDirection("all"); }}>${t("brain.diagnostics.interest.clearFilters")}</button>`}</div>`
        : html`<div class="portal-table-wrap brain-ledger-scroll" role="region" aria-label=${t("brain.diagnostics.interest.recordedSignals")} tabindex="0">
            <table class="debug-table cognition-interest-table">
              <thead>
                <tr>
                  <th>${t("brain.diagnostics.interest.reaction")}</th>
                  <th>${t("brain.diagnostics.interest.kind")}</th>
                  <th>${t("brain.diagnostics.interest.how")}</th>
                  <th>${t("brain.diagnostics.interest.subject")}</th>
                  <th>${t("brain.diagnostics.interest.when")}</th>
                  <th class="num" title=${t("brain.diagnostics.interest.hasVector")}>${t("brain.diagnostics.interest.vector")}</th>
                  <th>${t("brain.diagnostics.interest.where")}</th>
                </tr>
              </thead>
              <tbody>
                ${filteredSignals.map((signal) => html`<${SignalRow} key=${signal.id} signal=${signal} nowMs=${nowMs} searching=${!!query.trim()} />`)}
              </tbody>
            </table>
          </div>`}
      </section>
      <section class="brain-interest-panel" hidden=${section !== "decisions"} aria-label=${t("brain.diagnostics.interest.gateDecisions")}>
      <h3 class="cognition-section">${t("brain.diagnostics.interest.decisionsCount", { value: formatNumber(decisions.length) })}</h3>
      <p class="debug-sub" style="margin:0 0 8px;">${t("brain.diagnostics.interest.decisionsHelp")}</p>
      <${DecisionList}
        decisions=${decisions}
        showSubject=${false}
        emptyText=${t("brain.diagnostics.interest.emptyDecisions")}
      />
      </section>
      <section class="brain-interest-panel" hidden=${section !== "withheld"} aria-label=${t("brain.diagnostics.interest.withheld")}><${WithheldSection} withheld=${data.withheld ?? []} nowMs=${nowMs} onChanged=${reload} /></section>
      <section class="brain-interest-panel" hidden=${section !== "lookup"} aria-label=${t("brain.diagnostics.interest.testLookup")}><${LookupProbe} /></section>
    `}
  </div>`;
}
