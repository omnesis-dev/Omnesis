// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { DecisionCard } from "../components/decision-card.js";


/** Contextual checks load on demand; flat inspectors keep their checks visible. */
export function DecisionContextDetails({ contextKey, decisions = [], audit, load, note, flat = false }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({});
  const [retry, setRetry] = useState(0);
  const visible = flat || open;
  useEffect(() => {
    if (!visible || !load) return undefined;
    let alive = true;
    setState({ loading: true });
    load().then((data) => { if (alive) setState({ data }); }, () => { if (alive) setState({ error: true }); });
    return () => { alive = false; };
  }, [visible, contextKey, retry]);
  const data = load ? state.data : { items: decisions, ...audit };
  const Container = flat ? "section" : "details";
  return html`<${Container} class=${`km-input-decisions ${flat ? "km-flat-checks" : "cognition-decision-details"}`} onToggle=${(event) => setOpen(event.currentTarget.open)}>
    ${flat ? html`<h4>Decision checks</h4>` : html`<summary>Decision details</summary>`}
    ${visible && (load && state.loading ? html`<p role="status">Loading checks…</p>`
      : load && state.error ? html`<p role="alert">Checks could not be loaded.</p><button class="kn-button" onClick=${() => setRetry((value) => value + 1)}>Retry checks</button>`
        : html`${note && html`<p class="cognition-dim">${note}</p>`}${!(data?.items?.length) && html`<p class="cognition-dim">No recorded judgement for this context.</p>`}${(data?.items ?? []).map((decision) => html`<${DecisionCard} key=${decision.id} decision=${decision} layout=${flat ? undefined : "compact"} showSubject=${false} />`)}${data?.truncated && html`<p class="cognition-dim">Additional recorded checks are not shown.</p>`}`)}
  </${Container}>`;
}
