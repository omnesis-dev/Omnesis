// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { PendingWorkDetails } from "./knowledge-pending-details.js";
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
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
const runPath = (id) => `/portal/debug/brain/runs/${encodeURIComponent(id)}`;
const timestamp = (value) => value == null ? t("brain.activity.maintenance.notScheduled") : t("brain.activity.time.dateTime", {date:formatDate(value,{month:"short",day:"numeric",year:"numeric"}),time:formatTime(value)});
function follow(event) {
  if (event.defaultPrevented || (event.button != null && event.button !== 0) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href"));
}
export function decisionsForFrontierItem(decisions, frontier, item) {
  const repeated = frontier.filter((entry) => entry.nodeId === item.nodeId).length > 1;
  return decisions.filter((decision) => decision.nodeId === item.nodeId && (!repeated || decision.inputFingerprint === item.inputFingerprint));
}
const resultLabel = (value) => ["changed","unchanged","skipped","pending","offered","deferred"].includes(value) ? t(`brain.activity.maintenance.outcome.${value}`) : readable(value);
const tierLabel = (value) => ["immediate","soon","routine"].includes(value) ? t(`brain.activity.maintenance.tier.${value}`) : maintenanceTierLabel(value);
const reasonLabel = (value) => ["change","discovery","review","root","upgrade"].includes(value) ? t(`brain.activity.maintenance.reason.${value}`) : maintenanceReasonLabel(value);
function BatchBadge({ status }) {
  const label = status === "deferred" ? resultLabel(status)
    : ["completed", "abandoned", "running", "pending"].includes(status)
      ? t(`brain.activity.maintenance.status.${status}`)
      : batchStatusLabel(status);
  const tone = ["completed", "abandoned", "running"].includes(status) ? status : "pending";
  return html`<span class=${`km-badge km-badge--${tone}`}>${label}</span>`;
}
export function MaintenancePills({ tier, reasons = [] }) {
  return html`<span class="km-pills"><span class="km-badge">${tierLabel(tier)}</span>${[...new Set(reasons)].map((reason) => html`<span class="km-badge">${reasonLabel(reason)}</span>`)}</span>`;
}
export function WaitingWork({ status, reason, tier }) {
  const summary = summarizeMaintenance(status, { reason, tier });
  return html`<section class="km-queue" aria-label=${t("brain.activity.maintenance.pendingWork")}>
    <div class="km-section-heading"><div><h2>${t("brain.activity.maintenance.pendingWork")} <span class="km-count">${formatNumber(summary.waiting)}</span></h2>
      <p>${t("brain.activity.maintenance.pendingHelp")}</p></div></div>
    ${summary.waitingGroups.length ? html`<table class="km-work-table">
      <thead><tr><th scope="col">${t("brain.activity.maintenance.work")}</th><th scope="col" class="km-input-count">${t("brain.activity.maintenance.inputs")}</th><th scope="col">${t("brain.activity.maintenance.readiness")}</th></tr></thead>
      <tbody>${summary.waitingGroups.map((row) => html`<tr key=${JSON.stringify([row.reason, row.tier, row.readiness])}>
        <td><${MaintenancePills} tier=${row.tier} reasons=${[row.reason]} /></td>
        <td class="km-input-count">${formatNumber(row.count)}</td>
        <td class="km-readiness">${row.readiness === "pending_content" ? t("brain.activity.maintenance.awaitingContent") : row.readiness === "derivation" ? t("brain.activity.maintenance.processing") : row.readiness === "awaiting_urgency" ? t("brain.activity.maintenance.awaitingUrgency") : row.readiness ? t("brain.activity.maintenance.awaitingRetry") : t("brain.activity.scheduled")}
          ${row.nextDueAt != null && html`<time datetime=${new Date(row.nextDueAt).toISOString()}>${t("brain.activity.maintenance.eligible", {date:timestamp(row.nextDueAt)})}</time>`}
        </td>
      </tr><tr class="km-work-explanation"><td colspan="3"><${PendingWorkDetails} flat key=${JSON.stringify([row.reason, row.tier, row.readiness])} group=${row} /></td></tr>`)}</tbody>
    </table>` : html`<p class="km-clear">${t("brain.activity.maintenance.noPending")}</p>`}
    ${(summary.assigned > 0 || summary.cascades > 0) && html`<div class="km-queue-followup">
      ${summary.assigned > 0 && html`<span>${t("brain.activity.maintenance.assignedSentence", {count:summary.assigned,number:formatNumber(summary.assigned)})}</span>`}
      ${summary.cascades > 0 && html`<span>${t("brain.activity.maintenance.cascadeSentence", {count:summary.cascades,number:formatNumber(summary.cascades)})}</span>`}
    </div>`}
  </section>`;
}
/** One maintenance batch: its inputs, their outcomes and the checks behind them. Exported for tests. */
export function BatchDetail({ id, closeHref }) {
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
  if (state.loading) return html`<div class="km-detail-state">${closeHref && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${closeHref} /></div>`}<${Loading} variant="detail" label=${t("brain.activity.maintenance.loadingBatch")} /></div>`;
  if (state.error) return html`<div class="km-detail-state" role="alert">${closeHref && html`<div class="cognition-detail-titlebar"><${InspectorClose} href=${closeHref} /></div>`}<p>${t("brain.activity.maintenance.batchError", {error:state.error})}</p><button class="kn-button" onClick=${() => setRetry((value) => value + 1)}>${t("brain.activity.retry")}</button></div>`;
  const result = state.data;
  const frontier = result.frontier ?? [];
  const counts = frontier.reduce((all, item) => ({ ...all, [item.status]: (all[item.status] ?? 0) + 1 }), {});
  return html`<section class="kn-batch-detail km-detail" aria-label=${t("brain.activity.maintenance.details")}>
    <header class="km-detail-header">
      <div class="cognition-detail-titlebar"><h2>${t("brain.activity.maintenance.batchId", { id: id.slice(-8) })}</h2>${closeHref && html`<${InspectorClose} href=${closeHref} />`}</div>
      <div class="km-detail-state-line"><${BatchBadge} status=${result.status} /><${MaintenancePills} tier=${result.tier} reasons=${result.reasons ?? []} /></div>
      ${result.createdAt != null && html`<p class="km-detail-date">${t("brain.activity.maintenance.createdAt", {date:timestamp(result.createdAt)})}${result.finishedAt != null ? t("brain.activity.maintenance.finishedAt", {date:timestamp(result.finishedAt)}) : ""}</p>`}
      <div class="km-identifiers">
        <span>${t("brain.activity.maintenance.batch")} <code>${id}</code></span>
      ${result.runId ? html`<a class="km-transcript" href=${runPath(result.runId)}>${t("brain.library.agentRun")} <code>${result.runId}</code></a>` : html`<p class="kn-caption">${t("brain.activity.maintenance.noRun")}</p>`}
      </div>
    </header>
    <div class="km-detail-body">
      ${frontier.length > 0 && html`<div class="km-outcomes" aria-label=${t("brain.activity.maintenance.outcomes")}>${Object.entries(counts).map(([status, count]) => html`<span><strong>${formatNumber(count)}</strong> ${resultLabel(status)}</span>`)}</div>`}
      ${result.decisions?.truncated && html`<p class="cognition-dim">${t("brain.activity.maintenance.truncated")}</p>`}
      ${result.decisions?.legacyIncomplete && html`<p class="cognition-dim">${t("brain.activity.maintenance.incomplete")}</p>`}
      <h3>${t("brain.activity.maintenance.inputOutcomes")}</h3>
      ${frontier.length > 0 ? html`<ul class="km-node-list">${frontier.map((item) => html`<li key=${`${item.nodeId}:${item.inputFingerprint}`}>
        <a href=${item.nodeId.startsWith("source:") ? knowledgeReferenceHref(item.nodeId) : knowledgePath(item.nodeId)}><${KnowledgeIcon} ...${references[item.nodeId] ?? {}} />${names[item.nodeId] ?? (item.nodeId.startsWith("source:") ? t("brain.activity.maintenance.sourceDoc") : t("brain.activity.maintenance.knowledgePage"))}</a>
        <${DecisionContextDetails} flat key=${item.inputFingerprint} contextKey=${item.nodeId} title=${names[item.nodeId] ?? t("brain.activity.maintenance.inputChecks")} decisions=${decisionsForFrontierItem(result.decisions?.items ?? [], frontier, item)} />
        <span class=${`km-node-result ${item.status === "changed" ? "is-changed" : ""}`}>${resultLabel(item.status)}</span>
      </li>`)}</ul>` : html`<p class="kn-caption">${t("brain.activity.maintenance.noChecks")}</p>`}
      ${(result.decisions?.items ?? []).some((decision) => !frontier.some((item) => decisionsForFrontierItem([decision], frontier, item).length)) && html`<${DecisionList} title=${t("brain.activity.maintenance.otherChecks")} decisions=${result.decisions.items.filter((decision) => !frontier.some((item) => decisionsForFrontierItem([decision], frontier, item).length))} audit=${result.decisions} />`}
    </div>
  </section>`;
}
export function MaintenanceBatchRow({ item, selectedId }) {
  const reasons = [...new Set(item.reasons ?? [])].map(reasonLabel);
  const batch = t("brain.activity.maintenance.batchId", { id: item.id.slice(-8) });
  return html`<div class="km-batch-entry">
    <a class=${`km-batch-row ${selectedId === item.id ? "is-selected" : ""}`}
      href=${maintenancePath(item.id)} onClick=${follow} aria-current=${selectedId === item.id ? "page" : undefined}>
      <span class="km-batch-name" title=${item.id}>
        <strong>${reasons.length ? reasons.join(" · ") : batch}</strong>
        ${reasons.length > 0 && html`<span>${batch}</span>`}
      </span>
      <span class="km-batch-state"><${BatchBadge} status=${item.status} /></span>
      <span class="km-batch-reasons">${tierLabel(item.tier)}</span>
      <time>${timestamp(item.createdAt)}</time>
    </a>
    ${item.runId
      ? html`<a class="km-run-link" href=${runPath(item.runId)} title=${item.runId}
          aria-label=${`${t("brain.library.agentRun")} ${item.runId}`}>${item.runId.slice(-8)}</a>`
      : html`<span class="km-run-link" title=${t("brain.activity.maintenance.noRun")}>—</span>`}
  </div>`;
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
    <header class="kn-header"><div><h1>${t("brain.activity.maintenance.title")}</h1><p>${t("brain.records.batch")}</p></div>
      <button class="kn-button" disabled=${state.loading || page.loading} onClick=${() => setRefresh((value) => value + 1)}>${t("brain.activity.refresh")}</button>
    </header>
    <div class="km-live-summary" aria-label=${t("brain.activity.maintenance.summary")}>
      <span>${t("brain.activity.maintenance.waitingCount", { count: summary?.waiting ?? 0, number: summary ? formatNumber(summary.waiting) : "—" })}</span>
      <span>${t("brain.activity.maintenance.assignedCount", { count: summary?.assigned ?? 0, number: summary ? formatNumber(summary.assigned) : "—" })}</span>
      <span>${t("brain.activity.maintenance.updateCount", { count: summary?.cascades ?? 0, number: summary ? formatNumber(summary.cascades) : "—" })}</span>
      <button class="kn-button" onClick=${() => selectView("pending")}>${t("brain.activity.maintenance.inspectPending")}</button>
    </div>
    ${state.status?.status === "rejected" && html`<div class="km-queue-error" role="alert"><span>${t("brain.activity.maintenance.queueUnavailable")}</span><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.activity.maintenance.retryQueue")}</button></div>`}
    <div class="km-work-area-tabs">
      <${InspectorSections} options=${[{value:"batches",label:t("brain.activity.maintenance.batches")},{value:"pending",label:t("brain.activity.maintenance.pendingInputs"),count:summary?.waiting},{value:"audit",label:t("brain.activity.maintenance.audit")}]} value=${activeView} onChange=${selectView} />
    </div>
    ${activeView !== "audit" && html`<div class="km-filter" aria-label=${t("brain.activity.maintenance.filters")}>
      ${activeView === "batches" && html`<${Segmented} options=${[{value:"all",label:t("brain.activity.all")},{value:"active",label:t("brain.activity.maintenance.active")},{value:"history",label:t("brain.activity.maintenance.history")}]} value=${filter} onChange=${(value) => changeFilter(setFilter, value)} />`}
      <label class="debug-operations-kind">${t("brain.activity.maintenance.reason")} <select aria-label=${t("brain.activity.maintenance.reasonFilter")} value=${reason} onChange=${(event) => changeFilter(setReason, event.target.value)}><option value="">${t("brain.activity.maintenance.allReasons")}</option>${["change", "discovery", "review", "root", "upgrade"].map((value) => html`<option value=${value}>${reasonLabel(value)}</option>`)}</select></label>
      <label class="debug-operations-kind">${t("brain.activity.maintenance.tier")} <select aria-label=${t("brain.activity.maintenance.tierFilter")} value=${tier} onChange=${(event) => changeFilter(setTier, event.target.value)}><option value="">${t("brain.activity.maintenance.allTiers")}</option>${["immediate", "soon", "routine"].map((value) => html`<option value=${value}>${tierLabel(value)}</option>`)}</select></label>
    </div>`}
    ${activeView === "pending" && (state.loading ? html`<${Loading} variant="compact" label=${t("brain.activity.maintenance.loadingPending")} />` : state.status.status === "fulfilled"
      ? html`<${WaitingWork} status=${state.status.value} reason=${reason} tier=${tier} />`
      : html`<div role="alert"><p>${t("brain.activity.maintenance.pendingError")}</p><button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.activity.retry")}</button></div>`)}
    ${activeView === "batches" && html`<section class="km-batches" aria-label=${t("brain.activity.maintenance.batchSection")}>
      ${batches.length > 0 && html`<p class="km-results-caption">${t("brain.activity.maintenance.batchCaption", {count:batches.length,number:formatNumber(batches.length),more:page.isPartial ? t("brain.activity.maintenance.more") : ""})}</p>`}
      <${BrainSplitView} selected=${Boolean(selectedId)} className="km-workspace">
        <nav class="km-batch-list" aria-label=${t("brain.activity.maintenance.batchList")} ref=${listRef} tabindex="-1">
          ${batches.length > 0 && html`<div class="km-batch-columns" aria-hidden="true">
            <span>${t("brain.activity.maintenance.batch")}</span>
            <span>${t("brain.activity.state")}</span>
            <span>${t("brain.activity.maintenance.tier")}</span>
            <span class="km-created-label">${t("brain.activity.created")}</span>
            <span class="km-run-link">${t("brain.library.agentRun")}</span>
          </div>`}
          ${page.error && html`<div class="km-list-empty" role="alert"><p>${t("brain.activity.maintenance.batchesError")}</p><button class="kn-button" onClick=${page.reload}>${t("brain.activity.retry")}</button></div>`}
          ${page.loading && html`<${Loading} label=${t("brain.activity.maintenance.loadingBatches")} />`}
          ${batches.map((item) => html`<${MaintenanceBatchRow} key=${item.id} item=${item} selectedId=${selectedId} />`)}
          ${!batches.length && !page.loading && !page.error && html`<div class="km-list-empty"><p>${t("brain.activity.maintenance.noMatches")}</p>${(filter !== "all" || reason || tier) && html`<button class="kn-button" onClick=${() => { setFilter("all"); setReason(""); setTier(""); if (selectedId) navigate(maintenancePath()); }}>${t("brain.activity.resetFilters")}</button>`}</div>`}
          <${LoadMore} hasMore=${page.hasMore} loading=${page.loadingMore} error=${page.loadMoreError} onLoadMore=${page.loadMore} label=${t("brain.activity.maintenance.loadBatches")} />
        </nav>
        ${selectedId && html`<div class="km-inspector" ref=${inspectorRef} tabindex="-1" aria-label=${t("brain.activity.maintenance.selected")}>
          <${BatchDetail} closeHref=${maintenancePath()} key=${`${selectedId}:${refresh}`} id=${selectedId} />
        </div>`}
      </${BrainSplitView}>
    </section>`}
    ${activeView === "audit" && html`<section aria-label=${t("brain.activity.maintenance.auditSection")}><${KnowledgeDecisionAudit} flat /></section>`}
  </div>`;
}
