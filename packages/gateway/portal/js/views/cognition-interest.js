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

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getBrainInterest, probeBrainInterest, undoTask } from "../api.js";
import { DecisionList } from "../components/decision-card.js";
import { internalKnowledgeHref } from "./knowledge-claim-markdown.js";
import { BrainInactiveBanner, LoadState, Pill, cognitionPath, fmtRel, fmtTs, useLoader } from "./cognition.js";
import { t } from "../lib/i18n.js";

// ── Pure helpers (exported for tests) ────────────────────────────────

const SOURCE_LABELS = {
  get task_accepted() { return t("debug.interest.srcAccepted"); },
  get task_created() { return t("debug.interest.srcCreated"); },
  get task_ignored() { return t("debug.interest.srcIgnored"); },
  get task_adopt_undone() { return t("debug.interest.srcUndone"); },
  get brief_thumbs_up() { return t("debug.interest.srcBriefUp"); },
  get brief_not_interested() { return t("debug.interest.srcBriefDown"); },
  get statement() { return t("debug.interest.srcStatement"); },
};

/** What the owner did, in words; an unknown source renders as itself. */
export function sourceLabel(source) {
  return SOURCE_LABELS[source] ?? source;
}

/** The polarity badge: what it says and the colour it wears. */
export function polarityBadge(signal) {
  if (signal.kind === "statement")
    return signal.polarity === 1 ? { label: t("debug.interest.polMore"), color: "#86efac" } : { label: t("debug.interest.polLess"), color: "#fca5a5" };
  return signal.polarity === 1 ? { label: t("debug.interest.polWanted"), color: "#86efac" } : { label: t("debug.interest.polNotWanted"), color: "#fca5a5" };
}

/** Where a signal's subject lives: its task or its observation, when it has one. */
export function signalHref(signal) {
  if (signal.loopId) return { label: t("debug.interest.hrefTask"), href: internalKnowledgeHref(`loop:${signal.loopId}`) };
  if (signal.observationId)
    return { label: t("debug.interest.hrefObs"), href: cognitionPath("observations", signal.observationId) };
  return null;
}

/** "3 signals waiting for a vector", or null when nothing waits. */
export function backlogLabel(backlog) {
  if (!Number.isInteger(backlog) || backlog <= 0) return null;
  return t("debug.interest.backlog", { count: backlog, noun: t(backlog === 1 ? "debug.interest.signalSingular" : "debug.interest.signalPlural") });
}

/** "12 live · 3 superseded · 8 wanted · 3 not wanted · 1 statement". */
export function countsLine(counts) {
  const c = counts ?? {};
  const n = (value) => (Number.isInteger(value) ? value : 0);
  return [
    t("debug.interest.cntLive", { count: n(c.live) }),
    t("debug.interest.cntSuperseded", { count: n(c.superseded) }),
    t("debug.interest.cntWanted", { count: n(c.positive) }),
    t("debug.interest.cntNotWanted", { count: n(c.negative) }),
    t("debug.interest.cntStatement", { count: n(c.statements), noun: t(n(c.statements) === 1 ? "debug.interest.statementSingular" : "debug.interest.statementPlural") }),
  ].join(" · ");
}

/** "3d" / "today" from an example's age in days. */
export function ageDaysLabel(ageDays) {
  if (!Number.isInteger(ageDays) || ageDays < 0) return "—";
  return ageDays === 0 ? t("debug.interest.today") : t("debug.interest.daysAgo", { days: ageDays });
}

/** Two-decimal similarity, or an em dash. */
export function similarityLabel(similarity) {
  return typeof similarity === "number" && Number.isFinite(similarity) ? similarity.toFixed(2) : "—";
}

/** "similarity 0.71 by vector" — how the example was matched, when the gateway says. */
export function similarityText(example) {
  const basis = example?.basis === "vector" || example?.basis === "words" ? t("debug.interest.simByBasis", { basis: example.basis }) : "";
  return t("debug.interest.simText", { value: similarityLabel(example?.similarity), basis });
}

/**
 * The probe's answer as the three lists the gate state carries. Every list
 * is present, empty when nothing of that kind resembled the text, so a null
 * result reads as three empty lists rather than a missing one.
 */
export function probeSections(result) {
  return [
    { key: "positive", title: t("debug.interest.probeWanted"), items: result?.positive ?? [] },
    { key: "negative", title: t("debug.interest.probeNegative"), items: result?.negative ?? [] },
    { key: "statements", title: t("debug.interest.probeStatements"), items: result?.statements ?? [] },
  ];
}

export const EMPTY_LEDGER_TEXT =
  "Accept or ignore a suggestion, or give a brief item a thumbs, to teach Omnesis what you care about.";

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
    <h3 class="cognition-section">${t("debug.interest.tryLookup")}</h3>
    <p class="debug-sub" style="margin:0 0 8px;">
      ${t("debug.interest.lookupDesc")}
    </p>
    <form class="cognition-filters" onSubmit=${run}>
      <input
        class="cognition-interest-probe-input"
        type="text"
        aria-label=${t("debug.interest.lookupAria")}
        placeholder=${t("debug.interest.lookupPlaceholder")}
        value=${text}
        onInput=${(e) => setText(e.currentTarget.value)}
      />
      <button type="submit" class="btn-secondary" disabled=${!text.trim() || probe?.status === "loading"}>
        ${probe?.status === "loading" ? t("debug.interest.looking") : t("debug.interest.lookUp")}
      </button>
    </form>
    ${probe?.status === "error" && html`<div class="debug-error">⚠️ ${probe.error}</div>`}
    ${probe?.status === "ok" && html`<div class="cognition-interest-probe-result">
      ${probe.result === null
        ? html`<div class="debug-empty">${t("debug.interest.nothingResembles", { text: probe.text })}</div>`
        : probeSections(probe.result).map((section) => html`<div key=${section.key}>
            <h4 class="cognition-interest-probe-title">${section.title} (${section.items.length})</h4>
            ${section.items.length === 0
              ? html`<p class="cognition-dim">${t("debug.interest.none")}</p>`
              : html`<ul class="cognition-interest-examples">
                  ${section.items.map((example, index) => html`<li key=${index}>
                    <span class="cognition-interest-example-text">${example.text}</span>
                    ${example.note && html`<span class="cognition-dim"> — “${example.note}”</span>`}
                    <span class="cognition-dim"> · ${example.direction ?? sourceLabel(example.source)} · ${ageDaysLabel(example.ageDays)} · ${similarityText(example)}</span>
                  </li>`)}
                </ul>`}
          </div>`)}
    </div>`}
  </section>`;
}

function SignalRow({ signal, nowMs }) {
  const badge = polarityBadge(signal);
  const link = signalHref(signal);
  return html`<tr class=${signal.supersededAt ? "cognition-interest-superseded" : ""}>
    <td><${Pill} color=${badge.color}>${badge.label}</${Pill}></td>
    <td>${signal.kind}</td>
    <td>${sourceLabel(signal.source)}</td>
    <td class="cognition-interest-text">
      <span>${signal.text}</span>
      ${signal.note && html`<div class="cognition-dim">“${signal.note}”</div>`}
    </td>
    <td title=${fmtTs(signal.createdAt)}>${fmtRel(signal.createdAt, nowMs)}</td>
    <td class="num" title=${signal.embedded ? t("debug.interest.hasVector") : t("debug.interest.noVector")}>${signal.embedded ? "✓" : "—"}</td>
    <td>
      ${link?.href && html`<a href=${link.href}>${link.label}</a>`}
      ${signal.supersededAt && html`<div class="cognition-dim" title=${fmtTs(signal.supersededAt)}>${t("debug.interest.supersededAt", { when: fmtRel(signal.supersededAt, nowMs) })}</div>`}
    </td>
  </tr>`;
}

/**
 * Brain suggestions the gate kept out of Tasks. "Offer again" undoes the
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
    <h3 class="cognition-section">${t("debug.interest.withheldHeading", { count: withheld.length })}</h3>
    <p class="debug-sub" style="margin:0 0 8px;">
      ${t("debug.interest.withheldDesc")}
    </p>
    ${error && html`<div class="debug-error">⚠️ ${error}</div>`}
    ${withheld.length === 0
      ? html`<p class="cognition-dim cognition-interest-withheld-empty">${t("debug.interest.nothingWithheld")}</p>`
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
            >${busySeq === entry.seq ? t("debug.interest.offering") : t("debug.interest.offerAgain")}</button>
          </li>`)}
        </ul>`}
  </section>`;
}

export function InterestTab() {
  const { data, error, loading, reload } = useLoader(() => getBrainInterest({ limit: 200 }), []);
  const nowMs = Date.now();
  const signals = data?.signals ?? [];
  const decisions = data?.decisions ?? [];
  const backlog = backlogLabel(data?.backlog);
  return html`<div class="cognition-interest">
    <${BrainInactiveBanner} />
    <${LoadState} loading=${loading} error=${error} />
    ${data && html`
      <p class="debug-sub cognition-interest-status" style="margin:0 0 12px;">
        <strong>${data.enabled ? t("debug.interest.ledgerOn") : t("debug.interest.ledgerOff")}</strong>
        ${!data.enabled && html`<span class="cognition-dim">${t("debug.interest.ledgerOffNote")}</span>`}
        <span class="cognition-dim"> · ${countsLine(data.counts)}</span>
        ${backlog && html`<span class="cognition-interest-backlog"> · ${backlog}</span>`}
        <button type="button" class="btn-tiny" style="margin-left:8px;" onClick=${reload}>${t("debug.maintenance.refresh")}</button>
      </p>
      <${WithheldSection} withheld=${data.withheld ?? []} nowMs=${nowMs} onChanged=${reload} />
      <${LookupProbe} />
      <h3 class="cognition-section">${t("debug.interest.signalsHeading", { count: signals.length, newest: data.counts && signals.length < data.counts.live + data.counts.superseded ? t("debug.interest.newestSuffix") : "" })}</h3>
      ${signals.length === 0
        ? html`<div class="debug-empty">${t("debug.interest.emptyLedger")}</div>`
        : html`<div class="portal-table-wrap" style="overflow-x:auto;">
            <table class="debug-table cognition-interest-table">
              <thead>
                <tr>
                  <th>${t("debug.interest.colReaction")}</th>
                  <th>${t("debug.interest.colKind")}</th>
                  <th>${t("debug.interest.colHow")}</th>
                  <th>${t("debug.interest.colAbout")}</th>
                  <th>${t("debug.interest.colWhen")}</th>
                  <th class="num" title=${t("debug.interest.hasVector")}>${t("debug.interest.colVector")}</th>
                  <th>${t("debug.interest.colWhere")}</th>
                </tr>
              </thead>
              <tbody>
                ${signals.map((signal) => html`<${SignalRow} key=${signal.id} signal=${signal} nowMs=${nowMs} />`)}
              </tbody>
            </table>
          </div>`}
      <h3 class="cognition-section">${t("debug.interest.gateDecisionsHeading", { count: decisions.length })}</h3>
      <p class="debug-sub" style="margin:0 0 8px;">
        ${t("debug.interest.gateDecisionsDesc")}
      </p>
      <${DecisionList}
        decisions=${decisions}
        showSubject=${false}
        emptyText=${t("debug.interest.gateDecisionsEmpty")}
      />
    `}
  </div>`;
}
