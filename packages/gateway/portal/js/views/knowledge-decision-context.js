// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getKnowledgeNodeDecisions } from "../api.js";
import { DecisionCard } from "../components/decision-card.js";
import { t } from "../lib/i18n.js";


/** Metadata is loaded only while this native contextual disclosure is open. */
export function DecisionContextDetails({ contextKey, decisions = [], audit, load, note }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({});
  useEffect(() => {
    if (!open || !load) return undefined;
    let alive = true;
    setState({ loading: true });
    load().then((data) => { if (alive) setState({ data }); }, () => { if (alive) setState({ error: true }); });
    return () => { alive = false; };
  }, [open, contextKey]);
  const data = load ? state.data : { items: decisions, ...audit };
  return html`<details class="cognition-decision-details km-input-decisions" onToggle=${(event) => setOpen(event.currentTarget.open)}>
    <summary>${t("agent.decisionContext.summary")}</summary>
    ${open && (load && state.loading ? html`<p role="status">${t("agent.decisionContext.loading")}</p>`
      : load && state.error ? html`<p role="alert">${t("agent.decisionContext.error")}</p>`
        : html`${note && html`<p class="cognition-dim">${note}</p>`}${!(data?.items?.length) && html`<p class="cognition-dim">${t("agent.decisionContext.empty")}</p>`}${(data?.items ?? []).map((decision) => html`<${DecisionCard} key=${decision.id} decision=${decision} layout="compact" showSubject=${false} />`)}${data?.truncated && html`<p class="cognition-dim">${t("agent.decisionContext.truncated")}</p>`}`)}
  </details>`;
}
export function NodeReviewDetails({ node }) {
  return html`<${DecisionContextDetails} key=${`${node.id}:${node.revision}:${node.metadata?.nextReviewAt}`} contextKey=${`${node.id}:${node.revision}:${node.metadata?.nextReviewAt}`} note=${t("agent.decisionContext.nodeReviewNote")} load=${() => getKnowledgeNodeDecisions(node.id)} />`;
}
