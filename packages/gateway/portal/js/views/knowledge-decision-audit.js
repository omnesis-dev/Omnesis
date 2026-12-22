// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { useState } from "preact/hooks";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { LoadMore } from "../components/load-more.js";
import { DecisionCard, DECISION_PURPOSES } from "../components/decision-card.js";
import { getKnowledgeDecisionAudit } from "../api.js";

export const decisionAuditPurposes = [["", "brain.activity.audit.all"], ...DECISION_PURPOSES];
export function decisionAuditQuery(purpose, { limit, cursor }) {
  return { ...(purpose ? { purpose } : {}), limit, ...(cursor ? { cursor } : {}) };
}
function DecisionAuditContents({ flat = false } = {}) {
  const [purpose, setPurpose] = useState("");
  const page = useCursorPage({
    resetKey: purpose, pageSize: 20, itemKey: (item) => `${item.kind}:${item.id}`,
    loadPage: (paging) => getKnowledgeDecisionAudit(decisionAuditQuery(purpose, paging)),
  });
  return html`<label class="debug-operations-kind">${t("brain.activity.audit.type")}
    <select aria-label=${t("brain.activity.audit.type")} value=${purpose} onChange=${(event) => setPurpose(event.target.value)}>
      ${decisionAuditPurposes.map(([value, label]) => html`<option value=${value}>${value ? t(`brain.activity.audit.purpose.${value}`) : t(label)}</option>`)}
    </select></label>
    ${page.loading && html`<${Loading} label=${t("brain.activity.audit.loading")} />`}
    ${page.error && html`<p role="alert">${t("brain.activity.audit.error")}</p><button class="kn-button" onClick=${page.reload}>${t("brain.activity.audit.retry")}</button>`}
    ${!page.loading && !page.error && !page.items.length && html`<p class="cognition-dim">${t("brain.activity.audit.empty")}</p>`}
    <div class="km-audit-rows">${page.items.map((decision) => html`<${DecisionCard} key=${`${decision.kind}:${decision.id}`} decision=${decision} layout=${flat ? undefined : "compact"} />`)}</div>
    <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label=${t("brain.activity.audit.loadMore")} />`;
}
/** Keeping the contents unmounted avoids fetching an audit the operator has not requested. */
export function KnowledgeDecisionAudit({ flat = false } = {}) {
  const [open, setOpen] = useState(false);
  if (flat) return html`<section class="km-flat-audit"><h2>${t("brain.activity.audit.retained")}</h2><${DecisionAuditContents} flat /></section>`;
  return html`<details class="km-decision-audit" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary>${t("brain.activity.audit.retained")}</summary>
    ${open && html`<${DecisionAuditContents} />`}
  </details>`;
}
