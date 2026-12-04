// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { LoadMore } from "../components/load-more.js";
import { DecisionCard, DECISION_PURPOSES } from "../components/decision-card.js";
import { getKnowledgeDecisionAudit } from "../api.js";
import { t } from "../lib/i18n.js";

export const decisionAuditPurposes = [["", "All judgements"], ...DECISION_PURPOSES];
function decisionAuditPurposesTranslated() { return [["", t("agent.decisionAudit.allJudgements")], ...DECISION_PURPOSES]; }
export function decisionAuditQuery(purpose, { limit, cursor }) {
  return { ...(purpose ? { purpose } : {}), limit, ...(cursor ? { cursor } : {}) };
}
function DecisionAuditContents() {
  const [purpose, setPurpose] = useState("");
  const page = useCursorPage({
    resetKey: purpose, pageSize: 20, itemKey: (item) => `${item.kind}:${item.id}`,
    loadPage: (paging) => getKnowledgeDecisionAudit(decisionAuditQuery(purpose, paging)),
  });
  return html`<label class="debug-operations-kind">${t("agent.decisionAudit.judgementType")}
    <select aria-label=${t("agent.decisionAudit.judgementType")} value=${purpose} onChange=${(event) => setPurpose(event.target.value)}>
      ${decisionAuditPurposesTranslated().map(([value, label]) => html`<option value=${value}>${label}</option>`)}
    </select></label>
    ${page.loading && html`<p role="status">${t("agent.decisionAudit.loading")}</p>`}
    ${page.error && html`<p role="alert">${t("agent.decisionAudit.error")}</p><button class="kn-button" onClick=${page.reload}>${t("agent.decisionAudit.retry")}</button>`}
    ${!page.loading && !page.error && !page.items.length && html`<p class="cognition-dim">${t("agent.decisionAudit.empty")}</p>`}
    <div class="km-audit-rows">${page.items.map((decision) => html`<${DecisionCard} key=${`${decision.kind}:${decision.id}`} decision=${decision} layout="compact" />`)}</div>
    <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label=${t("agent.decisionAudit.loadMore")} />`;
}
/** Keeping the contents unmounted avoids fetching an audit the operator has not requested. */
export function KnowledgeDecisionAudit() {
  const [open, setOpen] = useState(false);
  return html`<details class="km-decision-audit" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary>${t("agent.decisionAudit.summary")}</summary>
    ${open && html`<${DecisionAuditContents} />`}
  </details>`;
}
