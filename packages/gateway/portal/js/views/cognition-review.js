// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getReviewPreview } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { kindLabel } from "./knowledge-reader.js";
import { RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";
import { InspectionState, inspectionTime, Refresh, SnapshotTime, useInspection } from "./brain-inspection.js";

const runLink = id => `/portal/debug/brain/runs/${encodeURIComponent(id)}`;

function Metrics({ rows }) {
  return html`<dl class="bi-metrics">
    ${rows.map(([key,value]) => html`<div key=${key}><dt>${key}</dt><dd>${value}</dd></div>`)}
  </dl>`;
}

function RootReview({ root }) {
  return html`<section class="bi-root">
    <h2>${t("brain.review.root")}</h2>
    <p class="bi-caption">${t("brain.review.explain")}</p>
    ${root.candidates.length ? html`<ul class="bi-rows">
      ${root.candidates.map(row => html`<li key=${row.id}>
        <a href=${`/portal/debug/brain/knowledge/${encodeURIComponent(row.id)}`}>${row.title}</a>
        <div class="bi-line">
          <span>${kindLabel(row.kind)}</span>
          <span>${t("brain.library.revisionMeaning", {edit:formatNumber(row.revision),meaning:formatNumber(row.meaningRevision)})}</span>
          ${row.recentChange && html`<span>${t("brain.review.recent")}</span>`}
        </div>
      </li>`)}
    </ul>` : html`<p class="brain-empty">${t("brain.review.none")}</p>`}
    ${(root.orientationIncomplete || root.candidates.length >= root.limit || root.candidates.some(item=>item.contentTruncated)) &&
      html`<p class="bi-caption">${t("brain.review.partial")}</p>`}
    <div class="bi-links">
      <a href="/portal/debug/brain/knowledge?kind=root">${t("brain.library.lifeOverview")}</a>
      <a href="/portal/debug/brain/context">${t("brain.navigation.context")}</a>
    </div>
  </section>`;
}

function Noticing({ plan }) {
  const { candidates, todayRun } = plan;
  const [expanded, setExpanded] = useState(false);
  const sources = useOriginalSources(expanded && candidates && plan.groups?.length ? plan : null,
    preview => preview.groups.flatMap(group => group.ids.map(id => "source:" + id)));
  return html`<section class="bi-plan">
    <div class="bi-tools">
      <h2>${t("brain.review.plan")}</h2>
      <span>${plan.mode === "compact" ? t("brain.review.compact") :
        plan.mode === "standard" ? t("brain.review.standard") : t("brain.review.off")}</span>
    </div>
    ${candidates && html`<p class="bi-caption">${t("brain.review.planHelp")}</p>
      <${Metrics} rows=${[
        [t("brain.review.compare"),formatNumber(candidates.compare)],
        [t("brain.review.changes"),formatNumber(candidates.change)],
        [t("brain.review.revisit"),formatNumber(candidates.revisit)],
      ]} />
      ${plan.groups?.length > 0 && html`<details class="bi-details bi-sources" onToggle=${event => setExpanded(event.currentTarget.open)}>
        <summary>${t("brain.review.sources")}</summary>
        <p class="bi-caption">${t("brain.review.candidates")}</p>
        ${plan.groups.map(({mode,ids},i) => html`<div class="bi-links" key=${i}>
          <span>${mode === "revisit" ? t("brain.review.revisit") : mode === "change" ? t("brain.review.changes") : t("brain.review.compare")}</span>
          ${ids.map((id,j) => html`<${RefLink} key=${id} target=${"source:"+id} sources=${sources}>${t("brain.review.document", {number:formatNumber(j+1)})}<//>`)}
        </div>`)}
      </details>`}
      ${plan.disputed && html`<p class="bi-caution">${t("brain.review.disputed")}</p>`}
      ${plan.retrievalOutcomes === 0 && html`<p class="bi-caption">${t("brain.review.noSample")}</p>`}
      ${plan.retrievalOutcomes > 0 && html`<p>${t("brain.review.missed",{
        misses:formatNumber(plan.missedOutcomes),total:formatNumber(plan.retrievalOutcomes)
      })}</p>
        ${plan.missedOutcomes > 0 && html`<${Metrics} rows=${[
          [t("brain.review.empty"),formatNumber(plan.emptyOutcomes)],
          [t("brain.review.gap"),formatNumber(plan.proofGapOutcomes)],
        ]} />`}
        <p class="bi-caption">${t("brain.review.missedHelp")}</p>`}
    `}
    <h3>${t("brain.review.today")}</h3>
    ${todayRun ? html`<div class="bi-line">
      <a href=${runLink(todayRun.id)}>${t("brain.review.actual")}</a>
      <span>${todayRun.status === "completed" ? t("brain.activity.runs.completed") :
        todayRun.status === "failed" ? t("brain.activity.runs.failed") : t("brain.review.unfinished")}</span>
      <span>${inspectionTime(todayRun.completedAt ?? todayRun.lastAttemptAt ?? todayRun.enqueuedAt)}</span>
    </div>` : html`<p class="bi-caption">${t("brain.review.noRun")}</p>`}
    <div class="bi-links"><a href="/portal/debug/brain/runs">${t("brain.review.full")}</a></div>
    <details class="bi-details"><summary>${t("brain.review.schedule")}</summary>
      <${Metrics} rows=${[
        [t("brain.review.lookback"), formatNumber(plan.lookbackMs/3600000)],
        [t("brain.review.cadence"), formatNumber(plan.cadenceHours)],
        [t("brain.review.maximum"), formatNumber(plan.maxPerDay)],
      ]} />
      ${plan.lastEnqueuedAt != null && html`<p class="bi-caption">${t("brain.review.last")} · ${inspectionTime(plan.lastEnqueuedAt)}</p>`}
    </details>
  </section>`;
}

function Budget({ budget }) {
  const used = (n, max) => max == null ? t("brain.review.noLimit",{used:formatNumber(n)})
    : t("brain.review.amount",{used:formatNumber(n),limit:formatNumber(max)});
  return html`<section>
    <div class="bi-tools"><h2>${t("brain.review.limits")}</h2><span>${budget.day}</span></div>
    <${Metrics} rows=${[
      [t("brain.review.runs"), used(budget.usedRuns,budget.dailyRuns)],
      [t("brain.review.tokens"), used(budget.usedTokens,budget.dailyTokens)],
    ]} />
    ${(budget.low || budget.exhausted) && html`<p class="bi-caution">${budget.exhausted ? t("brain.review.exhausted") : t("brain.review.low")}</p>`}
    ${(budget.repeatFailure || budget.repeatedErrors) && html`<p class="bi-caution">${t("brain.review.failures")}</p>`}
  </section>`;
}

function FollowUp({ routing }) {
  return html`<section>
    <h2>${t("brain.review.routing")}</h2>
    ${!routing.reviewPending && !routing.replyProfilePending && html`<p class="bi-caption">${t("brain.review.clear")}</p>`}
    ${routing.reviewPending && html`<p>${t("brain.inspect.processing")}</p>`}
    ${routing.replyProfilePending && html`<p>${t("brain.review.profile")}</p>
      ${routing.replyProfileThrough != null && html`<p class="bi-caption">${t("brain.review.cutoff",{ date:inspectionTime(routing.replyProfileThrough) })}</p>`}
      ${routing.candidateReplies != null && html`<p>${t("brain.review.respond",{number:formatNumber(routing.candidateReplies)})}</p>`}`}
    <div class="bi-links">
      <a href="/portal/debug/brain/questions">${t("brain.inspect.index")}</a>
      <a href="/portal/debug/brain/maintenance">${t("brain.navigation.maintenance")}</a>
    </div>
  </section>`;
}

export function ReviewSnapshot({ data, refresh }) {
  return html`<div class="bi-content bi-review">
    <div class="bi-tools"><${SnapshotTime} at=${data.asOf} /><${Refresh} onClick=${refresh} /></div>
    <div class="bi-focus-cols">
      <div>
        <${Noticing} plan=${data.noticing} />
        <${Budget} budget=${data.noticing.budget} />
        <${FollowUp} routing=${data.routing} />
        <section>
          <h2>${t("brain.review.brief")}</h2>
          ${data.deliveryIntents.length ? html`<p class="bi-caption">${t("brain.review.deliveryHelp")}</p>
            <ul class="bi-rows">${data.deliveryIntents.map(intent => html`<li key=${intent.runId}>
              <a href=${runLink(intent.runId)}>${intent.day}</a>
              <p class="bi-caption">${t("brain.review.prepared",{date:inspectionTime(intent.preparedAt)})}</p>
            </li>`)}</ul>` : html`<p class="bi-caption">${t("brain.review.dispatched")}</p>`}
          <div class="bi-links"><a href="/portal/debug/brain/observations">${t("brain.navigation.observations")}</a></div>
        </section>
      </div>
      <div><${RootReview} root=${data.root} /></div>
    </div>
  </div>`;
}

export function BackgroundReview() {
  const state = useInspection("review",getReviewPreview);
  if (!state.data) return html`<${InspectionState} state=${state} />`;
  return html`<${ReviewSnapshot} data=${state.data} refresh=${state.refresh} />`;
}
