// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getChatContext } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { BrainExcerpt } from "./brain-excerpt.js";
import { RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";
import { InspectorSections } from "./cognition-layout.js";
import { InspectTurn } from "./cognition-turn.js";
import { InspectionState, Refresh, SnapshotTime, useInspection, ValidityDates } from "./brain-inspection.js";

function Highlights({ title, rows, names, sources }) {
  return html`<section class="bi-highlights">
    <h2>${title}</h2>
    ${rows.length ? html`<ul>${rows.map((item, i) => {
      let original = 0;
      return html`<li key=${i}>
        <div class="bi-line"><span>${item.when}</span><span>${item.status}</span></div>
        <p>${item.text}</p>
        <div class="bi-links">${item.refs.map((target) => {
          const label = target.startsWith("source:")
            ? t("brain.context.source", {number: formatNumber(++original)})
            : target.startsWith("loop:") ? t("brain.library.loop") : (names.get(target) ?? t("brain.library.wikiPage"));
          return html`<${RefLink} key=${target} target=${target} sources=${sources}>${label}<//>`;
        })}</div>
      </li>`;
    })}</ul>` : html`<p class="brain-empty">${t("brain.context.none")}</p>`}
  </section>`;
}

function Pages({ pages }) {
  return html`<div class="bi-links">${pages.map(page => html`<${RefLink} key=${page.ref} target=${page.ref}>${page.title}<//>`)}</div>`;
}

function LifeOverview({ overview }) {
  const pages = overview?.relatedPages ?? [];
  return html`<section class="bi-overview">
    <div class="bi-tools">
      <h2>${t("brain.context.overview")}</h2>
      ${overview?.ref && html`<${RefLink} target=${overview.ref}>${t("brain.context.current")}<//>`}
    </div>
    ${!overview ? html`<p class="brain-empty">${t("brain.context.noOverview")}</p>` : html`
      ${overview.unchecked && html`<p class="bi-caution">${t("brain.context.unchecked")}</p>`}
      ${overview.partial && html`<p class="bi-caption">${t("brain.context.partial")}</p>`}
      ${overview.topic && html`<strong>${overview.topic}</strong>`}
      ${overview.text && html`<${BrainExcerpt} text=${overview.text} />`}
      ${!overview.text && !overview.observations?.length && html`<p class="bi-caption">${t("brain.context.pointer")}</p>`}
      ${overview.observations?.map((row,i) => html`<div class="bi-observation" key=${i}>
        <div class="bi-line"><span>${row.topic || t("brain.context.numbered",{number: formatNumber(i+1)})}</span>
          ${row.attribution && html`<span>${row.attribution}</span>`}</div>
        <${ValidityDates} claim=${row} />
        <${BrainExcerpt} text=${row.text} />
        <${Pages} pages=${pages.filter(page=>page.observationNumbers?.includes(i+1))} />
      </div>`)}
      ${pages.some(p => !p.observationNumbers?.length) && html`<div class="bi-related">
        <h3>${t("brain.context.related")}</h3>
        <${Pages} pages=${pages.filter(p => !p.observationNumbers?.length)} />
      </div>`}
    `}
  </section>`;
}

export function ContextSnapshot({ data, refresh }) {
  const sources = useOriginalSources(data.status === "ready" ? data : null,
    snapshot => [...snapshot.today, ...snapshot.week].flatMap(row => row.refs));
  if (data.status !== "ready") return html`<div class="bi-issue" role="status">
    <p>${data.status === "empty" ? t("brain.context.noSnapshot") :
      data.status === "disabled" ? t("brain.context.off") : t("brain.context.pending")}</p>
    <${Refresh} onClick=${refresh} />
  </div>`;
  const names = new Map([...data.directory, ...(data.overview?.relatedPages ?? [])].map(p => [p.ref, p.title]));
  return html`<div class="bi-snapshot">
    <div class="bi-tools">
      <${SnapshotTime} at=${data.asOf} zone=${data.timeZone} />
      <${Refresh} onClick=${refresh} />
    </div>
    <div class="bi-horizons">
      <${Highlights} title=${t("brain.context.today")} rows=${data.today} names=${names} sources=${sources} />
      <${Highlights} title=${t("brain.context.week")} rows=${data.week} names=${names} sources=${sources} />
    </div>
    ${!!data.timing.length && html`<section class="bi-timing"><h3>${t("brain.context.timing")}</h3>
      ${data.timing.map(line=>html`<p>${line}</p>`)}</section>`}
    <p class="bi-caption">${t("brain.context.help")}</p>
    <${LifeOverview} overview=${data.overview} />
    ${!!data.directory.length && html`<section class="bi-directory">
      <h2>${t("brain.context.directory")}</h2>
      <p class="bi-caption">${t("brain.context.directoryHelp")}</p>
      <${Pages} pages=${data.directory} />
    </section>`}
  </div>`;
}

async function readSnapshot(signal, invalidate) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const data = await getChatContext(zone, signal);
  if (signal.aborted || data.status !== "unavailable") return data;
  invalidate();
  // One fresh read after a busy snapshot. A tab change cancels the wait
  // and each request must independently pass the gateway's live checks.
  await new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 350);
    signal.addEventListener("abort", finish, {once:true});
  });
  return signal.aborted ? data : getChatContext(zone, signal);
}

function NewChat() {
  const state = useInspection("context", readSnapshot, true);
  return state.data ? html`<${ContextSnapshot} data=${state.data} refresh=${state.refresh} />` : html`<${InspectionState} state=${state} />`;
}

export function ChatContext() {
  const [view,setView] = useState("new");
  return html`<div class="bi-content bi-context">
    <${InspectorSections} options=${[
      {value:"new", label:t("brain.context.new")},
      {value:"live", label:t("brain.context.live")},
    ]} value=${view} onChange=${setView} />
    ${view === "new" ? html`<${NewChat} />` : html`<${InspectTurn} />`}
  </div>`;
}
