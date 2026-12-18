// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sameGrantIntent, scopePolicyIntent } from "../../components/grant-intent.js";
import {
  blocksNewSources,
  isSourceAllowed,
  keepsWatches,
  ruleMcpElicitation,
  ruleWatches,
  rulesShareSources,
  sharedScopePolicies,
  sourceId,
} from "../../components/grant-builder-state.js";
import {
  savedFilterLabel,
  sourcePolicy,
  editableSourcePolicy,
} from "../../components/source-filter-state.js";
import { filterModeLabel } from "../../components/access-pills.js";
import { sourceLabel as sourceTypeLabel } from "../../lib/format.js";
import { t } from "../../lib/i18n.js";

/**
 * The decisions a level is made of, in the order every page lists them: the
 * ones any of `drafts` calls for, so a review of a change lists a decision
 * that either side has.
 *
 * Whether agents keep watches is a decision of a level with Answer while the
 * gateway offers watches (`offerWatches`), and of one that keeps them
 * whatever the gateway offers, so they can be turned off.
 */
export function levelDecisions(drafts, { offerWatches = false } = {}) {
  const held = (capability) => drafts.some((rules) => rules?.[capability]);
  const watches = held("answer") && (offerWatches || drafts.some((rules) => keepsWatches(rules)));
  return [
    "permissions",
    ...(held("answer") ? ["answer-data"] : []),
    ...(held("direct") ? ["direct-data"] : []),
    ...(held("answer") || held("direct") ? ["future"] : []),
    ...(held("answer") ? ["release"] : []),
    ...(watches ? ["watches"] : []),
    ...(held("answer") ? ["elicitation"] : []),
  ];
}

/** The capability a data decision is about; undefined for any other decision. */
export function dataDecisionCapability(decision) {
  return { "answer-data": "answer", "direct-data": "direct" }[decision];
}

/** Whether Direct follows Answer's sources and filters: both are held and Direct is linked. */
export function directFollowsAnswer(rules, linkDirect) {
  return Boolean(rules.answer && rules.direct && linkDirect);
}

/** Decisions a new level takes at their default without a screen of their own; its review lists them. */
const DECIDED_AT_REVIEW = new Set(["elicitation"]);

/**
 * Whether a new level with these rules settles `decision` at its review, so
 * the walk reaches it only through the review's Change.
 */
export function decidedAtReview(decision, rules) {
  return DECIDED_AT_REVIEW.has(decision) && levelDecisions([rules]).includes(decision);
}

/**
 * The screens a new level walks: its decisions, then the review. A level
 * with both reading capabilities is asked whether Direct follows Answer
 * before — or, when it does, instead of — choosing Direct's own sources.
 * How approvals are offered in the agent's app starts at its default and is
 * changed from the review.
 */
export function levelDecisionPath(rules, separateDirect = false, { offerWatches = false } = {}) {
  const both = rules.answer && rules.direct;
  return [
    ...levelDecisions([rules], { offerWatches }).filter((decision) => !DECIDED_AT_REVIEW.has(decision)).flatMap((decision) =>
      decision === "direct-data" && both
        ? ["direct-choice", ...(separateDirect ? [decision] : [])]
        : [decision],
    ),
    "review",
  ];
}
/**
 * The accounts a level can be shown and changed over: every connected account,
 * plus the ones the given rules still name that are no longer connected.
 *
 * The overview also lists an account that is gone when some other connection
 * still names it. It is left out here unless these rules name it: a level
 * cannot grant an account that no longer exists, and naming it in a level's
 * list of accounts kept out is refused when the level is saved.
 */
export function levelSourceInventory(sources, ...rules) {
  // An account that is gone is named for its source type: the overview knows it only by id.
  const gone = (id) => ({ id, displayName: sourceTypeLabel(id), available: false });
  const named = new Set(
    rules.flatMap((rule) => [
      ...(rule?.sources?.sourceIds ?? []),
      ...(rule?.scopePolicies ?? []).map((policy) => policy.sourceId),
    ]),
  );
  const result = new Map(
    sources
      .filter((source) => source.available !== false || named.has(sourceId(source)))
      .map((source) => [
        sourceId(source),
        source.available === false ? { ...source, ...gone(sourceId(source)) } : source,
      ]),
  );
  for (const id of named) if (!result.has(id)) result.set(id, gone(id));
  return [...result.values()];
}
export function sourceBoundarySummary(rule, source) {
  if (!isSourceAllowed(rule, sourceId(source))) return t("access.flow.boundary.notShared");
  const policy = sourcePolicy(rule, sourceId(source));
  if (!policy) return t("access.flow.boundary.allContent");
  if (!editableSourcePolicy(policy)) return savedFilterLabel();
  const count = policy.rules[0].match?.length ?? 0;
  return t("access.flow.boundary.filtered", {
    mode: filterModeLabel(policy.rules[0].action),
    count,
  });
}
export const sameDecision = sameGrantIntent;
/** Whether Direct reads exactly what Answer uses: the same accounts under the same filters. */
export function directMirrorsAnswer(rules) {
  if (!rules.answer || !rules.direct) return true;
  const filters = (rule) =>
    (rule.scopePolicies ?? [])
      .map((policy) => JSON.stringify(scopePolicyIntent({ ...policy, audience: null })))
      .sort();
  return (
    rulesShareSources(rules) &&
    sameDecision(filters(rules.answer), filters(rules.direct))
  );
}
function dataDecision(rule, sources) {
  if (!rule) return null;
  const known = new Set(sources.map(sourceId));
  return {
    allowed: sources
      .filter((source) => isSourceAllowed(rule, sourceId(source)))
      .map(sourceId)
      .sort(),
    retained: [...(rule.sources.sourceIds ?? [])].filter((id) => !known.has(id)).sort(),
    policies: sharedScopePolicies(rule)
      .map(scopePolicyIntent)
      .sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
  };
}
export function changedLevelDecisions(before, after, sources) {
  const changes = [];
  if (!sameDecision(Object.keys(before).sort(), Object.keys(after).sort()))
    changes.push("permissions");
  for (const capability of ["answer", "direct"]) {
    if (
      !sameDecision(
        dataDecision(before[capability], sources),
        dataDecision(after[capability], sources),
      )
    )
      changes.push(`${capability}-data`);
  }
  const future = (rule) =>
    rule ? (blocksNewSources(rule) ? "blocked" : "automatic") : null;
  if (
    ["answer", "direct"].some(
      (capability) => future(before[capability]) !== future(after[capability]),
    )
  )
    changes.push("future");
  if (!sameDecision(before.answer?.release, after.answer?.release)) changes.push("release");
  if (ruleWatches(before.answer) !== ruleWatches(after.answer)) changes.push("watches");
  if (before.answer && after.answer && ruleMcpElicitation(before.answer) !== ruleMcpElicitation(after.answer))
    changes.push("elicitation");
  return changes;
}
