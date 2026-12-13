// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect } from "preact/hooks";
import { t } from "../../lib/i18n.js";
import {
  LevelDecision,
  useDecisionStep,
  useLevelDecisionMemory,
  useNewLevelWalk,
} from "./level-decisions.js";
import {
  LevelDecisionSummary,
  LevelReview,
  decisionTitle,
  dataSelectionLabel,
  linkedDirectSummary,
} from "./level-review.js";
import {
  dataDecisionCapability,
  directFollowsAnswer,
  levelDecisions,
} from "./level-flow-state.js";

/** The pages that are not a single decision. */
const PAGES = new Set(["name", "review", "overview", "changes"]);

/** The heading of a page that is not a single decision; undefined for a decision. */
function pageTitle(step) {
  return PAGES.has(step) ? t(`access.flow.page.${step}`) : undefined;
}

/** The caption above the page: where in creating or editing a level the owner is. */
function progressLabel(isNew, current, correcting) {
  if (isNew)
    return current === "review"
      ? t("access.flow.progress.finalReview")
      : correcting
        ? t("access.flow.progress.updateDecision")
        : t("access.flow.progress.create");
  if (current === "overview") return t("access.flow.progress.edit");
  if (current === "changes") return t("access.flow.progress.finalReview");
  return t("access.flow.progress.editDecision");
}

/**
 * An access level's own page: a new level walks its decisions to a final
 * review; an existing one opens on an overview, where each decision is changed
 * on its own and the changes are reviewed before saving.
 */
export function LevelFlow({
  step,
  onStep,
  rules,
  initial,
  onRules,
  sources,
  policies,
  sourceFiltersEnabled,
  accessLevel,
  isNew,
  linkDirect,
  onLinkDirect,
  disabled,
  isLocked,
  review,
  finalAction,
  leadAction,
  error = "",
  recovery = null,
  impact = null,
  name = null,
  unchanged = false,
  offerWatches = false,
}) {
  const memory = useLevelDecisionMemory();
  const walk = useNewLevelWalk({ step, onStep, rules, linkDirect, offerWatches });
  const current = isNew ? walk.current : step;
  const page = pageTitle(current);
  const { attempted, headingRef: heading, alertRef: alert, pass } = useDecisionStep(current);
  useEffect(() => {
    if (error) alert.current?.focus?.();
  }, [error]);
  const locked = () => disabled || isLocked?.() === true;
  const move = (next) => {
    if (locked()) return;
    onStep(next);
  };
  const changeFromReview = (target) => {
    if (locked()) return;
    if (isNew) walk.change(target);
    else onStep(target);
  };
  const next = () => {
    if (current === "name") {
      if (!locked() && name?.valid) onStep("overview");
      return;
    }
    if (locked() || !pass(rules, sources)) return;
    if (isNew) walk.advance();
    else onStep(current === "overview" ? "changes" : "overview");
  };
  const back = () => {
    if (locked()) return;
    if (isNew) walk.retreat();
    else onStep("overview");
  };
  const linked = directFollowsAnswer(rules, linkDirect);
  const notice = error
    ? html`<div class="access-error guided-task-error" role="alert" tabindex="-1" ref=${alert}>${error}${recovery}</div>`
    : null;
  // On a page of its own the notice leads, above the caption, so it is read first.
  return html`<section class="guided-level-flow">
    ${page ? notice : null}
    <div class="guided-progress" aria-label=${t("access.flow.progress.label")}>
      ${progressLabel(isNew, current, walk.correcting)}
    </div>
    ${
      !page
        ? html`<${LevelDecision}
            step=${current}
            rules=${rules}
            onRules=${onRules}
            sources=${sources}
            policies=${policies}
            sourceFiltersEnabled=${sourceFiltersEnabled}
            accessLevel=${accessLevel}
            isNew=${isNew}
            linkDirect=${linkDirect}
            onLinkDirect=${onLinkDirect}
            disabled=${disabled}
            isLocked=${isLocked}
            memory=${memory}
            attempted=${attempted}
            notice=${notice}
            headingRef=${heading}
            alertRef=${alert}
            onOpenDecision=${(key) => (isNew ? walk.open(key) : move(key))}
          />`
        : html`<header class="guided-question">
              <h3 ref=${heading} tabindex="-1">${page}</h3>
            </header>
            <div class="guided-decision-body">
      ${current === "name" ? name?.field : null}
      ${
        current === "overview"
          ? html`<div class="guided-edit-overview">
              ${
                name
                  ? html`<section class="guided-overview-decision is-setting">
                      <header>
                        <h4>${decisionTitle("name")}</h4>
                        <span class="guided-overview-actions"
                          ><button
                            type="button"
                            class="btn-secondary"
                            disabled=${disabled}
                            onClick=${() => move("name")}
                          >
                            ${t("access.flow.action.change")}
                          </button></span
                        >
                      </header>
                      <div class="guided-overview-value">
                        <p class="compact-setting-value">${name.value}</p>
                      </div>
                    </section>`
                  : null
              }
              ${levelDecisions([rules], { offerWatches }).map((key) => {
                const data = dataDecisionCapability(key);
                const follows = key === "direct-data" && linked;
                return html`<section
                  class=${`guided-overview-decision ${data ? "is-data" : "is-setting"}`}
                >
                  <header>
                    <h4>${decisionTitle(key)}</h4>
                    ${data ? html`<p class="compact-topic-count">${follows ? linkedDirectSummary() : dataSelectionLabel(rules[data], sources)}</p>` : null}
                    <span class="guided-overview-actions"
                      ><button
                        type="button"
                        class="btn-secondary"
                        disabled=${disabled}
                        onClick=${() => move(key)}
                      >
                        ${t("access.flow.action.change")}
                      </button></span
                    >
                  </header>
                  ${
                    follows
                      ? null
                      : html`<div class="guided-overview-value">
                          <${LevelDecisionSummary}
                            overview
                            decision=${key}
                            rules=${rules}
                            sources=${sources}
                            policies=${policies}
                          />
                        </div>`
                  }
                </section>`;
              })}
            </div>`
          : null
      }
      ${current === "review" || current === "changes" ? html`${review}<${LevelReview} rules=${rules} initial=${initial ?? rules} sources=${sources} policies=${policies} isNew=${isNew} linked=${linked} disabled=${disabled} onChange=${changeFromReview} name=${name ? { before: name.initial, after: name.value } : null} offerWatches=${offerWatches} />${impact}` : null}
            </div>`
    }
    <footer class="guided-task-footer">
      <div>${leadAction}</div>
      <span
        >${(isNew && walk.position > 0) || (!isNew && current === "changes") ? html`<button type="button" class="btn-secondary" disabled=${disabled} onClick=${back}>${t("access.flow.action.back")}</button>` : null}${current === "review" || current === "changes" ? finalAction : html`<button type="button" class="btn-primary" disabled=${disabled || (!isNew && current === "overview" && unchanged) || (current === "name" && !name?.valid)} onClick=${next}>${!isNew && current === "overview" ? t("access.flow.action.reviewChanges") : !isNew ? t("access.flow.action.done") : t("access.flow.action.continue")}</button>`}</span
      >
    </footer>
  </section>`;
}
