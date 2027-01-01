// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { inspectBrainRecord } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { navigate } from "../lib/router.js";
import { brainRecordPath } from "../lib/brain-sections.js";
import { RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";
import { decisionLabel, InspectionState, inspectionTime, matchLabel, Refresh, SnapshotTime, useInspection } from "./brain-inspection.js";
import { knowledgeHistoryPath, knowledgePath, kindLabel } from "./knowledge-reader.js";

const index = "/portal/debug/brain/questions";
const identity = /^[a-zA-Z0-9_-]{1,128}$/;

export function originalId(input, origin) {
  const text = input.trim();
  if (identity.test(text)) return text;
  if (text.startsWith("source:")) {
    return /^source:([a-zA-Z0-9_-]{1,128})(?:#evidence:[a-zA-Z0-9_-]{1,128})?$/.exec(text)?.[1] ?? null;
  }
  // Never navigate to pasted input, including its query and fragment.
  try {
    const url = new URL(text, origin);
    if (url.origin !== origin || url.username || url.password) return null;
    return /^\/portal\/doc\/([a-zA-Z0-9_-]{1,128})\/?$/.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

function RecordLookup() {
  const [invalid, setInvalid] = useState(false);
  return html`<div class="bi-arm">
    <h2>${t("brain.record.trace")}</h2>
    <p>${t("brain.record.hint")}</p>
    <form class="bi-search" onSubmit=${event=>{
      event.preventDefault();
      const id = originalId(event.currentTarget.querySelector("input").value,window.location.origin);
      if (!id) setInvalid(true);
      else navigate(brainRecordPath(id));
    }}>
      <input type="search" aria-label=${t("brain.record.entry")} placeholder=${t("brain.record.entry")}
        autocomplete="off" spellcheck="false" maxLength="2048" onInput=${()=>setInvalid(false)} required />
      <button type="submit" class="kn-button">${t("brain.record.go")}</button>
    </form>
    ${invalid && html`<p class="bi-caution" role="alert">${t("brain.record.invalid")}</p>`}
  </div>`;
}

function statusLabel(value) {
  switch (value) {
    case "considered": return t("brain.diagnostics.discovery.considered");
    case "gated": return t("brain.diagnostics.discovery.gated");
    case "failed": return t("brain.diagnostics.discovery.failed");
    case "deferred": return t("brain.diagnostics.discovery.deferred");
    case "pending": return t("brain.activity.maintenance.outcome.pending");
    case "batched": return t("brain.record.assigned");
    case "completed": return t("brain.activity.maintenance.status.completed");
    default: return value;
  }
}

function reconsider(at, asOf) {
  if (at == null) return null;
  return html`<p class="bi-caption">${at <= asOf ? t("brain.record.due") : t("brain.record.reconsider", {date:inspectionTime(at)})}</p>`;
}

function Coverage({ rows, asOf }) {
  return html`<section>
    <h2>${t("brain.record.decisions")}</h2>
    <p class="bi-caption">${t("brain.record.explain")}</p>
    <ul class="bi-rows">${["interpretation","organization"].map(phase=>{
      const item = rows.find(row=>row.phase===phase);
      return html`<li key=${phase}>
        <div class="bi-tools"><h3>${phase==="interpretation" ? t("brain.coverage.interpretation") : t("brain.coverage.organization")}</h3>
          ${item && html`<span>${statusLabel(item.status)}</span>`}
        </div>
        ${item ? html`<div class="bi-line"><span>${inspectionTime(item.reviewedAt)}</span>
          ${item.retrieval && html`<span>${item.retrieval === "awaiting_publication" ? t("brain.coverage.awaiting") : t("brain.coverage.scheduled")}</span>`}
        </div>
        ${reconsider(item.reconsiderAt,asOf)}` : html`<p class="bi-caption">${t("brain.record.none")}</p>`}
      </li>`;
    })}</ul>
  </section>`;
}

function Attempts({ rows, asOf }) {
  return html`<section>
    <h2>${t("brain.record.schedule")}</h2>
    ${rows.length ? html`<ul class="bi-rows">${rows.map((item,i)=>html`<li key=${i}>
      <div class="bi-line">
        <strong>${item.parked ? t("brain.coverage.parked") : statusLabel(item.status)}</strong>
        ${["change","discovery","review","root","upgrade"].includes(item.reason) &&
          html`<span>${t(`brain.activity.maintenance.reason.${item.reason}`)}</span>`}
        <span>${inspectionTime(item.updatedAt)}</span>
      </div>
      ${!item.parked && reconsider(item.dueAt,asOf)}
      ${item.batchId && html`<a href=${"/portal/debug/brain/maintenance/"+encodeURIComponent(item.batchId)}>
        ${t("brain.activity.maintenance.batchId",{id:item.batchId.slice(-8)})}
      </a>`}
    </li>`)}</ul>` : html`<p class="bi-caption">${t("brain.record.noWork")}</p>`}
    <a href="/portal/debug/brain/maintenance">${t("brain.navigation.maintenance")}</a>
  </section>`;
}

function Targets({ rows }) {
  return html`<section>
    <h2>${t("brain.record.targets")}</h2>
    ${rows.length ? html`<ul class="bi-rows">${rows.map(item=>html`<li key=${item.id}>
      <div class="bi-tools">
        <h3><a href=${knowledgePath(item.id)}>${item.title}</a></h3>
        <span>${kindLabel(item.kind)}</span>
      </div>
      <p class="bi-caption">${t("brain.record.linked",{date:inspectionTime(item.createdAt)})}</p>
      ${item.routes.map(route=>html`<div class="bi-line" key=${route.claimId}>
        <strong>${matchLabel(route.reason)}</strong><span>${decisionLabel(route.disposition)}</span>
        <a href=${knowledgePath(item.id)+"?claim="+encodeURIComponent(route.claimId)}>${t("brain.record.route")}</a>
        ${route.resultRevision != null && html`<a href=${knowledgeHistoryPath(item.id,route.resultRevision)}>${t("brain.questions.result",{number:formatNumber(route.resultRevision)})}</a>`}
      </div>`)}
      <div class="bi-links">
        <a href=${index+"/"+encodeURIComponent(item.id)}>${t("brain.questions.read")}</a>
        ${item.kind==="wiki" && html`<a href=${knowledgePath(item.id)+"?tab=checks"}>${t("brain.inspect.tab")}</a>`}
      </div>
    </li>`)}</ul>` : html`<p class="bi-caption">${t("brain.record.noTargets")}</p>`}
  </section>`;
}

export function RecordSnapshot({ data }) {
  const sources = useOriginalSources(data, record => ["source:" + record.id]);
  return html`<article class="bi-focus bi-record">
    <div class="bi-tools"><h2>${data.title || t("brain.record.trace")}</h2>
      <${RefLink} target=${"source:"+data.id} sources=${sources}>${t("brain.record.read")}<//>
    </div>
    <${SnapshotTime} at=${data.asOf} />
    <p class="bi-caption">${t("brain.record.help")}</p>
    ${data.truncated && html`<p class="bi-caution">${t("brain.review.sample")}</p>`}
    <div class="bi-focus-cols">
      <div><${Coverage} rows=${data.coverage} asOf=${data.asOf} /><${Attempts} rows=${data.work} asOf=${data.asOf} /></div>
      <${Targets} rows=${data.targets} />
    </div>
  </article>`;
}

export function RecordInspection({ id }) {
  const valid = identity.test(id);
  const state = useInspection(valid ? id : null,signal=>inspectBrainRecord(id,signal), true);
  return html`<div class="bi-content bi-questions">
    <div class="bi-tools">
      <a href=${index}>${t("brain.questions.return")}</a>
      ${id && html`<div class="bi-links"><a href=${brainRecordPath()}>${t("brain.record.trace")}</a>
        ${valid && html`<${Refresh} onClick=${state.refresh} />`}</div>`}
    </div>
    ${!id ? html`<${RecordLookup} />` :
      !valid || state.unavailable ? html`<p class="bi-caption" role="status">${t("brain.record.unavailable")}</p>` :
      state.data ? html`<${RecordSnapshot} data=${state.data} />` : html`<${InspectionState} state=${state} />`}
  </div>`;
}
