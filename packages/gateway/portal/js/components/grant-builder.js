// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { sourceIcon } from "../lib/format.js";
import {
  answerReadsEverySource,
  copyRuleSources,
  defaultPolicyFamilyId,
  isSourceAllowed,
  keepsWatches,
  ruleWatches,
  watchesApprovalPhrase,
  NO_CAPABILITY_MESSAGE,
  newGrantRule,
  policyFamilyId,
  policyFamilyName,
  rulesShareSources,
  setAllSourcesAllowed,
  setFutureSourcesAllowed,
  setSourceAllowed,
  sourceBoundaryError,
  sourceId,
  sourceLabel,
  sourceScopeName,
  releaseError,
  validateGrantRules,
  watchesError,
  WATCHES_NEED_ANSWER_MESSAGE,
  withWatches,
} from "./grant-builder-state.js";

function capabilityName(capability) {
  switch (capability) {
    case "direct": return t("access.grant.capDirect");
    case "notes": return t("access.grant.capNotes");
    default: return t("access.grant.capAnswer");
  }
}

/**
 * One capability, as the pill the Access table uses.
 *
 * The same capability must look the same wherever it is named — a review that
 * invents its own labels makes the owner check twice that the thing they are
 * about to approve is the thing the list will show them afterwards.
 *
 * `off` renders the withheld state: the word kept in place and gone faint.
 * `watches` marks an Answer that also lets its connections keep watches.
 */
export function CapabilityBadge({ capability, off = false, unreviewed = false, watches = false }) {
  return html`<span
    class=${`access-badge access-badge-${capability}${off ? " is-off" : ""}${unreviewed ? " is-unreviewed" : ""}`}
  >${capabilityName(capability)}${watches && !off ? t("access.grant.badgeWatches") : ""}<span class="sr-only"
    >${off ? t("access.grant.srNotGranted") : t("access.grant.srGranted")}${unreviewed ? t("access.grant.srUnreviewed") : ""}${watches && !off ? t("access.grant.srKeepsWatches") : ""}</span
  ></span>`;
}

/**
 * The three capabilities a connection can hold, always rendered, always in
 * this order.
 *
 * A granted capability is a lit badge and a withheld one is the same word gone
 * faint, so a capability's position never moves: scanning one column down the
 * Access table answers "which of these can read raw records", which chips
 * packed left-to-right cannot, and the review of an approval shows exactly the
 * row the table will show afterwards. An Answer released without review turns
 * its own badge amber — a state the owner chose, in the warning colour rather
 * than the danger one, which is kept for Direct.
 *
 * An Answer that lets its connections keep watches says so inside its own
 * badge, since watches are an option on Answer rather than a capability.
 *
 * `live` is false for a row whose access has ended; the triad then fades as
 * one.
 */
export function CapabilityTriad({ rules, live = true }) {
  return html`<div class=${`access-triad${live ? "" : " is-inactive"}`}>
    ${["answer", "direct", "notes"].map((capability) => {
      const held = Boolean(rules[capability]);
      const unreviewed = capability === "answer" && held && rules.answer.release.mode === "unreviewed";
      const watches = capability === "answer" && held && keepsWatches(rules);
      return html`<span
        key=${capability}
        title=${unreviewed ? t("access.grant.unreviewedTooltip") : undefined}
      ><${CapabilityBadge} capability=${capability} off=${!held} unreviewed=${unreviewed} watches=${watches} /></span>`;
    })}
  </div>`;
}

function sourceInstanceIcon(source, id) {
  const icon = source.icon;
  const safeIcon = typeof icon === "string" && (
    /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(icon)
    || /^\/(?![\\/])/.test(icon)
  );
  return safeIcon ? html`<img src=${icon} alt="" />` : sourceIcon(id, { size: 20 });
}

export function SourceBoundary({ capability, label, rule, sources, disabled, onChange, idPrefix }) {
  const [query, setQuery] = useState("");
  const ids = sources.map(sourceId).filter(Boolean);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleSources = normalizedQuery
    ? sources.filter((source) => `${sourceLabel(source)} ${sourceId(source)}`.toLocaleLowerCase().includes(normalizedQuery))
    : sources;
  const futureAllowed = rule.sources.mode !== "allowlist";
  const allowed = ids.filter((id) => isSourceAllowed(rule, id)).length;
  const title = label ?? t("access.grant.capabilitySourcesTitle", { capability: capabilityName(capability) });
  const error = sourceBoundaryError(rule, sourceScopeName(capability), sources);

  return html`<fieldset class="grant-builder-boundary" disabled=${disabled}>
    <legend>${title}</legend>
    <p class="grant-builder-guidance">${t("access.grant.boundaryGuidance")}</p>
    ${sources.length === 0
      ? html`<p class="grant-builder-empty">${t("access.grant.noConnectedSources")}</p>`
      : html`
        <div class="grant-builder-source-tools">
          <label class="grant-builder-search">
            <span class="sr-only">${t("access.grant.searchSources")}</span>
            <input type="search" placeholder=${t("access.grant.searchSources")} value=${query} onInput=${(event) => setQuery(event.currentTarget.value)} />
          </label>
          <span>${t("access.grant.allowedCount", { allowed, total: ids.length })}</span>
          <div class="grant-builder-bulk" aria-label=${t("access.grant.sourceShortcutsAria", { capability })}>
            <button type="button" class="btn-tiny" onClick=${() => onChange(setAllSourcesAllowed(rule, ids, true))}>${t("access.grant.allowAll")}</button>
            <button type="button" class="btn-tiny" onClick=${() => onChange(setAllSourcesAllowed(rule, ids, false))}>${t("access.grant.blockAll")}</button>
          </div>
        </div>
        <div class="grant-builder-sources" aria-label=${t("access.grant.sourceSelectionAria", { capability })}>
          ${visibleSources.map((source, index) => {
            const id = sourceId(source);
            const isAllowed = isSourceAllowed(rule, id);
            const status = source.available === false ? t("access.grant.statusRetained") : isAllowed ? t("access.grant.statusAllowed") : t("access.grant.statusBlocked");
            const inputId = `${idPrefix}-${capability}-source-${index}`;
            return html`<label class="grant-builder-source" for=${inputId} key=${id}>
              <input id=${inputId} type="checkbox" checked=${isAllowed} disabled=${disabled}
                onChange=${(event) => onChange(setSourceAllowed(rule, id, event.currentTarget.checked))} />
              <span class="grant-builder-source-icon" aria-hidden="true">${sourceInstanceIcon(source, id)}</span>
              <span><strong>${sourceLabel(source)}</strong><code>${id}</code>${source.available === false && html`<small>${t("access.grant.unavailableRetained")}</small>`}</span>
              <small>${status}</small>
            </label>`;
          })}
          ${visibleSources.length === 0 && html`<p class="grant-builder-empty">${t("access.grant.noMatchingSources")}</p>`}
        </div>
      `}
    ${error && html`<p class="access-field-error grant-builder-boundary-error" role="alert">${error}</p>`}
    <fieldset class="grant-builder-future" disabled=${disabled}>
      <legend>${t("access.grant.whenNewSourceLegend")}</legend>
      <label>
        <input type="radio" name=${`${idPrefix}-${capability}-future`} checked=${!futureAllowed}
          onChange=${() => onChange(setFutureSourcesAllowed(rule, false, ids))} />
        <span><strong>${t("access.grant.keepBlocked")}</strong></span>
      </label>
      <label class=${futureAllowed ? "grant-builder-future-risk" : ""}>
        <input type="radio" name=${`${idPrefix}-${capability}-future`} checked=${futureAllowed}
          onChange=${() => onChange(setFutureSourcesAllowed(rule, true, ids))} />
        <span><strong>${t("access.grant.allowAuto")}</strong></span>
      </label>
    </fieldset>
  </fieldset>`;
}

export function AnswerRelease({ rule, policies, disabled, onChange, idPrefix }) {
  const selected = rule.release.mode === "reviewed" ? rule.release.policyFamilyId : "";
  return html`<fieldset class="grant-builder-release" disabled=${disabled}>
    <legend>${t("access.grant.privacyForAnswer")}</legend>
    <div class="grant-builder-release-choice grant-builder-release-reviewed">
      <label for=${`${idPrefix}-reviewed`}>
        <input id=${`${idPrefix}-reviewed`} name=${`${idPrefix}-release`} type="radio"
          checked=${rule.release.mode === "reviewed"}
          onChange=${() => onChange({
            ...rule,
            release: { mode: "reviewed", policyFamilyId: selected || defaultPolicyFamilyId(policies) },
          })} />
        <strong>${t("access.grant.reviewWithPolicy")}</strong>
      </label>
      ${rule.release.mode === "reviewed" && html`<select aria-label=${t("access.grant.answerPolicyAria")} value=${selected}
        onChange=${(event) => onChange({
          ...rule,
          release: { mode: "reviewed", policyFamilyId: event.currentTarget.value },
        })}>
        <option value="">${t("access.grant.choosePolicy")}</option>
        ${policies.map((policy) => html`<option value=${policyFamilyId(policy)}>${policyFamilyName(policy)}</option>`)}
      </select>`}
    </div>
    <label class="grant-builder-release-choice grant-builder-risk" for=${`${idPrefix}-unreviewed`}>
      <input id=${`${idPrefix}-unreviewed`} name=${`${idPrefix}-release`} type="radio"
        checked=${rule.release.mode === "unreviewed"}
        onChange=${() => onChange({ ...rule, release: { mode: "unreviewed" } })} />
      <span><strong>${t("access.grant.releaseAuto")}</strong><small>${t("access.grant.releaseAutoRisk")}</small></span>
    </label>
  </fieldset>`;
}

/**
 * Whether Answer's connections may keep watches: ask Omnesis to tell them when
 * something happens. Turned on, each watch an agent creates is decided by the
 * privacy policy, or brought to the owner when they ask to approve every one
 * themselves. Offered only where `offerWatches` says the gateway has Omnesis
 * Lab's Watches on, and kept wherever watches are already on so they can be
 * turned off. Watches need Answer over every source, so the box is disabled,
 * with the reason, while Answer is narrower.
 */
export function AnswerWatches({ rule, everySource, disabled, onChange, idPrefix }) {
  const on = keepsWatches({ answer: rule });
  const mode = ruleWatches(rule);
  const blocked = !everySource && !on;
  const helpId = `${idPrefix}-watches-help`;
  return html`<fieldset class="grant-builder-watches" disabled=${disabled}>
    <legend>${t("access.grant.watchesLegend")}</legend>
    <label class="grant-builder-release-choice" for=${`${idPrefix}-watches`}>
      <input id=${`${idPrefix}-watches`} type="checkbox" checked=${on} disabled=${blocked}
        aria-describedby=${helpId}
        onChange=${(event) => onChange(withWatches(rule, event.currentTarget.checked ? "policy" : "off"))} />
      <span><strong>${t("access.grant.letAgentsKeepWatches")}</strong><small id=${helpId}>${blocked
        ? t("access.grant.watchesBlockedHelp", { prefix: WATCHES_NEED_ANSWER_MESSAGE })
        : t("access.grant.watchesHelp")}</small></span>
    </label>
    ${on && html`<div class="grant-builder-watch-approval" role="radiogroup" aria-label=${t("access.grant.whoApprovesWatch")}>
      <label>
        <input type="radio" name=${`${idPrefix}-watch-approval`} checked=${mode === "policy"}
          onChange=${() => onChange(withWatches(rule, "policy"))} />
        <span><strong>${t("access.grant.followPrivacyPolicy")}</strong><small>${t("access.grant.followPrivacyPolicyHelp")}</small></span>
      </label>
      <label>
        <input type="radio" name=${`${idPrefix}-watch-approval`} checked=${mode === "ask"}
          onChange=${() => onChange(withWatches(rule, "ask"))} />
        <span><strong>${t("access.grant.askEveryWatch")}</strong><small>${t("access.grant.askEveryWatchHelp")}</small></span>
      </label>
    </div>`}
  </fieldset>`;
}

/**
 * Turn one capability on or off.
 *
 * Answer and Direct read the same corpus, so switching one on while the other
 * is already configured inherits its source selection rather than starting
 * from an empty allowlist the owner would have to fill in again.
 */
function withCapability(value, capability, enabled, fallbackPolicy) {
  if (!enabled) {
    const next = { ...value };
    delete next[capability];
    return next;
  }
  if (value[capability]) return value;
  if (capability === "direct" && value.answer) {
    return { ...value, direct: copyRuleSources(newGrantRule("direct"), value.answer) };
  }
  if (capability === "answer" && value.direct) {
    return { ...value, answer: copyRuleSources(newGrantRule("answer", fallbackPolicy), value.direct) };
  }
  return { ...value, [capability]: newGrantRule(capability, fallbackPolicy) };
}

/**
 * The capabilities a connection may hold. Each is independent: a connection
 * can answer, read directly, save notes, or any combination, and at least one
 * is required before the rest of the profile means anything.
 */
// `hideLegend` is for a caller whose own section heading already asks the
// question — the wizards. The legend still labels the fieldset for assistive
// technology; only its on-screen duplicate goes away.
export function CapabilityPicker({ value, onChange, policies = [], disabled = false, requiresAnswer = false, hideLegend = false, idPrefix = "capability" }) {
  const fallbackPolicy = defaultPolicyFamilyId(policies);
  // What a capability held when it was switched off, so switching it back on
  // restores the boundary the owner had chosen rather than inheriting the
  // other capability's.
  const removed = useRef({});
  const capabilities = [
    {
      id: "answer",
      label: t("access.grant.capAnswer"),
      detail: t("access.grant.capAnswerDetail"),
      locked: requiresAnswer,
    },
    {
      id: "direct",
      label: t("access.grant.capDirect"),
      detail: t("access.grant.capDirectDetail"),
      // Sits inside the card's own description and turns red once the card is
      // chosen, so the consequence is loudest exactly when it applies.
      warning: t("access.grant.capDirectWarning"),
      risk: true,
    },
    {
      id: "notes",
      label: t("access.grant.capNotes"),
      detail: t("access.grant.capNotesDetail"),
    },
  ];
  const chosen = capabilities.some((capability) => value[capability.id] || capability.locked);
  const requiredNoteId = `${idPrefix}-answer-required`;
  const emptyId = `${idPrefix}-no-capability`;
  return html`<fieldset
    class="access-capability-presets"
    disabled=${disabled}
    aria-describedby=${chosen ? undefined : emptyId}
  >
    <legend class=${hideLegend ? "sr-only" : undefined}>${t("access.grant.capabilitiesLegend")}</legend>
    ${capabilities.map((capability) => html`<label class=${`access-capability-preset${capability.risk ? " is-risk" : ""}`} key=${capability.id}>
      <input
        type="checkbox"
        checked=${Boolean(value[capability.id]) || Boolean(capability.locked)}
        aria-disabled=${capability.locked ? "true" : undefined}
        aria-describedby=${capability.locked ? requiredNoteId : undefined}
        onChange=${(event) => {
          if (capability.locked) return;
          const enabled = event.currentTarget.checked;
          if (!enabled) removed.current[capability.id] = value[capability.id];
          const restored = enabled ? removed.current[capability.id] : null;
          onChange(
            restored
              ? { ...value, [capability.id]: restored }
              : withCapability(value, capability.id, enabled, fallbackPolicy),
          );
        }}
      />
      <span><strong>${capability.label}</strong><small>${capability.detail}${capability.warning && html` <b class="access-capability-warning">${capability.warning}</b>`}</small></span>
    </label>`)}
    ${requiresAnswer && html`<p class="access-required-note" id=${requiredNoteId}>${t("access.grant.answerRequiredNote")}</p>`}
    ${!chosen && html`<p class="access-field-error" id=${emptyId} role="alert">${NO_CAPABILITY_MESSAGE}</p>`}
  </fieldset>`;
}

export function GrantDataPrivacy({ value, onChange, sources = [], policies = [], disabled = false, offerWatches = false, linkSources = true, onLinkSources = () => {}, idPrefix = "grant-data" }) {
  // Watches stay on offer once shown, so turning them off on a gateway whose
  // Lab feature has since gone off does not make the box vanish under the cursor.
  const watchesShown = useRef(false);
  if (value.answer && (offerWatches || keepsWatches(value))) watchesShown.current = true;
  const both = Boolean(value.answer && value.direct);
  const updateRule = (capability) => (rule) => onChange({ ...value, [capability]: rule });
  const updateShared = (rule) => onChange({
    ...value,
    answer: copyRuleSources(value.answer, rule),
    direct: copyRuleSources(value.direct, rule),
  });
  const sharedRule = value.answer ?? value.direct;
  return html`<div class="grant-data-privacy">
    ${both && html`<fieldset class="grant-builder-link-sources" disabled=${disabled}>
      <legend>${t("access.grant.sourcesForBothLegend")}</legend>
      <label>
        <input type="radio" name=${`${idPrefix}-link-sources`} checked=${linkSources}
          onChange=${() => {
            // Re-linking adopts Answer's boundary for Direct, so the one list
            // shown next is the one both capabilities will actually use.
            onChange({ ...value, direct: copyRuleSources(value.direct, value.answer) });
            onLinkSources(true);
          }} />
        <span><strong>${t("access.grant.sameSourcesTitle")}</strong><small>${t("access.grant.sameSourcesHelp")}</small></span>
      </label>
      <label>
        <input type="radio" name=${`${idPrefix}-link-sources`} checked=${!linkSources}
          onChange=${() => onLinkSources(false)} />
        <span><strong>${t("access.grant.differentSourcesTitle")}</strong><small>${t("access.grant.differentSourcesHelp")}</small></span>
      </label>
    </fieldset>`}
    ${both && linkSources
      ? html`<${SourceBoundary} capability="shared" label=${t("access.grant.sharedSourcesLabel")}
          rule=${sharedRule} sources=${sources} disabled=${disabled} onChange=${updateShared} idPrefix=${idPrefix} />`
      : ["answer", "direct"].map((capability) => value[capability] && html`<${SourceBoundary} key=${capability}
          capability=${capability} rule=${value[capability]} sources=${sources} disabled=${disabled}
          onChange=${updateRule(capability)} idPrefix=${idPrefix} />`)}
    ${value.answer && html`<${AnswerRelease} rule=${value.answer} policies=${policies} disabled=${disabled}
      onChange=${updateRule("answer")} idPrefix=${idPrefix} />`}
    ${value.answer && watchesShown.current && html`<${AnswerWatches} rule=${value.answer}
      everySource=${answerReadsEverySource(value)} disabled=${disabled}
      onChange=${updateRule("answer")} idPrefix=${idPrefix} />`}
  </div>`;
}

function accessDescription(rule, sources, policies) {
  const connected = sources.filter((source) => source.available !== false);
  const allowed = connected.filter((source) => isSourceAllowed(rule, sourceId(source)));
  const future = rule.sources.mode === "allowlist" ? t("access.grant.futureBlocked") : t("access.grant.futureAllowed");
  const privacy = rule.capability === "answer"
    ? rule.release.mode === "reviewed"
      ? t("access.grant.reviewedWith", { name: policyFamilyName(policies.find((candidate) => policyFamilyId(candidate) === rule.release.policyFamilyId) ?? {}) })
      : t("access.grant.noPrivacyReview")
    : t("access.grant.noPrivacyReviewRaw");
  return {
    allowed,
    total: connected.length,
    future,
    privacy,
    privacyRisk: rule.capability === "answer" && rule.release.mode === "unreviewed",
  };
}

export function EffectiveAccessSummary({ rules, sources, policies, heading }) {
  const resolvedHeading = heading ?? t("access.grant.effectiveAccessHeading");
  return html`<section class="grant-builder-summary" aria-label=${resolvedHeading}>
    <strong>${resolvedHeading}</strong>
    ${["answer", "direct"].flatMap((capability) => {
      const rule = rules[capability];
      if (!rule) return [];
      const detail = accessDescription(rule, sources, policies);
      return [html`<div class=${`grant-review-row${capability === "direct" ? " is-risk" : ""}`} key=${capability}>
        <${CapabilityBadge} capability=${capability} unreviewed=${detail.privacyRisk} />
        <span>${detail.total === 1 ? t("access.grant.connectedSourcesOne", { allowed: detail.allowed.length, total: detail.total }) : t("access.grant.connectedSourcesMany", { allowed: detail.allowed.length, total: detail.total })} <span class=${detail.privacyRisk ? "grant-review-risk" : undefined}>${detail.privacy}</span></span>
        <small>${detail.future}</small>
        ${capability === "answer" && keepsWatches(rules)
          ? html`<small class="grant-review-watches">${watchesApprovalPhrase(rules.answer)}.</small>`
          : null}
      </div>`];
    })}
    ${rules.notes && html`<div class="grant-review-row"><${CapabilityBadge} capability="notes" /><span>${t("access.grant.notesSummaryTitle")}</span><small>${t("access.grant.notesSummarySub")}</small></div>`}
  </section>`;
}

export function GrantBuilder({ value, onChange, sources = [], policies = [], disabled = false, requiresAnswer = false, offerWatches = false, idPrefix = "grant-builder" }) {
  const [linkSources, setLinkSources] = useState(rulesShareSources(value));
  const error = validateGrantRules(value, sources);
  return html`<div class="grant-builder" data-valid=${error ? "false" : "true"}>
    <${CapabilityPicker} value=${value} onChange=${onChange} policies=${policies} disabled=${disabled}
      requiresAnswer=${requiresAnswer} />
    <${GrantDataPrivacy} value=${value} onChange=${onChange} sources=${sources} policies=${policies}
      disabled=${disabled} offerWatches=${offerWatches} linkSources=${linkSources}
      onLinkSources=${setLinkSources} idPrefix=${idPrefix} />
    <${EffectiveAccessSummary} rules=${value} sources=${sources} policies=${policies} />
    ${watchesError(value) && html`<p class="access-field-error" role="alert">${watchesError(value)}</p>`}
    ${releaseError(value) && html`<p class="access-field-error" role="alert">${releaseError(value)}</p>`}
  </div>`;
}

export { newGrantRule };
