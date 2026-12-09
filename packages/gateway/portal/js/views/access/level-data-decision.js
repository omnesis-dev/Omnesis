// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState } from "preact/hooks";
import { t } from "../../lib/i18n.js";
import { formatNumber } from "../../lib/locale-format.js";
import { SourceAccountHeader } from "../../components/source-account-header.js";
import { SourceFilterReadinessSummary } from "../../components/source-filter-fields.js";
import { SourceFilterEditor } from "../../components/source-filter-editor.js";
import { sourcePolicy, setSourcePolicy } from "../../components/source-filter-state.js";
import { sourceAccountOf } from "../../lib/source-id.js";
import {
  capabilityName,
  isSourceAllowed,
  sourceId,
  sourceLabel,
  setSourceAllowed,
  sourceBoundaryBlocksSavedFilter,
  savedFilterSourceMessage,
} from "../../components/grant-builder-state.js";
import { levelSourceInventory } from "./level-flow-state.js";
import { AccountStatusPill } from "./level-review.js";

/**
 * The accounts one capability reads, each with its checkbox, its status and
 * the Change that opens its filter. The level editor and the approval sheet
 * both render this list.
 */
export function LevelDataDecision({
  capability,
  rule,
  sources,
  enabled,
  disabled,
  accessLevel,
  onChange,
}) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(null);
  const all = levelSourceInventory(sources, rule);
  const visible = all.filter((source) =>
    `${sourceLabel(source)} ${sourceAccountOf(sourceId(source))}`
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  );
  const blocked = (candidate) => sourceBoundaryBlocksSavedFilter(candidate, enabled);
  // Bulk actions reach the accounts the search shows and leave the rest as chosen.
  const setVisible = (allowed) =>
    visible.reduce(
      (next, source) =>
        isSourceAllowed(next, sourceId(source)) === allowed
          ? next
          : setSourceAllowed(next, sourceId(source), allowed),
      rule,
    );
  const updatePolicy = (source, policy) => {
    onChange(setSourcePolicy(rule, sourceId(source), policy));
    setEditing(null);
  };
  return html`<section
    class="guided-data-decision"
    aria-label=${t("access.flow.data.selectionAria", { capability: capabilityName(capability) })}
  >
    ${
      all.length
        ? html`<label class="guided-source-search"
              >${t("access.flow.data.find")}<input
                type="search"
                value=${query}
                onInput=${(event) => setQuery(event.currentTarget.value)}
                placeholder=${t("access.grant.searchSources")}
            /></label>
            <div class="guided-source-tools">
              <span
                >${t("access.flow.data.allowedCount", {
                  allowed: formatNumber(
                    all.filter((source) => isSourceAllowed(rule, sourceId(source))).length,
                  ),
                  total: formatNumber(all.length),
                })}</span
              ><button
                type="button"
                class="btn-secondary"
                disabled=${disabled || blocked(setVisible(true))}
                onClick=${() => onChange(setVisible(true))}
              >
                ${t("access.grant.allowAll")}</button
              ><button
                type="button"
                class="btn-secondary"
                disabled=${disabled || blocked(setVisible(false))}
                onClick=${() => onChange(setVisible(false))}
              >
                ${t("access.grant.blockAll")}
              </button>
            </div>`
        : null
    }
    <div class="guided-source-list">
      ${visible.map((source) => {
        const id = sourceId(source),
          allowed = isSourceAllowed(rule, id),
          policy = sourcePolicy(rule, id);
        const candidate = setSourceAllowed(rule, id, !allowed);
        const locked = blocked(candidate);
        return html`<article class=${`guided-source-row${allowed ? " is-selected" : ""}`} key=${id}>
          <label class="guided-source-select"
            ><input
              type="checkbox"
              checked=${allowed}
              disabled=${disabled || locked}
              aria-label=${sourceAccountOf(id)
                ? t("access.flow.data.shareAccountAria", { source: sourceLabel(source), account: sourceAccountOf(id) })
                : t("access.flow.data.shareSourceAria", { source: sourceLabel(source) })}
              onChange=${() => onChange(candidate)}
            /><${SourceAccountHeader}
              source=${source}
            /></label
          >
          <div class="guided-source-boundary">
            <${AccountStatusPill}
              rule=${rule}
              source=${source}
            />${(allowed && enabled && source.filterable) || policy ? html`<button type="button" class="btn-secondary" disabled=${disabled} aria-label=${t(enabled ? "access.flow.data.changeContentAria" : "access.flow.data.viewContentAria", { source: sourceLabel(source) })} onClick=${() => setEditing(source)}>${enabled ? t("access.flow.action.change") : t("access.flow.data.view")}</button>` : null}
          </div>
          ${allowed && enabled && source.filterable ? html`<${SourceFilterReadinessSummary} sourceId=${id} />` : null}
          ${locked ? html`<p class="source-filter-notice">${savedFilterSourceMessage()}</p>` : null}
        </article>`;
      })}
    </div>
    ${!all.length ? html`<p>${t("access.flow.data.noAccounts")}</p>` : !visible.length ? html`<p>${t("access.flow.data.noMatch")}</p>` : null}
    ${editing ? html`<${SourceFilterEditor} key=${`${sourceId(editing)}:${capability}`} source=${editing} capability=${capability} accessLevel=${accessLevel} savedPolicy=${sourcePolicy(rule, sourceId(editing))} enabled=${enabled && !disabled} onClose=${() => setEditing(null)} onApply=${(policy) => updatePolicy(editing, policy)} onRemove=${() => updatePolicy(editing, null)} />` : null}
  </section>`;
}
