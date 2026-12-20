// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { t } from "../lib/i18n.js";

export const SOURCE_MODES = ["all", "allowlist", "denylist"];

/** The capabilities a level can hold, in the order they are always shown and saved. */
export const CAPABILITIES = ["answer", "direct", "notes"];

const CAPABILITY_NAME_KEYS = { answer: "access.grant.capAnswer", direct: "access.grant.capDirect", notes: "access.grant.capNotes" };

/** What a capability is called wherever it is named. */
export function capabilityName(capability) {
  const key = CAPABILITY_NAME_KEYS[capability];
  return key ? t(key) : undefined;
}
/**
 * Where, besides Omnesis, the owner can decide an Answer rule's approvals, and
 * what is shown there. Questions in the terminal are off unless chosen: the
 * agent stops until someone answers there, even once Omnesis has the decision.
 */
const DEFAULT_AGENT_APP_APPROVALS = { cards: true, terminal: false, show: "answer" };
/** The values of an Answer rule's `watches` option; `off` is the default and is never sent. */
export const WATCH_APPROVAL_MODES = ["off", "policy", "ask"];
export const DEFAULT_POLICY_FAMILY_ID = "00000000-0000-4000-8000-000000000001";
const MAX_SOURCE_IDS = 256;

function uniqueSorted(values) {
  return [...new Set((values ?? []).filter((value) => typeof value === "string" && value))].sort();
}

export function sourceId(source) {
  return source.id ?? source.sourceId ?? "";
}

export function sourceLabel(source) {
  return source.displayName ?? source.name ?? source.accountName ?? sourceId(source);
}

export function policyFamilyId(policy) {
  return policy?.id ?? policy?.familyId ?? "";
}

export function policyFamilyName(policy) {
  return policy?.name ?? policy?.familyName ?? t("access.grant.unnamedPolicy");
}

/** The policy a reviewed release names, or undefined when `policies` does not carry it. */
export function findPolicyFamily(policies, id) {
  return policies.find((policy) => policyFamilyId(policy) === id);
}

export function defaultPolicyFamilyId(policies = [], configured = null) {
  if (configured && findPolicyFamily(policies, configured)) {
    return configured;
  }
  return policyFamilyId(policies.find((policy) => policy.isDefault)) ||
    policyFamilyId(policies[0]) ||
    DEFAULT_POLICY_FAMILY_ID;
}

/** New capability rules deliberately grant no current source until the owner selects one. */
export function newGrantRule(capability, selectedPolicyFamilyId = DEFAULT_POLICY_FAMILY_ID) {
  const common = {
    capability,
    sources: { mode: capability === "notes" ? "all" : "allowlist", sourceIds: [] },
  };
  return capability === "answer"
    ? {
        ...common,
        release: { mode: "reviewed", policyFamilyId: selectedPolicyFamilyId },
      }
    : common;
}

/**
 * The sources a wire rule allows. A rule with source filters carries its real
 * selection in `scopeSources`; its `sources` then leaves the filtered accounts
 * out, for clients that do not apply filters.
 */
function normalizeSources(rule) {
  if (rule?.scopeSources && SOURCE_MODES.includes(rule.scopeSources.mode)) {
    return { mode: rule.scopeSources.mode, sourceIds: uniqueSorted(rule.scopeSources.sourceIds) };
  }
  if (rule?.sources && SOURCE_MODES.includes(rule.sources.mode)) {
    return { mode: rule.sources.mode, sourceIds: uniqueSorted(rule.sources.sourceIds) };
  }
  // V1 overview compatibility. V1 rules were always all-source.
  if (SOURCE_MODES.includes(rule?.sourceMode)) {
    return { mode: rule.sourceMode, sourceIds: uniqueSorted(rule.sourceIds) };
  }
  return { mode: "all", sourceIds: [] };
}

function normalizeAnswerRelease(rule, fallbackPolicyFamilyId) {
  if (rule?.release?.mode === "unreviewed") return { mode: "unreviewed" };
  if (rule?.releaseMode === "unreviewed") return { mode: "unreviewed" };
  if (rule?.release?.mode === "reviewed") {
    return { mode: "reviewed", policyFamilyId: rule.release.policyFamilyId ?? "" };
  }
  if (rule?.privacyPolicy === "unreviewed") return { mode: "unreviewed" };
  return {
    mode: "reviewed",
    policyFamilyId: (
      rule?.policyFamilyId ??
      (rule?.privacyPolicy && rule.privacyPolicy !== "default" ? rule.privacyPolicy : "")
    ) || fallbackPolicyFamilyId,
  };
}

export function normalizeGrantRules(rules = [], fallbackPolicyFamilyId = "") {
  const normalized = {};
  const input = Array.isArray(rules)
    ? rules
    : CAPABILITIES.flatMap((capability) => rules?.[capability] ? [rules[capability]] : []);
  for (const rule of input) {
    if (!CAPABILITIES.includes(rule?.capability) || normalized[rule.capability]) continue;
    const release = rule.capability === "answer"
      ? normalizeAnswerRelease(rule, fallbackPolicyFamilyId)
      : null;
    const watches = rule.capability === "answer" ? ruleWatches(rule) : "off";
    const retained = { ...rule };
    // `scopeSources` is read-only wire data: the selection is sent back as `sources`.
    for (const key of ["sourceMode", "sourceIds", "scopeSources", "releaseMode", "policyFamilyId", "policyRevision", "privacyPolicy", "watches"]) delete retained[key];
    normalized[rule.capability] = {
      ...retained,
      capability: rule.capability,
      sources: normalizeSources(rule),
      ...(rule.capability === "answer"
        ? {
            release,
            ...(watches === "off" ? {} : { watches }),
          }
        : {}),
    };
  }
  return normalized;
}

/**
 * The rules as they are saved. A draft keeps the filter of an account that was
 * unselected, so selecting it again brings the filter back; what is saved
 * holds filters only for the accounts the capability shares.
 */
export function serializeGrantRules(state) {
  return CAPABILITIES.flatMap((capability) => {
    const rule = state?.[capability];
    if (!rule) return [];
    const common = {
      ...rule,
      ...(rule.scopePolicies ? { scopePolicies: sharedScopePolicies(rule) } : {}),
      capability,
      sources: {
        mode: rule.sources.mode,
        sourceIds: uniqueSorted(rule.sources.sourceIds),
      },
    };
    const watches = capability === "answer" ? ruleWatches(rule) : "off";
    return capability === "answer"
      ? [{
          ...common,
          release: rule.release.mode === "unreviewed"
            ? { mode: "unreviewed" }
            : { mode: "reviewed", policyFamilyId: rule.release.policyFamilyId },
          ...(watches === "off" ? {} : { watches }),
        }]
      : [common];
  });
}

/**
 * The filters in effect: a filter a draft keeps on an account that is not
 * shared is neither enforced nor saved.
 */
export function sharedScopePolicies(rule) {
  return (rule?.scopePolicies ?? []).filter((policy) => isSourceAllowed(rule, policy.sourceId));
}

/** The same filter, held by another access level or capability. */
export function rebindScopePolicy(policy, accessLevel, capability) {
  return { ...policy, audience: { ...policy.audience, accessLevel, capability } };
}

/** A fresh authority owns new revisions and audiences, never the matched connection's fence. */
export function serializeNewAuthorityRules(state) {
  return serializeGrantRules(state).map((rule) => {
    if (rule.filterRevision === undefined && !rule.scopePolicies?.length) return rule;
    return {
      ...rule,
      filterRevision: 0,
      scopePolicies: (rule.scopePolicies ?? []).map((policy) =>
        rebindScopePolicy(policy, "new", rule.capability),
      ),
    };
  });
}

export function newAuthorityFilterError(state, authoringEnabled) {
  return authoringEnabled !== true && serializeGrantRules(state).some((rule) => rule.scopePolicies?.length)
    ? t("access.grant.newLevelFiltersNeedExperimental")
    : null;
}

export function savedFilterSourceMessage() {
  return t("access.grant.savedFilterSourceLocked");
}

export function sourceBoundaryBlocksSavedFilter(rule, authoringEnabled) {
  return authoringEnabled !== true &&
    (rule.scopePolicies ?? []).some((policy) => !isSourceAllowed(rule, policy.sourceId));
}

/**
 * What is wrong with one source boundary, worded for the decision that owns
 * it. `scope` names the capability the boundary governs; `sources` are the
 * sources the gateway knows, so a boundary that allows none of them is
 * caught however it was reached.
 */
export function sourceBoundaryError(rule, scope, sources = []) {
  if (!rule) return null;
  if (!SOURCE_MODES.includes(rule.sources.mode)) return t("access.grant.chooseNewSourceMode");
  if (uniqueSorted(rule.sources.sourceIds).length > MAX_SOURCE_IDS) {
    return t("access.grant.tooManySources", { capability: scope, max: MAX_SOURCE_IDS });
  }
  if (blocksNewSources(rule) && rule.sources.sourceIds.length === 0) {
    return t("access.grant.selectOneSource", { capability: scope });
  }
  if (!readsAnySource(rule, sources)) return t("access.grant.readsNoSource", { capability: scope });
  return null;
}

/**
 * Whether a boundary allows at least one known source. With no source known
 * yet, only an empty allowlist reads nothing, and that has its own message.
 */
function readsAnySource(rule, sources) {
  if (rule.sources.mode === "all" || sources.length === 0) return true;
  return sources.some((source) => isSourceAllowed(rule, sourceId(source)));
}

/**
 * An Answer rule's watches option: whether its connections may keep watches,
 * and who approves each one. Anything unrecognised, or absent, is `off`.
 */
export function ruleWatches(rule) {
  return WATCH_APPROVAL_MODES.includes(rule?.watches) ? rule.watches : "off";
}

/** Whether the profile lets its connections keep watches. */
export function keepsWatches(state) {
  return ruleWatches(state?.answer) !== "off";
}

/**
 * How a profile's watch approval reads in one phrase: who decides each watch
 * its connections create. Null when watches are off.
 */
export function watchesApprovalPhrase(rule) {
  switch (ruleWatches(rule)) {
    case "policy":
      return t("access.grant.keepsWatchesPolicy");
    case "ask":
      return t("access.grant.keepsWatchesApproved");
    default:
      return null;
  }
}

/** An Answer rule's approvals in the agent's app; the default where it has chosen none. */
export function ruleAgentAppApprovals(rule) {
  const chosen = rule?.agentAppApprovals;
  if (!chosen) return DEFAULT_AGENT_APP_APPROVALS;
  return {
    cards: chosen.cards === true,
    terminal: chosen.terminal === true,
    show: chosen.show === "link" ? "link" : "answer",
  };
}

/** Whether two Answer rules offer approvals in the agent's app alike; `show` means nothing with both ways off. */
export function sameAgentAppApprovals(left, right) {
  const a = ruleAgentAppApprovals(left), b = ruleAgentAppApprovals(right);
  if (a.cards !== b.cards || a.terminal !== b.terminal) return false;
  return (!a.cards && !a.terminal) || a.show === b.show;
}

/**
 * The Answer rule with its approvals in the agent's app set. The rule then
 * sends them explicitly, the default included; a rule that never chose sends
 * nothing, and the gateway keeps what the level holds.
 */
export function withAgentAppApprovals(rule, agentAppApprovals) {
  return { ...rule, agentAppApprovals };
}

/** The Answer rule with its watches option set; `off` removes it. */
export function withWatches(rule, mode) {
  const { watches: _previous, ...rest } = rule;
  return mode === "off" ? rest : { ...rest, watches: mode };
}

/**
 * Whether Answer reads every source, which keeping watches requires. A source
 * filter narrows what Answer reads as much as leaving the source out does.
 */
export function answerReadsEverySource(state) {
  const sources = state?.answer?.sources;
  return Boolean(sources) &&
    (sources.mode === "all" || (sources.mode === "denylist" && sources.sourceIds.length === 0)) &&
    sharedScopePolicies(state.answer).length === 0;
}

/**
 * Why watches cannot be kept as chosen, or null. A connection learns what a
 * watch saw only by asking Answer about it, and a watch's evidence cannot be
 * narrowed to selected sources, so watches need Answer over every source.
 * The gateway refuses the same combination.
 */
export function watchesNeedAnswerMessage() {
  return t("access.grant.watchesNeedAnswer");
}

export function watchesError(state) {
  if (!keepsWatches(state)) return null;
  return answerReadsEverySource(state) ? null : watchesNeedAnswerMessage();
}

/** What is wrong with Answer's release — the one fault no source card owns. */
export function releaseError(state) {
  const answer = state?.answer;
  if (!answer) return null;
  if (answer.release.mode === "reviewed" && !answer.release.policyFamilyId) {
    return t("access.grant.choosePolicyOrUnreviewed");
  }
  return null;
}

export function validateGrantRules(state, sources = []) {
  const rules = serializeGrantRules(state);
  if (rules.length === 0) return noCapabilityMessage();
  for (const rule of rules) {
    const error = sourceBoundaryError(state[rule.capability], capabilityName(rule.capability), sources);
    if (error) return error;
  }
  return watchesError(state) ?? releaseError(state);
}

/** What a draft that grants nothing is told; nothing else means much until it grants something. */
export function noCapabilityMessage() {
  return t("access.grant.chooseOnePermission");
}

export function hasCapability(state) {
  return CAPABILITIES.some((capability) => Boolean(state?.[capability]));
}

/** Whether sources connected later stay out until the owner allows each one. */
export function blocksNewSources(rule) {
  return rule.sources.mode === "allowlist";
}

export function isSourceAllowed(rule, id) {
  if (rule.sources.mode === "all") return true;
  const listed = rule.sources.sourceIds.includes(id);
  return blocksNewSources(rule) ? listed : !listed;
}

/** Change future-source behavior without changing access to any source visible now. */
export function setSourceMode(rule, mode, allSourceIds) {
  const allowed = uniqueSorted(allSourceIds).filter((id) => isSourceAllowed(rule, id));
  return {
    ...rule,
    sources: {
      mode,
      sourceIds: mode === "all"
        ? []
        : mode === "allowlist"
          ? allowed
          : uniqueSorted(allSourceIds).filter((id) => !allowed.includes(id)),
    },
  };
}

export function setSourceAllowed(rule, id, allowed) {
  if (rule.sources.mode === "all") {
    return allowed
      ? rule
      : { ...rule, sources: { mode: "denylist", sourceIds: [id] } };
  }
  const listed = new Set(rule.sources.sourceIds);
  const shouldList = blocksNewSources(rule) ? allowed : !allowed;
  if (shouldList) listed.add(id);
  else listed.delete(id);
  return { ...rule, sources: { ...rule.sources, sourceIds: uniqueSorted([...listed]) } };
}

/** Change only whether sources connected later inherit access. */
export function setFutureSourcesAllowed(rule, allowed, allSourceIds) {
  if (!allowed) return setSourceMode(rule, "allowlist", allSourceIds);
  const visibleIds = uniqueSorted(allSourceIds);
  const allowedIds = visibleIds.filter((id) => isSourceAllowed(rule, id));
  if (allowedIds.length === visibleIds.length) {
    return { ...rule, sources: { mode: "all", sourceIds: [] } };
  }
  return {
    ...rule,
    sources: {
      mode: "denylist",
      sourceIds: visibleIds.filter((id) => !allowedIds.includes(id)),
    },
  };
}

export function copyRuleSources(rule, sourceRule) {
  return {
    ...rule,
    sources: {
      mode: sourceRule.sources.mode,
      sourceIds: uniqueSorted(sourceRule.sources.sourceIds),
    },
  };
}

export function rulesShareSources(state) {
  if (!state?.answer || !state?.direct) return true;
  const answer = state.answer.sources;
  const direct = state.direct.sources;
  return answer.mode === direct.mode &&
    uniqueSorted(answer.sourceIds).join("\u0000") === uniqueSorted(direct.sourceIds).join("\u0000");
}
