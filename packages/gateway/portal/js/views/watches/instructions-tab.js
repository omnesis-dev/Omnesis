// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's Instructions & approvals tab: what was asked for, what a firing
 * tells the agent to do now, and every decision about either — the watch's
 * own approval and each instruction change the agent asked for, with what the
 * owner decided.
 *
 * The decisions come from the agent activity timeline that Audit reads,
 * narrowed to this watch. A change still waiting is decided at the top of the
 * watch's page, so it is only mentioned here.
 */

import { html } from "htm/preact";
import { Loading } from "../../components/loading.js";
import { useEffect, useState } from "preact/hooks";

import { listWatchAgentActivity } from "../../api.js";
import { t } from "../../lib/i18n.js";
import { plainNavigation } from "../../lib/navigation.js";
import { watchAuditHref } from "../../lib/watch-paths.js";
import { CallerMark, ExternalAgentGlyph, OmnesisGlyph, OwnerGlyph } from "../audit/shared.js";
import { watchActivityDisplay, watchActivityWatchId } from "../audit/watches.js";
import {
  formatPrivacyDate,
  formatPrivacyRelativeDate,
  privacyCollection,
  privacyDateTimeAttribute,
} from "../shared/privacy-vocabulary.js";
import { WatchFiringEstimateBody, watchFiringEstimateText } from "./firing-estimate.js";
import { SettingRow } from "./settings.js";
import { WatchInstructionsVersion } from "./watch-instructions.js";
import { installedWatchRequest, watchInstant } from "./vocabulary.js";

/** How many activity rows one read asks for; a watch's decisions are few. */
const ACTIVITY_LIMIT = 200;

/**
 * Whether an activity page holds only this watch's rows: the gateway echoes
 * the `watchId` it narrowed the page to. An older gateway sends the whole
 * timeline without the echo.
 */
export function activityPageIsWatchOnly(payload, watchId) {
  return typeof payload?.watchId === "string" && payload.watchId === watchId;
}

/** Which activity rows are decisions or changes of this watch's request and instructions. */
export function watchDecisionActivity(items, watchId, subscriptionId = null) {
  return items.filter((item) => {
    const mine = watchActivityWatchId(item) === watchId
      || (Boolean(subscriptionId) && item?.subscriptionId === subscriptionId);
    if (!mine) return false;
    if (item.kind === "decision") return true;
    if (item.kind !== "call") return false;
    if (item.method === "create_watch") return true;
    return item.method === "update_watch" && Boolean(item.subject?.instructionsChange);
  });
}

/**
 * The decisions on one page of agent activity read for this watch. A page the
 * gateway narrowed to the watch holds only its rows, so each counts even where
 * it names the watch some other way. An older gateway's page is the newest of
 * the whole timeline, narrowed here, so it can miss older decisions.
 */
export function watchActivityPageDecisions(payload, watchId, subscriptionId = null) {
  const items = privacyCollection(payload, "items") ?? [];
  const mine = activityPageIsWatchOnly(payload, watchId)
    ? items.map((item) => (watchActivityWatchId(item) ? item : { ...item, watchId }))
    : items;
  return watchDecisionActivity(mine, watchId, subscriptionId);
}

/**
 * The agent activity about this watch's instructions, newest first. A gateway
 * without the timeline (404) reads as no history rather than an error.
 */
function useWatchDecisionActivity(watchId, subscriptionId) {
  const [state, setState] = useState({ loading: true, items: [], error: null });
  useEffect(() => {
    let live = true;
    setState({ loading: true, items: [], error: null });
    listWatchAgentActivity({ limit: ACTIVITY_LIMIT, watchId })
      .then((payload) => {
        if (!live) return;
        setState({ loading: false, items: watchActivityPageDecisions(payload, watchId, subscriptionId), error: null });
      })
      .catch((err) => {
        if (!live) return;
        setState({ loading: false, items: [], error: err?.status === 404 ? null : err });
      });
    return () => { live = false; };
  }, [watchId, subscriptionId]);
  return state;
}

/** Who approved the watch, as one sentence, from its approval record. */
export function watchApprovalSentence(approval, agentName) {
  if (!approval) return null;
  const agent = agentName ?? t("watches.settings.theAgent");
  switch (approval.status) {
    case "pending":
      return t("content.watches.instructionsTab.approvalPending", { agent });
    case "approved":
      if (approval.resolvedBy === "policy") return t("content.watches.instructionsTab.approvedPolicy");
      if (approval.resolvedBy === "hook") return t("content.watches.instructionsTab.approvedHook");
      return t("content.watches.instructionsTab.approvedOwner");
    case "denied":
      return t("content.watches.instructionsTab.denied");
    case "expired":
      return t("content.watches.instructionsTab.expired");
    default:
      return null;
  }
}

/** An instant in epoch milliseconds, from either kind of stamp a record carries. */
function instantOf(at) {
  return watchInstant(at) ?? (Number.isFinite(at) ? at : null);
}

/**
 * Who made an approval's decision: the owner, or Omnesis for one the owner's
 * policy or approval service made. An expired approval was decided by nobody,
 * so it reads as Omnesis's.
 */
function approvalResolver(approval) {
  if (approval?.status === "expired") return { kind: "omnesis" };
  if (approval?.resolvedBy === "policy" || approval?.resolvedBy === "hook") return { kind: "omnesis" };
  return { kind: "owner" };
}

/**
 * The decision log, oldest first: how the watch came to be — asked for and
 * approved, or added by the owner — then every instruction change and
 * decision since. An agent's own create call repeats its approval request, so
 * it is left out when the approval record tells the same story.
 *
 * Each entry names its actor, which the log draws as a mark: `agent` with the
 * caller its mark is drawn from, `owner`, or `omnesis`.
 */
export function watchDecisionEntries({ watch, approval = null, agentName = null, decisions = [], agentCaller = null }) {
  const entries = [];
  if (approval) {
    entries.push({
      key: "approval:asked",
      sentence: t("content.watches.instructionsTab.askedForWatch", { agent: agentName ?? t("watches.settings.theAgent") }),
      at: instantOf(approval.createdAt),
      actor: { kind: "agent", caller: agentCaller },
    });
    const resolved = watchApprovalSentence(approval, agentName);
    if (resolved && approval.status !== "pending") {
      entries.push({ key: "approval:resolved", sentence: resolved, at: instantOf(approval.resolvedAt), actor: approvalResolver(approval) });
    }
  } else {
    entries.push({ key: "own", sentence: t("content.watches.instructionsTab.ownWatch"), at: instantOf(watch.addedAt), actor: { kind: "owner" } });
  }
  for (const item of decisions) {
    if (approval && item.kind === "call" && item.method === "create_watch") continue;
    entries.push({
      key: `${item.kind}:${item.id}`,
      sentence: watchActivityDisplay(item).sentence,
      at: instantOf(item.at),
      actor: item.kind === "decision" ? { kind: "owner" } : { kind: "agent", caller: item.connection ?? agentCaller },
    });
  }
  // Undated entries keep their place after the dated ones; the sort is stable.
  return entries.sort((left, right) => {
    if (left.at === null || right.at === null) return left.at === right.at ? 0 : left.at === null ? 1 : -1;
    return left.at - right.at;
  });
}

/** When an entry happened, relative to now, with the exact time on hover. */
function DecisionTime({ at }) {
  const instant = instantOf(at);
  if (instant === null) return null;
  return html`<time class="watch-decision-log-time" datetime=${privacyDateTimeAttribute(instant)} title=${formatPrivacyDate(instant)}>${formatPrivacyRelativeDate(instant)}</time>`;
}

/** The mark of an entry's actor. */
function DecisionActor({ actor }) {
  const glyph = actor?.kind === "owner"
    ? html`<${OwnerGlyph} />`
    : actor?.kind === "omnesis"
      ? html`<${OmnesisGlyph} />`
      : html`<${CallerMark} caller=${actor?.caller} size=${14} fallback=${html`<${ExternalAgentGlyph} />`} />`;
  return html`<span class="watch-decision-log-actor" aria-hidden="true">${glyph}</span>`;
}

export function WatchInstructionsTab({ watch, disclosure = null, instructions = null, agentName = null }) {
  const subscriptionId = disclosure?.subscriptionId ?? null;
  const activity = useWatchDecisionActivity(watch.id, subscriptionId);
  const asked = installedWatchRequest(watch);
  const interpretation = disclosure?.interpretation && disclosure.interpretation !== asked ? disclosure.interpretation : null;
  const approval = disclosure?.approval ?? null;
  const value = instructions?.available ? instructions.value : null;
  const auditHref = watchAuditHref(watch.id);
  const estimate = watch.delivery?.firingEstimate ?? null;
  const agentCaller = disclosure ? { externalAgent: disclosure.externalAgent ?? {} } : null;
  const compileHref = watch.compileRunId
    ? `/portal/watches/compiles/${encodeURIComponent(watch.compileRunId)}`
    : null;

  return html`<div class="watch-settings watch-instructions-tab">
    <section class="watch-settings-group" aria-labelledby="watch-instructions-asked">
      <h2 id="watch-instructions-asked">${t("content.watches.instructionsTab.askedHeading")}</h2>
      <${SettingRow} label=${t("content.watches.instructionsTab.request")}>
        <p>${asked ?? watch.name}</p>
        ${compileHref
          ? html`<p class="watch-setting-detail"><a class="watch-link" href=${compileHref} onClick=${plainNavigation(compileHref)}>${t("watches.settings.transcript")}</a></p>`
          : null}
      <//>
      ${interpretation
        ? html`<${SettingRow} label=${t("content.watches.instructionsTab.readAs")}><p>${interpretation}</p><//>`
        : null}
      ${instructions?.available || disclosure
        ? html`<${SettingRow} label=${t("watches.settings.instructions")}>
            ${value?.instructions
              ? html`<${WatchInstructionsVersion} version=${value} showPrefer=${false} />`
              : html`<p>${disclosure?.instruction || t("watches.settings.noInstructions")}</p>`}
            ${value?.change ? html`<p class="watch-setting-detail is-attention">${t("watches.settings.changeWaiting")}</p>` : null}
          <//>`
        : null}
      ${watchFiringEstimateText(estimate)
        ? html`<${SettingRow} label=${t("watches.settings.howOften")}>
            <${WatchFiringEstimateBody} estimate=${estimate} watchId=${watch.id} />
          <//>`
        : null}
    </section>

    <section class="watch-settings-group watch-decisions-group" aria-labelledby="watch-instructions-decisions">
      <h2 id="watch-instructions-decisions">${t("content.watches.instructionsTab.decisionsHeading")}</h2>
      <ol class="watch-decision-log">
        ${watchDecisionEntries({ watch, approval, agentName, agentCaller, decisions: activity.items }).map((entry) => html`<li key=${entry.key}>
          <${DecisionActor} actor=${entry.actor} />
          <p>${entry.sentence}</p>
          <${DecisionTime} at=${entry.at} />
        </li>`)}
      </ol>
      ${activity.loading ? html`<${Loading} variant="compact" label=${t("content.watches.instructionsTab.loadingHistory")} />` : null}
      ${activity.error ? html`<p class="watch-setting-detail" role="alert">${t("content.watches.instructionsTab.historyFailed")}</p>` : null}
      ${disclosure
        ? html`<p class="watch-setting-detail watch-decision-log-audit">
            <a class="watch-link" href=${auditHref} onClick=${plainNavigation(auditHref)}>${t("content.watches.seeInAudit")}</a>
          </p>`
        : null}
    </section>
  </div>`;
}
