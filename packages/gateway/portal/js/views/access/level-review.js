// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { useLayoutEffect, useId, useState } from "preact/hooks";
import { formatNumber } from "../../lib/locale-format.js";
import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import {
  CapabilityPills,
  FilterModePill,
  filterModeLabel,
} from "../../components/access-pills.js";
import {
  CountsUnavailable,
  HiddenRecordLines,
  SharedHiddenCounts,
  countedPreview,
  useSourceFilterPreview,
} from "../../components/source-filter-preview.js";
import { CountingRecords, FilterEntrySummary, SourceFilterTable } from "../../components/source-filter-table.js";
import { SourceAccountHeader } from "../../components/source-account-header.js";
import {
  blocksNewSources,
  capabilityName,
  findPolicyFamily,
  isSourceAllowed,
  sharedScopePolicies,
  sourceId,
  policyFamilyName,
  watchesApprovalPhrase,
  ruleAgentAppApprovals,
} from "../../components/grant-builder-state.js";
import { scopePolicyIntent } from "../../components/grant-intent.js";
import {
  editableSourcePolicy,
  scopeRefKey,
  sourcePolicy,
} from "../../components/source-filter-state.js";
import {
  changedLevelDecisions,
  dataDecisionCapability,
  levelDecisions,
  sourceBoundarySummary,
  sameDecision,
  levelSourceInventory,
} from "./level-flow-state.js";

const DECISION_TITLE_KEYS = {
  name: "access.flow.decision.name",
  permissions: "access.flow.decision.permissions",
  "answer-data": "access.flow.decision.answerData",
  "direct-data": "access.flow.decision.directData",
  future: "access.flow.decision.future",
  release: "access.flow.decision.release",
  watches: "access.flow.decision.watches",
  approvals: "access.flow.decision.approvals",
};

/** A decision's title, as the overview and the review head its section. */
export function decisionTitle(decision) {
  return t(DECISION_TITLE_KEYS[decision]);
}

/** What stands for a decision, or an account, of a capability the level does not hold. */
function notGranted() {
  return t("access.terms.notGranted");
}
function NotGranted() {
  return html`<p class="guided-not-granted">${notGranted()}</p>`;
}

/**
 * An account's status in an account list, as a toned pill: "All content",
 * "Share matching content · 1 item" in the share tone, "Hide matching
 * content · 2 items" in the hide tone, "Not shared" muted.
 */
export function AccountStatusPill({ rule, source }) {
  const id = sourceId(source);
  const shared = Boolean(rule && isSourceAllowed(rule, id));
  const policy = shared ? sourcePolicy(rule, id) : null;
  const tone = !shared
    ? "off"
    : !policy
      ? "all"
      : editableSourcePolicy(policy) && policy.rules[0].action === "hide"
        ? "hide"
        : "only";
  return html`<span class=${`guided-readable-boundary access-pill is-${tone}`}
    >${rule ? sourceBoundarySummary(rule, source) : notGranted()}</span
  >`;
}

/** One status pill per account: what the boundary is, toned by how much it shares. */
function BoundaryPill({ rule, source, policy, active }) {
  const single = active && policy && editableSourcePolicy(policy) ? policy.rules[0] : null;
  const tone = !active ? "off" : !policy ? "all" : "only";
  if (single) return html`<${FilterModePill} action=${single.action} className="guided-readable-boundary" />`;
  return html`<span class=${`guided-readable-boundary access-pill is-${tone}`}
    >${rule ? sourceBoundarySummary(rule, source) : notGranted()}</span
  >`;
}

/**
 * The filter an account holds under one capability, with its live match
 * counts. A filter a draft keeps on an account that is not shared is not in
 * effect and is not saved, so it is not one the account holds.
 */
function useAccountPolicy(rule, source) {
  const id = sourceId(source);
  const active = Boolean(rule && isSourceAllowed(rule, id));
  const policy = active ? sourcePolicy(rule, id) : null;
  // An account that is no longer connected has nothing to count, but its preview still
  // names the saved entries.
  const preview = useSourceFilterPreview(id, policy);
  return {
    policy,
    preview,
    active,
    editable: Boolean(policy && editableSourcePolicy(policy)),
    refs: (policy?.rules ?? []).flatMap((item) => item.match ?? []),
    items: (preview.data?.items ?? []).map((item) =>
      preview.data.connected === false ? { ...item, count: null } : item,
    ),
  };
}

/**
 * The status line of a boundary: its counts when filtered, then its pill,
 * and under them the gateway's sentences for records the filter keeps hidden
 * whatever it says, as the filter dialog shows them.
 */
function BoundaryLine({ rule, source, state, header = null }) {
  const { policy, preview, active, editable } = state;
  const counted = policy && !preview.pending && !preview.error ? countedPreview(preview.data) : null;
  return html`<div class="compact-account-line">
      ${header}
      <span class="compact-account-state">
        ${
          policy
            ? html`<span class="compact-policy-impact" role="status">
                ${preview.pending ? html`<${CountingRecords} />` : preview.error ? html`<${CountsUnavailable} onRetry=${preview.retry} />` : counted ? html`<${SharedHiddenCounts} data=${counted} />` : null}
                ${!editable ? html`<span>${policy.otherwise === "share" ? t("access.flow.boundary.otherShared") : t("access.flow.boundary.otherHidden")}</span>` : null}
              </span>`
            : null
        }
        <${BoundaryPill} rule=${rule} source=${source} policy=${policy} active=${active} />
      </span>
    </div>
    ${counted ? html`<${HiddenRecordLines} data=${counted} policy=${policy} />` : null}`;
}

/** The typed table of each saved rule. */
function PolicyTables({ source, state, comparisonRefs = [] }) {
  const { policy, preview, editable, items } = state;
  if (!policy) return null;
  return html`<div class="compact-policy-summary">
    ${(policy.rules ?? []).map(
      (item, index) =>
        html`<section key=${index}>
          ${!editable ? html`<div class="compact-policy-mode">${filterModeLabel(item.action)}</div>` : null}
          <${SourceFilterTable}
            source=${source}
            refs=${item.match ?? []}
            comparisonRefs=${comparisonRefs}
            items=${items}
            pending=${preview.pending}
          />
        </section>`,
    )}
    ${!editable ? html`<span class="compact-retained-notice">${t("access.flow.boundary.retained")}</span>` : null}
  </div>`;
}

function overviewHint(data) {
  if (!data) return "";
  const message = (key, count) => count > 0 ? t(key, { count, n: formatNumber(count) }) : "";
  return [
    message("filters.preview.older", data.tooOld),
    message("filters.preview.unmatched", data.unmatched),
  ].filter(Boolean).join(" ");
}

function overviewTotal(key, count) {
  const n = formatNumber(count);
  return html`<span aria-hidden="true">${n}</span><span class="account-count-label">${t(key, { count, n })}</span>`;
}

function OverviewAccount({ rule, source, state }) {
  const [open, setOpen] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const id = useId();
  const { policy, preview, editable, refs, items } = state;
  const data = policy && !preview.pending && !preview.error ? countedPreview(preview.data) : null;
  const hint = overviewHint(data);
  // Allow Escape to dismiss a mouse-triggered hint without moving keyboard focus.
  useLayoutEffect(() => {
    if (!showHint) return;
    const dismiss = event => { if (event.key === "Escape") setShowHint(false); };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [showHint]);
  const mode = editable
    ? t(policy.rules[0].action === "hide" ? "filters.overview.hide" : "filters.overview.share")
    : sourceBoundarySummary(rule, source);
  const summary = html`
    <${SourceAccountHeader} source=${source} />
    <span class="account-rule">
      ${mode}
      ${editable ? html`<small>${refs.length === 1
        ? html`<${FilterEntrySummary} source=${source} entry=${refs[0]} item=${items.find(item => scopeRefKey(item.ref) === scopeRefKey(refs[0]))} />`
        : t("filters.editor.selectedCount", { count: refs.length, n: formatNumber(refs.length) })}</small>` : null}
    </span>
    ${data ? html`<span class="account-total">${overviewTotal("filters.preview.shared", data.visible)}</span>
      <span class="account-total">${overviewTotal("filters.preview.hidden", data.hidden)}
        ${hint ? html`<span class="account-info" onMouseEnter=${() => setShowHint(true)} aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor">
            <circle cx="8" cy="8" r="6.5"/><path stroke-width="1.5" d="M8 7v5M8 4v1.5"/>
          </svg>
        </span>` : null}
      </span>` : preview.pending ? html`<span class="account-counting"><${CountingRecords} /></span>` : null}
  `;
  if (!policy) return html`<div class="account-columns">${summary}</div>`;
  return html`
    <div class="account-trigger" onMouseLeave=${() => setShowHint(false)}>
      <button type="button" class="account-columns" aria-expanded=${open} aria-controls=${id}
        aria-describedby=${hint ? id + "-hint" : undefined}
        onClick=${() => { setShowHint(false); setOpen(value => !value); }}
        onFocus=${event => setShowHint(Boolean(hint && event.currentTarget.matches(":focus-visible")))}
        onBlur=${() => setShowHint(false)}>
        ${summary}
        <svg class="account-chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
      ${hint ? html`<span class="account-hint" id=${id + "-hint"} role="tooltip" hidden=${!showHint}>${hint}</span>` : null}
    </div>
    ${preview.error ? html`<${CountsUnavailable} onRetry=${preview.retry} />` : null}
    ${!open && data?.needsRepair ? html`<p role="alert">${t("filters.preview.repairIdentifiers")}</p>` : null}
    ${!editable ? html`<p>${policy.otherwise === "share" ? t("access.flow.boundary.otherShared") : t("access.flow.boundary.otherHidden")}</p>` : null}
    <div class="account-details" id=${id} hidden=${!open}>
      ${open ? html`<${PolicyTables} source=${source} state=${state} />
        ${data ? html`<${HiddenRecordLines} data=${data} policy=${policy} />` : null}` : null}
    </div>`;
}

/** An account's boundary: its status line, then the typed table of any saved filter. */
function AccountBoundary({ rule, source, header, overview }) {
  const state = useAccountPolicy(rule, source);
  if (overview) return html`<${OverviewAccount} rule=${rule} source=${source} state=${state} />`;
  return html`<div class="compact-account-boundary">
    <${BoundaryLine} rule=${rule} source=${source} state=${state} header=${header} />
    <${PolicyTables} source=${source} state=${state} />
  </div>`;
}

/**
 * One account's change: the boundary before and after, each with the filter
 * it holds directly under it. When both sides hold a filter this editor
 * expresses, one table after the pair marks what the change adds and removes
 * instead; a filter it cannot express keeps its own table under its side.
 */
function AccountChange({ before, after, source }) {
  const left = useAccountPolicy(before, source);
  const right = useAccountPolicy(after, source);
  const merged = left.editable && right.editable;
  const kept = new Set(right.refs.map(scopeRefKey));
  const had = new Set(left.refs.map(scopeRefKey));
  const removed = left.refs.filter((ref) => !kept.has(scopeRefKey(ref)));
  const marks = new Map([
    ...removed.map((ref) => [scopeRefKey(ref), "removed"]),
    ...right.refs.filter((ref) => !had.has(scopeRefKey(ref))).map((ref) => [scopeRefKey(ref), "added"]),
  ]);
  // What the change touches leads; the filters it keeps follow.
  const refs = [
    ...right.refs.filter((ref) => marks.has(scopeRefKey(ref))),
    ...removed,
    ...right.refs.filter((ref) => !marks.has(scopeRefKey(ref))),
  ];
  const side = (label, rule, state, other) => html`<section>
    <strong>${label}</strong>
    <div class="compact-account-boundary">
      <${BoundaryLine} rule=${rule} source=${source} state=${state} />
      ${!merged ? html`<${PolicyTables} source=${source} state=${state} comparisonRefs=${other.refs} />` : null}
    </div>
  </section>`;
  return html`<section class="guided-account-delta">
    <header><${SourceAccountHeader} source=${source} /></header>
    <div class="guided-change-pair">
      ${side(t("access.flow.review.before"), before, left, right)}${side(t("access.flow.review.after"), after, right, left)}
    </div>
    ${
      merged && refs.length
        ? html`<div class="compact-policy-summary guided-change-filters">
            <${SourceFilterTable}
              source=${source}
              refs=${refs}
              marks=${marks}
              items=${[...right.items, ...left.items.filter((item) => !kept.has(scopeRefKey(item.ref)))]}
              pending=${left.preview.pending || right.preview.pending}
            />
          </div>`
        : null
    }
  </section>`;
}

/** "2 accounts selected · 1 filtered": a data decision in one line. */
export function dataSelectionLabel(rule, sources) {
  const selected = rule
    ? levelSourceInventory(sources, rule).filter((source) =>
        isSourceAllowed(rule, sourceId(source)),
      )
    : [];
  const restricted = sharedScopePolicies(rule).length;
  const count = selected.length;
  if (restricted) return t("access.flow.selection.filtered", { count, filtered: restricted });
  return count
    ? t("access.flow.selection.allContent", { count })
    : t("access.flow.selection.plain", { count });
}

/** How a Direct that follows Answer's sources and filters is summarised. */
export function linkedDirectSummary() {
  return t("access.flow.review.linkedDirect");
}

/** A decision in a line or two, for the settings a review lists as unchanged. */
export function LevelTopicSummary({ decision, rules, sources, policies, linked = false }) {
  if (decision === "direct-data" && linked)
    return html`<div class="compact-topic-summary">
      <p class="compact-topic-count">${linkedDirectSummary()}</p>
    </div>`;
  if (dataDecisionCapability(decision)) {
    const rule = rules[dataDecisionCapability(decision)];
    const retained = rule
      ? levelSourceInventory(sources, rule).filter(
          (source) => source.available === false && isSourceAllowed(rule, sourceId(source)),
        )
      : [];
    return html`<div class="compact-topic-summary">
      <p class="compact-topic-count">${dataSelectionLabel(rule, sources)}</p>
      ${retained.map((source) => html`<div class="compact-retained-account"><${SourceAccountHeader} source=${source} /><${AccountStatusPill} rule=${rule} source=${source} /></div>`)}
    </div>`;
  }
  return html`<${LevelDecisionSummary}
    decision=${decision}
    rules=${rules}
    sources=${sources}
    policies=${policies}
  />`;
}

function AccountDelta({ decision, before, after, sources }) {
  const capability = dataDecisionCapability(decision);
  const left = before[capability],
    right = after[capability];
  const inventory = levelSourceInventory(sources, left, right);
  const ids = new Set(inventory.map(sourceId));
  // What an account shares; one that is not read at all shares nothing,
  // whether its capability is off or the account is not selected.
  const boundary = (rule, id) =>
    rule && isSourceAllowed(rule, id) ? scopePolicyIntent(sourcePolicy(rule, id)) : false;
  const changed = [...ids].filter((id) => !sameDecision(boundary(left, id), boundary(right, id)));
  return html`<div class="guided-account-deltas">
    ${changed.map((id) => {
      const source = inventory.find((item) => sourceId(item) === id);
      return html`<${AccountChange} key=${id} before=${left} after=${right} source=${source} />`;
    })}
    ${!changed.length ? html`<p>${t("access.flow.review.availabilityChanged")}</p>` : null}
  </div>`;
}

/** "Answer: Blocked / Direct: Automatic": what happens to new sources, per reading capability. */
export function newSourcesSummary(rules) {
  return ["answer", "direct"]
    .filter((capability) => rules[capability])
    .map((capability) =>
      t(
        blocksNewSources(rules[capability])
          ? "access.flow.future.blockedFor"
          : "access.flow.future.automaticFor",
        { capability: capabilityName(capability) },
      ),
    )
    .join(" / ");
}

/** "Privacy review · Everyday privacy" or "No privacy review". */
export function releaseSummary(answer, policies) {
  return answer.release.mode === "unreviewed"
    ? t("access.terms.noPrivacyReview")
    : t("access.flow.release.reviewedSummary", {
        policy: policyFamilyName(findPolicyFamily(policies, answer.release.policyFamilyId)),
      });
}

/** How the level's approvals may be decided in the agent's client, in one phrase. */
export function agentAppApprovalsSummary(answer) {
  const { cards, terminal, show } = ruleAgentAppApprovals(answer);
  if (!cards && !terminal) return t("access.flow.approvals.summary.none");
  const where = t(`access.flow.approvals.summary.${cards && terminal ? "both" : cards ? "cards" : "terminal"}`);
  return show === "link" ? t("access.flow.approvals.summary.link", { where }) : where;
}

/** "Keeps watches you approve", or "No watches". */
export function watchesSummary(answer) {
  return watchesApprovalPhrase(answer) ?? t("access.flow.watches.none");
}

export function LevelDecisionSummary({ decision, rules, sources, policies, overview = false }) {
  if (decision === "permissions") return html`<${CapabilityPills} rules=${rules} />`;
  if (decision === "future" && !rules.answer && !rules.direct)
    return html`<${NotGranted} />`;
  if (decision === "future")
    return html`<p class="compact-setting-value">${newSourcesSummary(rules)}</p>`;
  if (decision === "release") {
    if (!rules.answer) return html`<${NotGranted} />`;
    return html`<p class="compact-setting-value compact-release-summary">
      ${releaseSummary(rules.answer, policies)}
    </p>`;
  }
  if (decision === "watches") {
    if (!rules.answer) return html`<${NotGranted} />`;
    return html`<p class="compact-setting-value">${watchesSummary(rules.answer)}</p>`;
  }
  if (decision === "approvals") {
    if (!rules.answer) return html`<${NotGranted} />`;
    return html`<p class="compact-setting-value">${agentAppApprovalsSummary(rules.answer)}</p>`;
  }
  const rule = rules[dataDecisionCapability(decision)];
  if (!rule) return html`<${NotGranted} />`;
  const listed = levelSourceInventory(sources, rule).filter(
    (source) =>
      isSourceAllowed(rule, sourceId(source)) ||
      (source.available === false && rule.sources.sourceIds?.includes(sourceId(source))),
  );
  return html`<div class=${`guided-data-summary compact-source-summaries${overview ? " account-overview" : ""}`}>
    ${overview && listed.length > 0 ? html`<div class="account-columns account-headings" aria-hidden="true">
      <span>${t("filters.overview.account")}</span><span>${t("filters.overview.access")}</span>
      <span>${t("filters.overview.shared")}</span><span>${t("filters.overview.hidden")}</span>
    </div>` : null}
    ${listed.map(
      (source) =>
        html`<section class="compact-source-summary" key=${sourceId(source)}>
          <${AccountBoundary}
            overview=${overview}
            rule=${rule}
            source=${source}
            header=${html`<span class="compact-account-identity"
              ><${SourceAccountHeader} source=${source}
            /></span
            >`}
          />
        </section>`,
    )}
    ${!listed.length ? html`<p>${t("access.flow.review.noAccounts")}</p>` : null}
  </div>`;
}

/**
 * A level's decisions, one section each: every decision of a new level, or
 * the changed ones of an edit followed by the unchanged ones in brief. Each
 * section offers Change when `onChange(decision)` is given; without it the
 * review only reports.
 */
export function LevelReview({
  rules,
  initial,
  sources,
  policies,
  onChange = null,
  isNew = false,
  disabled = false,
  linked = false,
  name = null,
  offerWatches = false,
}) {
  // An edit reviews the level's name with its decisions; a new level names itself above them.
  const named = !isNew && name;
  const all = [
    ...(named ? ["name"] : []),
    ...levelDecisions([rules, initial], { offerWatches }),
  ];
  const changes = isNew
    ? all
    : [
        ...(named && name.before !== name.after ? ["name"] : []),
        ...changedLevelDecisions(initial, rules, sources),
      ];
  const unchanged = all.filter((key) => !changes.includes(key));
  const summary = (key, values, before = false) =>
    key === "name"
      ? html`<p class="compact-setting-value">${before ? name.before : name.after}</p>`
      : html`<${LevelDecisionSummary}
      decision=${key}
      rules=${values}
      sources=${sources}
      policies=${policies}
    />`;
  return html`<section class="guided-level-review compact-level-review">
    ${!isNew && !changes.length ? html`<p class="guided-empty-change">${t("access.flow.review.noChanges")}</p>` : null}
    ${changes.map(
      (key) =>
        html`<article class=${`guided-review-decision compact-review-${key}`} key=${key}>
          <header>
            <h4>${decisionTitle(key)}</h4>
            ${
              onChange
                ? html`<button
                    type="button"
                    class="btn-secondary"
                    disabled=${disabled}
                    onClick=${() => {
                      if (!disabled) onChange(key);
                    }}
                  >
                    ${t("access.flow.action.change")}
                  </button>`
                : null
            }
          </header>
          ${
            isNew
              ? key === "direct-data" && linked
                ? html`<p>${linkedDirectSummary()}</p>`
                : summary(key, rules)
              : dataDecisionCapability(key)
                ? html`<${AccountDelta}
                    decision=${key}
                    before=${initial}
                    after=${rules}
                    sources=${sources}
                  />`
                : html`<div class="guided-change-pair">
                    <section><strong>${t("access.flow.review.before")}</strong>${summary(key, initial, true)}</section>
                    <section><strong>${t("access.flow.review.after")}</strong>${summary(key, rules)}</section>
                  </div>`
          }
        </article>`,
    )}
    ${
      !isNew && unchanged.length
        ? html`<section
            class="guided-unchanged compact-unchanged-settings"
            aria-label=${t("access.flow.review.unchangedAria")}
          >
            <h4>${t("access.flow.review.unchanged")}</h4>
            <div>
              ${unchanged.map(
                (key) =>
                  html`<section>
                    <h5>${decisionTitle(key)}</h5>
                    ${
                      key === "name"
                        ? html`<p class="compact-setting-value">${name.after}</p>`
                        : html`<${LevelTopicSummary}
                            decision=${key}
                            rules=${rules}
                            sources=${sources}
                            policies=${policies}
                            linked=${linked}
                          />`
                    }
                  </section>`,
              )}
            </div>
          </section>`
        : null
    }
  </section>`;
}
