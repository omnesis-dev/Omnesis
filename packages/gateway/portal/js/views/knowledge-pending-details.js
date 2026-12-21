// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime } from "../lib/locale-format.js";
import { useState } from "preact/hooks";
import { LoadMore } from "../components/load-more.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { getKnowledgePendingWork } from "../api.js";
import { DecisionSubject } from "./knowledge-decision-subject.js";
import { DecisionCard } from "../components/decision-card.js";

export function pendingWorkQuery(group, paging) {
  return { reason: group.reason, tier: group.tier, ...(group.readiness ? { readiness: group.readiness } : {}), ...paging };
}
function PendingGroupContents({ group, flat = false }) {
  const page = useCursorPage({ resetKey: JSON.stringify([group.reason, group.tier, group.readiness]), pageSize: 20,
    loadPage: (paging) => getKnowledgePendingWork(pendingWorkQuery(group, paging)) });
  const Container = flat ? "section" : "details";
  const Heading = flat ? "h4" : "summary";
  return html`${page.loading && html`<${Loading} variant="compact" label=${t("brain.activity.maintenance.loadingPending")} />`}
    ${page.error && html`<p role="alert">${t("brain.activity.pending.error")}</p><button class="kn-button" onClick=${page.reload}>${t("brain.activity.retry")}</button>`}
    ${!page.loading && !page.error && !page.items.length && html`<p class="cognition-dim">${t("brain.activity.pending.empty")}</p>`}
    ${page.items.map((work) => html`<${Container} class=${flat ? "km-flat-work-item" : "cognition-decision-details"} key=${work.id}>
      <${Heading}><${DecisionSubject} subject=${work.subjectRef} /> · ${t("brain.activity.maintenance.eligible", {date:t("brain.activity.time.dateTime", {date:formatDate(work.dueAt, { dateStyle: "medium" }),time:formatTime(work.dueAt)})})}</${Heading}>
      ${work.decisions.items.length ? work.decisions.items.map((item) => html`<${DecisionCard} key=${item.id} decision=${item} layout=${flat ? undefined : "compact"} showSubject=${false} />`)
        : html`<p class="cognition-dim">${t("brain.activity.pending.noJudgement")}</p>`}
      ${work.decisions.truncated && html`<p class="cognition-dim">${t("brain.activity.checks.truncated")}</p>`}
    </${Container}>`)}
    <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label=${t("brain.activity.pending.loadMore")} />`;
}
export function PendingWorkDetails({ group, flat = false }) {
  const [open, setOpen] = useState(false);
  const key = JSON.stringify([group.reason, group.tier, group.readiness]);
  if (flat) return html`<section class="km-flat-work-group"><${PendingGroupContents} key=${key} group=${group} flat /></section>`;
  return html`<details class="cognition-decision-details" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary>${t("brain.activity.checks.details")}</summary>
    ${open && html`<${PendingGroupContents} key=${key} group=${group} />`}
  </details>`;
}
