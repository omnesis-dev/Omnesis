// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { LoadMore } from "../components/load-more.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { getKnowledgePendingWork } from "../api.js";
import { DecisionSubject } from "./knowledge-decision-subject.js";
import { DecisionCard } from "../components/decision-card.js";
import { t } from "../lib/i18n.js";

export function pendingWorkQuery(group, paging) {
  return { reason: group.reason, tier: group.tier, ...(group.readiness ? { readiness: group.readiness } : {}), ...paging };
}
function PendingGroupContents({ group }) {
  const page = useCursorPage({ resetKey: JSON.stringify([group.reason, group.tier, group.readiness]), pageSize: 20,
    loadPage: (paging) => getKnowledgePendingWork(pendingWorkQuery(group, paging)) });
  return html`${page.loading && html`<p role="status">${t("content.knowledge.loadingPending")}</p>`}
    ${page.error && html`<p role="alert">${t("content.knowledge.pendingLoadError")}</p><button class="kn-button" onClick=${page.reload}>${t("content.knowledge.retry")}</button>`}
    ${!page.loading && !page.error && !page.items.length && html`<p class="cognition-dim">${t("content.knowledge.noPendingInputs")}</p>`}
    ${page.items.map((work) => html`<details class="cognition-decision-details" key=${work.id}>
      <summary><${DecisionSubject} subject=${work.subjectRef} /> · ${t("content.knowledge.eligibleAt", { date: new Date(work.dueAt).toLocaleString() })}</summary>
      ${work.decisions.items.length ? work.decisions.items.map((item) => html`<${DecisionCard} key=${item.id} decision=${item} layout="compact" showSubject=${false} />`)
        : html`<p class="cognition-dim">${t("content.knowledge.noRecordedJudgement")}</p>`}
      ${work.decisions.truncated && html`<p class="cognition-dim">${t("content.knowledge.additionalChecksHidden")}</p>`}
    </details>`)}
    <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label=${t("content.knowledge.loadMorePending")} />`;
}
export function PendingWorkDetails({ group }) {
  const [open, setOpen] = useState(false);
  const key = JSON.stringify([group.reason, group.tier, group.readiness]);
  return html`<details class="cognition-decision-details" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary>${t("content.knowledge.decisionDetails")}</summary>
    ${open && html`<${PendingGroupContents} key=${key} group=${group} />`}
  </details>`;
}
