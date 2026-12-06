// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { PendingWorkDetails } from "./knowledge-pending-details.js";
import { html } from "htm/preact";
import { KnowledgeDecisionAudit } from "./knowledge-decision-audit.js";
import { DecisionContextDetails } from "./knowledge-decision-context.js";
import { DecisionList } from "../components/decision-card.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { navigate } from "../lib/router.js";
import { LoadMore } from "../components/load-more.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { Segmented } from "../components/segmented.js";
import { BrainSplitView, InspectorClose, InspectorSections } from "./cognition-layout.js";
import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { getKnowledgeStatus, getKnowledgeBatches, getKnowledgeBatch, getKnowledgeNode, getDocumentSummariesBulk } from "../api.js";
import { knowledgeReferenceHref, knowledgePath, readable } from "./knowledge-reader.js";
import { summarizeMaintenance, batchStatusLabel, maintenanceTierLabel, maintenanceReasonLabel } from "./knowledge-maintenance-model.js";

const maintenancePath = (id) => `/portal/debug/brain/maintenance${id ? `/${encodeURIComponent(id)}` : ""}`;
const timestamp = (value) => value == null ? "Not scheduled" : new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", year: "numeric" });
function follow(event) {
  if (event.defaultPrevented || (event.button != null && event.button !== 0) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href"));
}
export function decisionsForFrontierItem(decisions, frontier, item) {
  const repeated = frontier.filter((entry) => entry.nodeId === item.nodeId).length > 1;
  return decisions.filter((decision) => decision.nodeId === item.nodeId && (!repeated || decision.inputFingerprint === item.inputFingerprint));
}
const resultLabel = (value) => ({ changed: "Updated", unchanged: "Unchanged", skipped: "Skipped", pending: "Waiting", offered: "Offered to agent", deferred: "Deferred" })[value] ?? readable(value);
function BatchBadge({ status }) {
  return html`<span class=${`km-badge km-badge--${["completed", "abandoned", "running"].includes(status) ? status : "pending"}`}>${batchStatusLabel(status)}</span>`;
}
export function MaintenancePills({ tier, reasons = [] }) {
  return html`<span class="km-pills"><span class="km-badge">${maintenanceTierLabel(tier)}</span>${[...new Set(reasons)].map((reason) => html`<span class="km-badge">${maintenanceReasonLabel(reason)}</span>`)}</span>`;
}
export function WaitingWork({ status, reason, tier }) {
  const summary = summarizeMaintenance(status, { reason, tier });
  return html`<section class="km-queue" aria-label="Pending work">
    <div class="km-section-heading"><div><h2>Pending work <span class="km-count">${summary.waiting}</span></h2>
      <p>Inputs waiting to be grouped into a maintenance batch.</p></div></div>
    ${summary.waitingGroups.length ? html`<table class="km-work-table">
      <thead><tr><th scope="col">Work</th><th scope="col" class="km-input-count">Inputs</th><th scope="col">Readiness</th></tr></thead>
      <tbody>${summary.waitingGroups.map((row) => html`<tr key=${JSON.stringify([row.reason, row.tier, row.readiness])}>
        <td><${MaintenancePills} tier=${row.tier} reasons=${[row.reason]} /></td>
        <td class="km-input-count">${row.count}</td>
        <td class="km-readiness">${row.readiness === "pending_content" ? "Awaiting content" : row.readiness === "derivation" ? "Processing document" : row.readiness === "awaiting_urgency" ? "Awaiting urgency verdict" : row.readiness ? "Awaiting retry" : "Scheduled"}
          ${row.nextDueAt != null && html`<time datetime=${new Date(row.nextDueAt).toISOString()}>Eligible ${timestamp(row.nextDueAt)}</time>`}
        </td>
      </tr><tr class="km-work-explanation"><td colspan="3"><${PendingWorkDetails} flat key=${JSON.stringify([row.reason, row.tier, row.readiness])} group=${row} /></td></tr>`)}</tbody>
    </table>` : html`<p class="km-clear">No inputs waiting.</p>`}
    ${(summary.assigned > 0 || summary.cascades > 0) && html`<div class="km-queue-followup">
      ${summary.assigned > 0 && html`<span>${summary.assigned} ${summary.assigned === 1 ? "input assigned" : "inputs assigned"} to batches</span>`}
      ${summary.cascades > 0 && html`<span>${summary.cascades} dependency ${summary.cascades === 1 ? "update" : "updates"} awaiting propagation</span>`}
    </div>`}
  </section>`;
}
/** One maintenance batch: its inputs, their outcomes and the checks behind them. Exported for tests. */
export function BatchDetail({ id, summary, closeHref }) {
  const [names, setNames] = useState({});
  const [references, setReferences] = useState({});
  const [state, setState] = useState({ loading: true });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    setNames({});
    setReferences({});
    getKnowledgeBatch(id).then(async (data) => {
      if (!alive) return;
      setState({ data });
      const ids = [...new Set((data.frontier ?? []).map((item) => item.nodeId))].slice(0, 50);
      const sourceIds = ids.filter((item) => item.startsWith("source:")).map((item) => item.slice(7));
      const [sources, nodes] = await Promise.all([
        getDocumentSummariesBulk(sourceIds).catch(() => ({ docs: {} })),
        Promise.allSettled(ids.filter((item) => !item.startsWith("source:")).map((item) => getKnowledgeNode(item))),
      ]);
      if (!alive) return;
      const next = {}, metadata = {};
      for (const [sourceId, doc] of Object.entries(sources.docs ?? {})) {
        next[`source:${sourceId}`] = doc.title;
        metadata[`source:${sourceId}`] = { kind: "source", sourceId: doc.source_id };
      }
      for (const result of nodes) if (result.status === "fulfilled") {
        next[result.value.id] = result.value.title;
        metadata[result.value.id] = { kind: result.value.kind };
      }
      setNames(next);
      setReferences(metadata);
    }).catch((error) => { if (alive) setState({ error: error.message }); });
    return () => { alive = false; };
  }, [id, retry]);
  if (state.loading) return html`<div class="km-detail-state" role="status">${closeHref && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${closeHref} /></div>`}Loading batch…</div>`;
  if (state.error) return html`<div class="km-detail-state" role="alert">${closeHref && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${closeHref} /></div>`}<p>This batch could not be loaded. ${state.error}</p><button class="kn-button" onClick=${() => setRetry((value) => value + 1)}>Retry</button></div>`;
  const result = state.data;
  const frontier = result.frontier ?? [];
  const counts = frontier.reduce((all, item) => ({ ...all, [item.status]: (all[item.status] ?? 0) + 1 }), {});
  return html`<section class="kn-batch-detail km-detail" aria-label="Batch details">
    <header class="km-detail-header">
      <div class="cognition-detail-titlebar"><h2>Maintenance batch</h2>${closeHref && html`<${InspectorClose} href=${closeHref} />`}</div>
      <div class="km-detail-state-line"><${BatchBadge} status=${result.status} /><${MaintenancePills} tier=${result.tier} reasons=${result.reasons ?? []} /></div>
      ${summary && html`<p class="km-detail-date">Created ${timestamp(summary.createdAt)}${summary.finishedAt ? ` · Finished ${timestamp(summary.finishedAt)}` : ""}</p>`}
      ${result.runId ? html`<a class="km-transcript" href=${`/portal/debug/brain/runs/${encodeURIComponent(result.runId)}`}>View agent transcript ↗</a>` : html`<p class="kn-caption">No agent run assigned.</p>`}
    </header>
    <div class="km-detail-body">
      ${frontier.length > 0 && html`<div class="km-outcomes" aria-label="Check outcomes">${Object.entries(counts).map(([status, count]) => html`<span><strong>${count}</strong> ${resultLabel(status)}</span>`)}</div>`}
      ${result.decisions?.truncated && html`<p class="cognition-dim">Additional recorded decisions are not shown in this bounded batch view.</p>`}
      ${result.decisions?.legacyIncomplete && html`<p class="cognition-dim">Historical decision associations are incomplete.</p>`}
      <h3>Inputs and outcomes</h3>
      ${frontier.length > 0 ? html`<ul class="km-node-list">${frontier.map((item) => html`<li key=${`${item.nodeId}:${item.inputFingerprint}`}>
        <a href=${item.nodeId.startsWith("source:") ? knowledgeReferenceHref(item.nodeId) : knowledgePath(item.nodeId)}><${KnowledgeIcon} ...${references[item.nodeId] ?? {}} />${names[item.nodeId] ?? (item.nodeId.startsWith("source:") ? "Source document" : "Knowledge page")}</a>
        <${DecisionContextDetails} flat key=${item.inputFingerprint} contextKey=${item.nodeId} title=${names[item.nodeId] ?? "Input checks"} decisions=${decisionsForFrontierItem(result.decisions?.items ?? [], frontier, item)} />
        <span class=${`km-node-result ${item.status === "changed" ? "is-changed" : ""}`}>${resultLabel(item.status)}</span>
      </li>`)}</ul>` : html`<p class="kn-caption">No checks recorded for this batch.</p>`}
      ${(result.decisions?.items ?? []).some((decision) => !frontier.some((item) => decisionsForFrontierItem([decision], frontier, item).length)) && html`<${DecisionList} title="Other batch checks" decisions=${result.decisions.items.filter((decision) => !frontier.some((item) => decisionsForFrontierItem([decision], frontier, item).length))} audit=${result.decisions} />`}
    </div>
  </section>`;
}
export function MaintenanceBatchRow({ item, selectedId }) {
  return html`<a class=${`km-batch-row ${selectedId === item.id ? "is-selected" : ""}`} key=${item.id}
    href=${maintenancePath(item.id)} onClick=${follow} aria-current=${selectedId === item.id ? "page" : undefined}>
    <strong class="km-batch-name" title=${item.id}>Batch ${item.id.slice(-8)}</strong>
    <span class="km-batch-state"><${BatchBadge} status=${item.status} /></span>
    <span class="km-batch-reasons"><${MaintenancePills} tier=${item.tier} reasons=${item.reasons ?? []} /></span>
    <time>${timestamp(item.createdAt)}</time>
  </a>`;
}
export function KnowledgeMaintenanceTab({ selectedId } = {}) {
  const pageRef = useRef(null);
  const listRef = useRef(null);
  const inspectorRef = useRef(null);
  const [refresh, setRefresh] = useState(0);
  const [view, setView] = useState("batches");
  const [filter, setFilter] = useState("all");
  const [reason, setReason] = useState("");
  const [tier, setTier] = useState("");
  const page = useCursorPage({
    resetKey: JSON.stringify([filter, reason, tier, refresh]),
    pageSize: 30,
    loadPage: ({ limit, cursor }) => getKnowledgeBatches({ status: filter, reason: reason || undefined, tier: tier || undefined, limit, cursor }),
  });
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    getKnowledgeStatus().then((value) => {
      if (alive) setState({ status: { status: "fulfilled", value }, loading: false });
    }, () => { if (alive) setState({ status: { status: "rejected" }, loading: false }); });
    return () => { alive = false; };
  }, [refresh]);
  useEffect(() => {
    if (!state.loading && pageRef.current?.getBoundingClientRect().width <= 760)
      (selectedId ? inspectorRef : listRef).current?.focus();
  }, [selectedId, state.loading]);
  const batches = page.items;
  const changeFilter = (setter, value) => { setter(value); if (selectedId) navigate(maintenancePath()); };
  const activeView = selectedId ? "batches" : view;
  const summary = state.status?.status === "fulfilled" ? summarizeMaintenance(state.status.value) : null;
  const selectView = (next) => { setView(next); if (selectedId && next !== "batches") navigate(maintenancePath()); };
  return html`<div class="knowledge-library km-page" ref=${pageRef}>
    <header class="kn-header"><div><h1>Maintenance</h1><p>Follow pending evidence into batches, outcomes, and the checks behind each change.</p></div>
      <button class="kn-button" disabled=${state.loading || page.loading} onClick=${() => setRefresh((value) => value + 1)}>Refresh</button>
    </header>
    <div class="km-live-summary" aria-label="Maintenance queue summary across all work">
      <span><strong>${summary ? summary.waiting : "—"}</strong> inputs waiting</span>
      <span><strong>${summary ? summary.assigned : "—"}</strong> assigned to batches</span>
      <span><strong>${summary ? summary.cascades : "—"}</strong> dependency updates</span>
      <button class="kn-button" onClick=${() => selectView("pending")}>Inspect pending inputs</button>
    </div>
    ${state.status?.status === "rejected" && html`<div class="km-queue-error" role="alert"><span>Live queue status is unavailable. Batch history remains readable.</span><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>Retry queue status</button></div>`}
    <div class="km-work-area-tabs">
      <${InspectorSections} options=${[{value:"batches",label:"Batches"},{value:"pending",label:"Pending inputs",count:summary?.waiting},{value:"audit",label:"Decision audit"}]} value=${activeView} onChange=${selectView} />
    </div>
    ${activeView !== "audit" && html`<div class="km-filter" aria-label="Maintenance filters">
      ${activeView === "batches" && html`<${Segmented} options=${[{value:"all",label:"All"},{value:"active",label:"Active"},{value:"history",label:"History"}]} value=${filter} onChange=${(value) => changeFilter(setFilter, value)} />`}
      <label class="debug-operations-kind">Reason <select aria-label="Maintenance reason" value=${reason} onChange=${(event) => changeFilter(setReason, event.target.value)}><option value="">All reasons</option>${["change", "discovery", "review", "root", "upgrade"].map((value) => html`<option value=${value}>${maintenanceReasonLabel(value)}</option>`)}</select></label>
      <label class="debug-operations-kind">Tier <select aria-label="Maintenance tier" value=${tier} onChange=${(event) => changeFilter(setTier, event.target.value)}><option value="">All tiers</option>${["immediate", "soon", "routine"].map((value) => html`<option value=${value}>${maintenanceTierLabel(value)}</option>`)}</select></label>
    </div>`}
    ${activeView === "pending" && (state.loading ? html`<p role="status">Loading pending inputs…</p>` : state.status.status === "fulfilled"
      ? html`<${WaitingWork} status=${state.status.value} reason=${reason} tier=${tier} />`
      : html`<div role="alert"><p>Pending work could not be loaded.</p><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>Retry</button></div>`)}
    ${activeView === "batches" && html`<section class="km-batches" aria-label="Maintenance batches">
      <p class="km-results-caption">${batches.length} batches${page.isPartial ? " · More available" : ""}. Open a batch to trace its inputs and outcomes.</p>
      <${BrainSplitView} selected=${Boolean(selectedId)} className="km-workspace">
        <nav class="km-batch-list" aria-label="Maintenance batch list" ref=${listRef} tabindex="-1">
          <div class="km-batch-columns" aria-hidden="true"><span>Batch</span><span>State</span><span>Priority and reasons</span><span>Created</span></div>
          ${page.error && html`<div class="km-list-empty" role="alert"><p>Batches could not be loaded.</p><button class="kn-button" onClick=${page.reload}>Retry</button></div>`}
          ${page.loading && html`<p class="km-list-empty" role="status">Loading batches…</p>`}
          ${batches.map((item) => html`<${MaintenanceBatchRow} key=${item.id} item=${item} selectedId=${selectedId} />`)}
          ${!batches.length && !page.loading && !page.error && html`<div class="km-list-empty"><p>No batches match these filters.</p>${(filter !== "all" || reason || tier) && html`<button class="kn-button" onClick=${() => { setFilter("all"); setReason(""); setTier(""); if (selectedId) navigate(maintenancePath()); }}>Reset filters</button>`}</div>`}
          <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label="Load more batches" />
        </nav>
        ${selectedId && html`<div class="km-inspector" ref=${inspectorRef} tabindex="-1" aria-label="Selected batch">
          <${BatchDetail} closeHref=${maintenancePath()} key=${`${selectedId}:${refresh}`} id=${selectedId} summary=${batches.find((item) => item.id === selectedId)} />
        </div>`}
      </${BrainSplitView}>
    </section>`}
    ${activeView === "audit" && html`<section aria-label="Maintenance decision audit"><${KnowledgeDecisionAudit} flat /></section>`}
  </div>`;
}
