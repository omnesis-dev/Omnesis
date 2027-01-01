// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { getAnswerChecks } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { brainRecordPath } from "../lib/brain-sections.js";
import { BrainExcerpt } from "./brain-excerpt.js";
import { RefLink } from "./brain-links.js";
import { useOriginalSources } from "./brain-originals.js";
import { challengeLabel, InspectionPager, InspectionState, inspectionTime, Refresh, SnapshotTime, useInspection, ValidityDates } from "./brain-inspection.js";

export function ReviewTiming({ node }) {
  const m = node.metadata ?? {};
  const rows = [
    [t("brain.inspect.reviewed"),m.lastReviewedAt],
    [t("brain.inspect.verified"),m.lastVerifiedAt],
    [t("brain.inspect.checkpoint"),m.checkpointAt],
    [t("brain.inspect.at"),m.reviewDecidedAt],
  ].filter(([,at]) => at != null).map(([label, at]) => [label, inspectionTime(at)]);
  const decision = m.reviewDecision === "now" ? t("brain.review.now") :
    m.reviewDecision === "defer" ? t("brain.review.defer") :
    m.reviewDecision === "dormant" ? t("brain.review.dormant") : null;
  if (decision) rows.push([t("brain.inspect.decision"), decision]);
  if (m.reviewReason) rows.push([t("brain.inspect.reason"), m.reviewReason]);
  const streak = m.quietReviews?.revision === node.revision ? m.quietReviews?.count : null;
  if (streak) rows.push([t("brain.inspect.streak"),formatNumber(streak)]);
  if (!rows.length) return null;
  return html`<section class="bi-schedule">
    <h3>${t("brain.inspect.review")}</h3>
    <dl class="kn-facts">${rows.map(([label,value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>
    ${streak && html`<p class="kn-caption">${t("brain.inspect.streakHelp")}</p>`}
  </section>`;
}

function checkLabel(result) {
  switch (result) {
    case "qualified": return t("brain.inspect.qualified");
    case "check_updates": return t("brain.inspect.checkUpdates");
    case "check_dates": return t("brain.inspect.checkDates");
    case "open_question": return t("brain.inspect.question");
    default: return t("brain.inspect.unknown");
  }
}

export function IndexStatus({ state, count }) {
  if (state === "pending") return t("brain.inspect.pending");
  if (state === "indexed" && count != null) return t("brain.inspect.indexed", { number: formatNumber(count) });
  if (state === "empty") return t("brain.inspect.noCues");
  return null;
}

export function CheckResults({ node, data, refresh, reload, onClaim, pager }) {
  const claims = new Map(node.claims.map(claim => [claim.id, claim]));
  const sources = useOriginalSources(node.revision === data?.revision && !data?.standaloneOnly ? data : null, snapshot =>
    snapshot.checks.filter(check => check.sourceId && claims.has(check.claimId)).map(check => "source:" + check.sourceId));
  if (node.revision !== data?.revision) return html`<div class="bi-issue" role="alert">
    <p>${t("brain.inspect.changed")}</p>
    <button class="kn-button" type="button" onClick=${reload}>${t("brain.inspect.reload")}</button>
  </div>`;
  return html`<div class="bi-content bi-checks">
    <div class="bi-tools"><h3>${t("brain.inspect.header")}</h3><${Refresh} onClick=${refresh} /></div>
    <${SnapshotTime} at=${data.asOf} />
    <p class="bi-caption">${t("brain.inspect.help")}</p>
    ${data.standaloneOnly && html`<p class="bi-issue" role="status">${t("brain.inspect.standalone")}</p>`}
    ${data.mode !== "check_stale_claims" && html`<p class="bi-caution">${data.mode === "off"
      ? t("brain.inspect.off") : data.mode === "check_all_sources" ? t("brain.inspect.all") : t("brain.inspect.noAgent")}</p>`}
    ${data.applyingReview && html`<p class="bi-caution">${t("brain.inspect.processing")}</p>`}
    ${!data.checks.length && !data.truncated && html`<p class="brain-empty">${t("brain.inspect.none")}</p>`}

    ${pager}
    <ul class="bi-claims">
      ${data.checks.map(({claimId, result, reason, sourceId}) => {
        const claim = claims.get(claimId);
        if (!claim) return null;
        const tone = result === "qualified" ? "live" : result === "open_question" && !reason ? "quiet" : "warning";
        return html`<li key=${claimId} data-result=${result}>
          <div class="bi-tools">
            <span class=${`brain-state brain-state--${tone}`}><span aria-hidden="true"></span>${checkLabel(result)}</span>
            ${!data.standaloneOnly && html`<button class="bi-link" type="button" onClick=${() => onClaim(claimId)}>${t("brain.inspect.view")}</button>`}
          </div>
          <${BrainExcerpt} text=${claim.text} links=${!data.standaloneOnly} />
          ${claim.attribution && html`<div class="bi-line"><span>${t("content.knowledge.claimFactAttributed")}</span><span>${claim.attribution}</span></div>`}
          <${ValidityDates} claim=${claim} />
          ${!data.standaloneOnly && reason && html`<p class="bi-caution">${challengeLabel(reason)}</p>`}
          ${!data.standaloneOnly && sourceId && html`<div class="bi-links">
            <${RefLink} target=${"source:"+sourceId} sources=${sources}>${t("brain.questions.untitled")}<//>
            <a href=${brainRecordPath(sourceId)}>${t("brain.record.inspect")}</a>
          </div>`}
        </li>`;
      })}
    </ul>
    ${data.incomplete && !data.standaloneOnly && html`<p class="bi-caption">${t("brain.inspect.more")}</p>`}
    ${!data.standaloneOnly && data.index.state !== "not_applicable" && html`<aside class="bi-index-note">
      <h3>${t("brain.inspect.index")}</h3>
      <p><${IndexStatus} state=${data.index.state} count=${data.index.cues} /></p>
      ${data.hasOpenQuestions && html`<p>${t("brain.inspect.hasQuestions")}</p>`}
      <a href=${`/portal/debug/brain/questions/${encodeURIComponent(node.id)}`}>${t("brain.inspect.page")}</a>
    </aside>`}
  </div>`;
}

export function AnswerChecks({ node, onClaim, reload, onOverview }) {
  const [pages,setPages] = useState([]);
  const cursor = pages.at(-1);
  const state = useInspection(JSON.stringify([node.id,node.revision,cursor]), signal => getAnswerChecks(node.id, cursor, signal), true);
  if (state.unavailable) return html`<div class="bi-issue" role="status">
    <p>${t("brain.inspect.noLiveChecks")}</p>
    <button class="kn-button" type="button" onClick=${onOverview}>${t("brain.library.overview")}</button>
  </div>`;
  if (!state.data && !state.staleCursor) return html`<${InspectionState} state=${state} />`;
  const pager = html`<${InspectionPager} pages=${pages} move=${setPages} next=${state.data?.nextCursor} />`;
  return html`<${CheckResults} node=${node} data=${state.data} refresh=${state.refresh} reload=${reload} onClaim=${onClaim} pager=${pager} />`;
}
