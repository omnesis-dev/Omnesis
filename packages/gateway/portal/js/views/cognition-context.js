// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getChatContext } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { RefLink, LinkedText } from "./brain-links.js";
import { InspectorSections } from "./cognition-layout.js";
import { InspectTurn } from "./cognition-turn.js";
import { InspectionState, Refresh, SnapshotTime, useInspection, ValidityDates } from "./brain-inspection.js";

function Highlights({ title, rows, names }) {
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
          return html`<${RefLink} key=${target} target=${target}>${label}<//>`;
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
      ${overview.text && html`<p><${LinkedText} text=${overview.text} /></p>`}
      ${!overview.text && !overview.observations?.length && html`<p class="bi-caption">${t("brain.context.pointer")}</p>`}
      ${overview.observations?.map((row,i) => html`<div class="bi-observation" key=${i}>
        <div class="bi-line"><span>${row.topic || t("brain.context.numbered",{number: formatNumber(i+1)})}</span>
          ${row.attribution && html`<span>${row.attribution}</span>`}</div>
        <${ValidityDates} claim=${row} />
        <p><${LinkedText} text=${row.text} /></p>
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
  if (data.status !== "ready") return html`<div class="bi-issue" role="status">
    <p>${data.status === "empty" ? t("brain.context.noSnapshot") :
      data.status === "disabled" ? t("brain.context.off") : t("brain.inspect.unavailable")}</p>
    <${Refresh} onClick=${refresh} />
  </div>`;
  const names = new Map([...data.directory, ...(data.overview?.relatedPages ?? [])].map(p => [p.ref, p.title]));
  return html`<div class="bi-snapshot">
    <div class="bi-tools">
      <${SnapshotTime} at=${data.asOf} zone=${data.timeZone} />
      <${Refresh} onClick=${refresh} />
    </div>
    <div class="bi-horizons">
      <${Highlights} title=${t("brain.context.today")} rows=${data.today} names=${names} />
      <${Highlights} title=${t("brain.context.week")} rows=${data.week} names=${names} />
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

function NewChat() {
  const state = useInspection("context", signal => getChatContext(Intl.DateTimeFormat().resolvedOptions().timeZone, signal), true);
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
