// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { inspectQuestionIndex } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { brainRecordPath } from "../lib/brain-sections.js";
import { RecordInspection } from "./cognition-record.js";
import { navigate } from "../lib/router.js";
import { InspectorSections } from "./cognition-layout.js";
import { BrainExcerpt } from "./brain-excerpt.js";
import { RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";
import { InspectionState, inspectionTime, Refresh, useInspection, decisionLabel, matchLabel, InspectionPager } from "./brain-inspection.js";
import { knowledgeHistoryPath, knowledgeKinds, kindLabel, knowledgePath as library } from "./knowledge-reader.js";
import { IndexStatus } from "./knowledge-answer-checks.js";

const base = "/portal/debug/brain/questions";
const entry = (id) => `${base}/${encodeURIComponent(id)}`;
const claimPath = (id, claimId) => `${library(id)}?claim=${encodeURIComponent(claimId)}`;

function Words({ words, matched = [], onWord, label }) {
  if (!words?.length) return null;
  return html`<div class="bi-words">
    ${label && html`<span>${label}</span>`}
    ${words.map(word => onWord ? html`<button type="button" key=${word}
      class=${matched.includes(word) ? "bi-found" : ""}
      aria-label=${t("brain.questions.wordTip", { word })}
      onClick=${() => onWord(word)}>${word}</button>` : html`<span class="bi-chip" key=${word}>${word}</span>`)}
  </div>`;
}

function ClaimStatus({ claim }) {
  const saved = claim.verification === "verified" ? t("content.knowledge.badgeVerified") :
    claim.verification === "unverified" ? t("content.knowledge.badgeUnverified") :
    claim.verification === "rejected" ? t("content.knowledge.badgeRejected") : null;
  const reason = claim.epistemicStatus === "disputed" ? t("brain.questions.disputed") :
    claim.epistemicStatus === "unsupported" && claim.modality !== "question" ? t("brain.questions.unsupported") : null;
  return html`<div class="bi-line">
    ${saved && html`<span>${t("brain.questions.saved", {status:saved})}</span>`}
    ${reason && html`<span>${reason}</span>`}
    ${claim.wording && html`<span>${t("brain.questions.wording",{phrase:claim.wording})}</span>`}
  </div>`;
}

function Claims({ page, claims, onWord }) {
  return html`<ul class="bi-rows">
    ${claims.map(claim => html`<li key=${claim.claimId}>
      <a href=${claimPath(page.id,claim.claimId)}>${claim.text}${claim.truncated && "…"}</a>
      <${ClaimStatus} claim=${claim} />
      <${Words} words=${claim.cues} onWord=${onWord} />
    </li>`)}
  </ul>`;
}

function reviewBasis(basis) {
  switch (basis) {
    case "different_scope": return t("brain.questions.differentScope");
    case "earlier_state": return t("brain.questions.earlierState");
    case "already_reflected": return t("brain.questions.alreadyReflected");
    case "insufficient_evidence": return t("brain.questions.insufficient");
    case "claim_removed": return t("brain.questions.removed");
    case "marked_disputed": return t("brain.questions.disputed");
    case "source_cited": return t("brain.questions.cited");
    case "unattributed_change": return t("brain.questions.unattributed");
    case "unexplained_review": return t("brain.questions.unexplained");
    default: return null;
  }
}

function Lead({ page, lead, sources }) {
  const claim = [...page.questions,...page.assertions].find(c=>c.claimId===lead.claimId);
  return html`<li class="bi-lead">
    <div class="bi-tools">
      <${RefLink} target=${`source:${lead.sourceId}`} sources=${sources}>${lead.sourceTitle || t("brain.questions.untitled")}<//>
      <span class="bi-outcome" data-state=${lead.disposition || "waiting"}>${decisionLabel(lead.disposition)}</span>
    </div>
    <div class="bi-line">
      <strong>${matchLabel(lead.reason)}</strong>
      <span>${t("brain.questions.arrived", {date: inspectionTime(lead.routedAt)})}</span>
      <a href=${knowledgeHistoryPath(page.id,lead.nodeRevision)}>${t("brain.questions.revision",{revision:formatNumber(lead.nodeRevision)})}</a>
    </div>
    ${!lead.claimId ? html`<p class="bi-caption">${t("brain.questions.prior")}</p>` : html`<p><span class="bi-caption">${lead.nodeRevision === page.revision ? t("brain.questions.matchedTo") : t("brain.questions.current")}</span> <a href=${claimPath(page.id,lead.claimId)}>${claim?.text || lead.claimId}${claim?.truncated && "…"}</a></p>`}
    <a href=${brainRecordPath(lead.sourceId)}>${t("brain.record.inspect")}</a>
    ${lead.disposition && html`<div class="bi-line">
      ${lead.reviewedAt != null && html`<span>${t("brain.questions.reviewed", {date:inspectionTime(lead.reviewedAt)})}</span>`}
      ${lead.resultRevision != null && html`<a href=${knowledgeHistoryPath(page.id,lead.resultRevision)}>${t("brain.questions.result",{number:formatNumber(lead.resultRevision)})}</a>`}
      ${lead.basis && html`<span>${reviewBasis(lead.basis)}</span>`}
    </div>`}
  </li>`;
}

export function IndexDetail({ page, onWord, pager }) {
  const sources = useOriginalSources(page?.validity === "current" ? page : null,
    item => item.leads.map(lead => "source:" + lead.sourceId));
  if (!page) return html`<p class="brain-empty">${t("brain.questions.empty")}</p>`;
  const current = page.validity === "current";
  const pending = page.assertions.filter(c=>c.followUp);
  const other = page.assertions.filter(c=>!c.followUp);
  return html`<article class="bi-focus">
    <div class="bi-line"><span>${kindLabel(page.kind)}</span>${page.historical && html`<span>${t("brain.review.historical")}</span>`}</div>
    <div class="bi-tools">
      <h2>${current ? page.title : t("brain.questions.stale")}</h2>
      <span>${t("brain.questions.status",{number:formatNumber(page.revision)})}</span>
    </div>
    <div class="bi-links">
      <a href=${library(page.id)}>${page.kind === "wiki" ? t("brain.questions.openPage") : t("brain.questions.openEntry")}</a>
      ${current && page.kind === "wiki" && html`<a href=${library(page.id)+"?tab=checks"}>${t("brain.inspect.tab")}</a>`}
      <a href=${knowledgeHistoryPath(page.id)}>${t("brain.questions.history")}</a>
    </div>
    ${!current ? html`<p class="bi-caution">${t("brain.questions.noDetail")}</p>` : html`
      <div class="bi-focus-cols">
        <div>
          <section><h3>${t("brain.questions.open")}</h3>
            ${page.questions.length ? html`<p class="bi-caption">${t("brain.questions.notice")}</p>
              <${Claims} page=${page} claims=${page.questions} onWord=${onWord} />`
              : html`<p class="bi-caption">${t("brain.questions.noQuestions")}</p>`}
          </section>
          ${!!pending.length && html`<section><h3>${t("brain.questions.followUp")}</h3>
            <p class="bi-caption">${t("brain.questions.followUpHelp")}</p>
            <${Claims} page=${page} claims=${pending} onWord=${onWord} />
          </section>`}
          <section><h3>${t("brain.questions.leads")}</h3>
            ${page.leads.length ? html`<p class="bi-caption">${t("brain.questions.matchInfo")}</p>
              <ul class="bi-rows">${page.leads.map((lead,i)=>html`<${Lead} key=${i} lead=${lead} page=${page} sources=${sources} />`)}</ul>`
              : html`<p class="bi-caption">${page.leadsTruncated ? t("brain.questions.moreDetail") : t("brain.questions.noLeads")}</p>`}
            ${pager}
          </section>
        </div>
        <div>
          <section><h3>${t("brain.questions.words")}</h3>
            <div class="bi-caption"><${IndexStatus} state=${page.state} count=${page.cueCount} /></div>
            ${!!page.cues.length && html`<p class="bi-caption">${t("brain.questions.wordsHelp")}</p>
              <${Words} words=${page.cues} onWord=${onWord} />`}
          </section>
          ${!!other.length && html`<section><h3>${t("brain.questions.other")}</h3>
            <${Claims} page=${page} claims=${other} onWord=${onWord} />
          </section>`}
        </div>
      </div>
      ${(page.claimsTruncated) && html`<p class="bi-caption">${t("brain.questions.sampling")}</p>`}
    `}
  </article>`;
}

function IndexRow({ page, view, onWord }) {
  const current = page.validity === "current";
  const latest = page.leads[0];
  const all = [...page.questions,...page.assertions];
  const preview = (view === "leads" && all.find(c => c.claimId === latest?.claimId))
    || all.find(c => c.cues.some(word => page.matched.includes(word)))
    || page.questions[0] || page.assertions.find(c=>c.followUp) || page.assertions[0];
  const label = page.questions.includes(preview) ? t("brain.inspect.question")
    : preview?.followUp ? t("brain.questions.followUp") : null;
  const words = [...new Set([...page.matched,...page.cues])].slice(0,8);
  return html`<li class="bi-result">
    <div class="bi-tools">
      <h3><a href=${entry(page.id)}>${current ? page.title : t("brain.questions.stale")}</a></h3>
      <span class="bi-line"><span>${kindLabel(page.kind)}</span>${page.historical && html`<span>${t("brain.review.historical")}</span>`}<span><${IndexStatus} state=${page.state} count=${page.cueCount} /></span></span>
    </div>
    ${current ? html`
      ${preview && label && html`<span class="bi-question">${label}</span>`}
      ${preview && html`<${BrainExcerpt} text=${preview.text + (preview.truncated ? "…" : "")} />`}
      <${Words} words=${words} matched=${page.matched} onWord=${onWord} />
      <div class="bi-links">
        <a href=${entry(page.id)}>${t("brain.questions.read")}</a>
        ${!latest && page.leadsTruncated && html`<span>${t("brain.questions.moreRecords")}</span>`}
        ${latest && html`<span class="bi-line"><span>${matchLabel(latest.reason)}</span><span>${decisionLabel(latest.disposition)}</span></span>`}
      </div>
    ` : html`<p class="bi-caption">${t("brain.questions.noDetail")}</p>`}
  </li>`;
}

export function QuestionIndex({ selectedId }) {
  const [view,setView] = useState("all");
  const [kind,setKind] = useState("");
  const [text,setText] = useState("");
  const [q,setQuery] = useState("");
  const [pages,setPages] = useState([]);
  const [matches,setMatches] = useState(null);
  const visited = matches && matches.id === selectedId ? matches.pages : [];
  const record = selectedId?.startsWith("source:");
  const request = selectedId ? { id:selectedId, cursor:visited.at(-1) } : { view, q, kind:kind || undefined, cursor:pages.at(-1) };
  const state = useInspection(record ? null : JSON.stringify(request), signal => inspectQuestionIndex(request,signal), Boolean(selectedId));
  // A search can come straight from a private claim. Drop the local copy
  // along with the response on tab hide, including a page cached by Back.
  useEffect(() => {
    function clear() {
      setText("");
      setQuery("");
      setPages([]);
      setMatches(null);
    }
    function visibility() {
      if (document.hidden) clear();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
    };
  }, []);
  if (record) return html`<${RecordInspection} key=${selectedId} id=${selectedId.slice(7)} />`;
  const data = state.data;
  const change = (key,word) => {
    setPages([]);
    setView(key);
    setText(word);
    setQuery(word.trim());
    if (selectedId) navigate(base);
  };
  const find = word => { setKind(""); change("all",word); };
  const refresh = () => { setPages([]); setMatches(null); state.refresh(); };
  const pager = html`<${InspectionPager} pages=${visited} next=${data?.items[0]?.nextLeadCursor}
    move=${list => setMatches({id:selectedId,pages:list})} />`;
  return html`<div class="bi-content bi-questions">
    <div class="bi-tools">
      ${selectedId ? html`<a href=${base}>${t("brain.questions.return")}</a>`
        : html`<${InspectorSections} options=${[
          { value: "all", label: t("brain.questions.all") },
          { value: "questions", label: t("brain.questions.unsettled") },
          { value: "leads", label: t("brain.questions.leads") },
          { value: "pending", label: t("brain.questions.pending") },
        ]} value=${view} onChange=${key => change(key,key === "pending" ? "" : q)} />`}
      <div class="bi-links">${!selectedId && html`<a href=${brainRecordPath()}>${t("brain.record.trace")}</a>`}<${Refresh} onClick=${refresh} /></div>
    </div>

    ${!selectedId && !state.forbidden && html`<div class="bi-controls">
      <select aria-label=${t("brain.library.knowledgeType")} value=${kind} onChange=${event => {setKind(event.target.value); setPages([]);}}>
        ${knowledgeKinds.filter(([value])=>value!=="root" && value!=="observation").map(([value,key])=> html`<option key=${value} value=${value}>${t(key)}</option>`)}
      </select>
      ${view !== "pending" && html`<form class="bi-search" role="search" onSubmit=${event => {
      event.preventDefault();
      change(view,text);
      if (text.trim() === q && pages.length === 0) state.refresh();
    }}>
      <input type="search" value=${text} maxLength="240" autocomplete="off" spellcheck="false"
        aria-label=${t("brain.questions.search")} placeholder=${t("brain.questions.hint")}
        onInput=${event => setText(event.target.value)} />
      <button type="submit" class="kn-button">${t("brain.questions.run")}</button>
      ${!!(text || q) && html`<button class="bi-link" type="button" onClick=${()=>change(view,"")}>${t("brain.questions.clear")}</button>`}
    </form>`}
    </div>`}
    <${InspectionState} state=${state} restart=${refresh} />
    ${data && (selectedId ? html`<${IndexDetail} page=${data.items[0]} onWord=${find} pager=${pager} />` : html`
      ${q && html`<div class="bi-matched">
        <${Words} label=${t("brain.questions.found")} words=${data.terms} />
        <${Words} label=${t("brain.questions.common")} words=${data.commonTerms} />
        <p class="bi-caption">${data.terms.length ? t("brain.questions.instructions") : t("brain.questions.noTerms")}</p>
      </div>`}
      ${data.items.length ? html`<ul class="bi-rows">${data.items.map(page => html`<${IndexRow} key=${page.id} page=${page} view=${view} onWord=${find} />`)}</ul>`
        : html`<p class="brain-empty" role="status">${data.nextCursor ? t("brain.questions.emptyWindow") : t("brain.questions.empty")}</p>`}
      ${(data.truncated || data.items.some(p => p.claimsTruncated || p.leadsTruncated)) && html`<p class="bi-caption">${t("brain.questions.sampling")}</p>`}
      <${InspectionPager} pages=${pages} move=${setPages} next=${data.nextCursor} />
    `)}
  </div>`;
}
