// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { useEffect, useId, useState } from "preact/hooks";
import { getKnowledgeCoverage, getKnowledgePendingWork } from "../api.js";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatDate, formatTime, formatNumber } from "../lib/locale-format.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { DecisionContextDetails } from "./knowledge-decision-context.js";
import { DecisionSubject } from "./knowledge-decision-subject.js";
import { pendingWorkQuery } from "./knowledge-pending-details.js";
import { kindLabel, readable } from "./knowledge-reader.js";

const count = (value) => Number.isFinite(value) ? formatNumber(value) : "—";
const dateTime = (value) => t("brain.activity.time.dateTime", {
  date: formatDate(value, { dateStyle: "medium" }), time: formatTime(value),
});

// The drill-down endpoint takes a reason and tier, not a subject kind. Keep
// the breakdown visible but make exactly one request per expanded group.
function parkedGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.reason, row.tier]);
    const group = groups.get(key) ?? {
      key, reason: row.reason, tier: row.tier, readiness: "parked",
      sources: 0, nodes: 0, maxFailures: 0, oldest: row.oldestParkedAt,
    };
    if (row.subjectKind === "source") group.sources += row.count;
    else group.nodes += row.count;
    group.maxFailures = Math.max(group.maxFailures, row.maxFailures);
    group.oldest = Math.min(group.oldest, row.oldestParkedAt);
    groups.set(key, group);
  }
  return Array.from(groups.values()).sort((a, b) => a.oldest - b.oldest);
}

// A parked input has no new due date. Its former eligibility date would
// misleadingly imply a scheduled retry, so render just the linked checks.
function ParkedGroup({ group, Pills }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const page = useCursorPage({
    enabled: open, resetKey: group.key, pageSize: 20,
    loadPage: (paging) => getKnowledgePendingWork(pendingWorkQuery(group, paging)),
  });
  return html`<section class="km-parked">
    <h3><button type="button" aria-expanded=${open} aria-controls=${id} onClick=${() => setOpen(!open)}>
      <span class="km-parked-title"><${Pills} tier=${group.tier} reasons=${[group.reason]} />
        <span>${t("brain.coverage.breakdown", { sources: count(group.sources), nodes: count(group.nodes) })}</span>
      </span>
      <span>${t("brain.coverage.failures", { number: count(group.maxFailures) })}</span>
      <span>${t("brain.coverage.oldest", { date: dateTime(group.oldest) })}</span>
      <span class="km-parked-toggle">${open ? t("brain.library.closeDetails") : t("brain.coverage.inspect")}</span>
    </button></h3>
    <div id=${id} hidden=${!open}>${open && html`
      ${page.items.map((work) => html`<section key=${work.id} class="km-flat-work-item">
        <h4><${DecisionSubject} subject=${work.subjectRef} /></h4>
        ${work.decisions?.items?.length
          ? html`<${DecisionContextDetails} contextKey=${work.id} decisions=${work.decisions.items} audit=${work.decisions} />`
          : html`<p class="cognition-dim">${t("brain.activity.pending.noJudgement")}</p>`}
      </section>`)}
      ${(page.loading || page.loadingMore) && html`<${Loading} variant="compact" label=${t("brain.activity.loading")} />`}
      ${page.loaded && !page.items.length && html`<p class="cognition-dim">${t("brain.coverage.noneVisible")}</p>`}
      ${page.error || page.loadMoreError
        ? html`<div class="km-queue-error" role="alert">${t("brain.coverage.inputError")}
            <button class="kn-button" type="button" onClick=${page.error ? page.reload : page.loadMore}>${t("brain.activity.retry")}</button></div>`
        : page.hasMore && !page.loadingMore && html`<button type="button" class="kn-button" onClick=${page.loadMore}>${t("content.loadMore.showMore")}</button>`}
    `}</div>
  </section>`;
}

function Ledger({ title, help, columns, rows, empty }) {
  return html`<section class="km-coverage-ledger">
    <h2>${title}</h2>
    ${help && html`<p>${help}</p>`}
    ${rows.length ? html`<table aria-label=${title}>
      <thead><tr>${columns.map((column) => html`<th scope="col">${column}</th>`)}</tr></thead>
      <tbody>${rows.map(([name, result, total]) => html`<tr>
        <th scope="row">${name}</th><td>${result}</td><td>${count(total)}</td>
      </tr>`)}</tbody>
    </table>` : html`<p>${empty}</p>`}
  </section>`;
}

function DiscoveryLedgers({ coverage, organization }) {
  const phase = { interpretation: t("brain.coverage.interpretation"), organization: t("brain.coverage.organization"), conversion: t("brain.coverage.conversion") };
  const result = {
    considered: t("brain.diagnostics.discovery.considered"), gated: t("brain.diagnostics.discovery.gated"),
    failed: t("brain.diagnostics.discovery.failed"), deferred: t("brain.diagnostics.discovery.deferred"),
    pending: t("brain.activity.maintenance.outcome.pending"), abandoned: t("brain.activity.maintenance.status.abandoned"),
    completed: t("brain.activity.maintenance.status.completed"),
    organized: t("brain.coverage.organized"), no_page: t("brain.coverage.noPage"),
  };
  const kind = { chronological: t("brain.coverage.chronological"), subject: t("brain.coverage.subject") };
  return html`<div class="km-coverage-pair">
    <${Ledger} title=${t("brain.coverage.review")} help=${t("brain.coverage.reviewHelp")}
      columns=${[t("brain.diagnostics.discovery.phase"), t("brain.diagnostics.discovery.outcome"), t("brain.diagnostics.discovery.revisions")]}
      empty=${coverage ? t("brain.diagnostics.discovery.noCoverage") : t("brain.library.statusUnavailable")}
      rows=${(coverage ?? []).map((row) => [
        html`${phase[row.phase] ?? readable(row.phase)}<code>${row.policyVersion}</code>`,
        result[row.status] ?? readable(row.status), row.count,
      ])} />
    <${Ledger} title=${t("brain.coverage.joint")} help=${t("brain.coverage.jointHelp")}
      columns=${[t("brain.library.type"), t("brain.diagnostics.discovery.outcome"), t("brain.coverage.groups")]}
      empty=${organization ? t("brain.coverage.noGroups") : t("brain.library.statusUnavailable")}
      rows=${(organization ?? []).map((row) => [
        html`${kind[row.kind] ?? readable(row.kind)}${row.lastCreatedAt != null && html`<small>${t("brain.coverage.latest", { date: dateTime(row.lastCreatedAt) })}</small>`}`,
        html`${result[row.status] ?? readable(row.status)}${row.outcome && row.outcome !== row.status && html`<small>${result[row.outcome] ?? readable(row.outcome)}</small>`}`,
        row.count,
      ])} />
  </div>`;
}

function RecordLedgers({ nodes, conversion }) {
  const columns = [t("brain.library.knowledgeType"), t("brain.activity.state"), t("brain.coverage.records")];
  const reasons = {
    owner_unavailable: t("brain.coverage.unavailable"), provenance_limit: t("brain.coverage.excess"),
    reference_invalid: t("brain.coverage.reference"), claim_invalid: t("brain.coverage.claim"),
    revision_conflict: t("brain.coverage.conflict"),
  };
  return html`<div class="km-coverage-pair">
    <${Ledger} title=${t("brain.coverage.saved")} columns=${columns}
      empty=${nodes ? t("brain.coverage.noRecords") : t("brain.library.statusUnavailable")}
      rows=${(nodes ?? []).map((row) => [
        kindLabel(row.kind),
        row.validity === "current" ? t("brain.library.current") : row.validity === "stale" ? t("brain.library.needsReview") : readable(row.validity),
        row.count,
      ])} />
    <${Ledger} title=${t("brain.coverage.legacy")} columns=${columns}
      empty=${conversion ? t("brain.coverage.noRecords") : t("brain.library.statusUnavailable")}
      rows=${(conversion ?? []).flatMap((row) => [
        [kindLabel(row.kind), t("brain.coverage.converted"), row.converted],
        ...Object.entries(row.deferred ?? {}).map(([reason, number]) => [
          kindLabel(row.kind), html`${t("brain.diagnostics.discovery.deferred")}<small>${reasons[reason] ?? readable(reason)}</small>`, number,
        ]),
      ])} />
  </div>`;
}

// Full historical counts use the read worker. Fetch only on entry, explicit
// refresh (the parent remounts this component) or retry, never on a timer.
export function KnowledgeCoverage({ Pills }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    getKnowledgeCoverage(controller.signal).then(
      (data) => { if (!controller.signal.aborted) setState(data ? { data } : { error: true }); },
      () => { if (!controller.signal.aborted) setState({ error: true }); },
    );
    return () => controller.abort();
  }, [attempt]);
  if (state.error) return html`<div class="km-queue-error" role="alert">${t("brain.coverage.error")}
    <button class="kn-button" type="button" onClick=${() => { setState({}); setAttempt((n) => n + 1); }}>${t("brain.activity.retry")}</button></div>`;
  if (!state.data) return html`<${Loading} variant="compact" label=${t("brain.activity.loading")} />`;
  const { retrieval, parked, coverage, organization, nodes, conversion } = state.data;
  return html`<section class="km-coverage" aria-label=${t("brain.coverage.tab")}>
    <div class="km-coverage-pair">
      <section>
        <h2>${t("brain.coverage.rechecks")}</h2>
        <p>${t("brain.coverage.rechecksHelp")}</p>
        <dl>${[
          [t("brain.coverage.awaiting"), retrieval?.awaitingPublication],
          [t("brain.coverage.scheduled"), retrieval?.reconsiderationDue],
        ].map(([label, value]) => html`<div><dt>${label}</dt><dd>${count(value)}</dd></div>`)}</dl>
      </section>
      <section>
        <h2>${t("brain.coverage.parked")} <span class="km-count">${count(parked?.reduce((sum, row) => sum + row.count, 0))}</span></h2>
        <p>${t("brain.coverage.parkedHelp")}</p>
      </section>
    </div>
    ${parkedGroups(parked ?? []).map((group) => html`<${ParkedGroup} group=${group} key=${group.key} Pills=${Pills} />`)}
    <${DiscoveryLedgers} coverage=${coverage} organization=${organization} />
    <${RecordLedgers} nodes=${nodes} conversion=${conversion} />
  </section>`;
}
