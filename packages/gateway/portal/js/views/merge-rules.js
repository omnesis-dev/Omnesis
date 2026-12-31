// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useState, useEffect } from "preact/hooks";
import { listMergeRuleGroups, deleteMergeRule, deleteMergeRuleGroup } from "../api.js";
import { MergeTechnicalDetails } from "../components/merge-technical-details.js";
import { timeAgo } from "../lib/format.js";
import { renderAvatar, renderSourceStripFromIds } from "../lib/person-card.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { LoadMore } from "../components/load-more.js";
import { PageState } from "../components/page-state.js";
import { useCursorPage } from "../lib/use-cursor-page.js";

/**
 * Merge rules — applied-merge audit, as a grid of collapsible cards (two
 * columns on the desktop portal; the iOS / Android apps stack the same cards in
 * one column).
 *
 * Each card is a *merged identity* (the surviving canonical person): its header
 * shows the canonical name in the accent colour with the canonical alias right
 * underneath, the "N rules" count, and the latest merge time at the top-right.
 * Expanding it reveals the absorbed identities — each one the rule alias (mono)
 * stacked over that identity's name, aligned beside the ↳ arrow, with its
 * source icons at the right.
 *
 * Portal-only affordances layered on top of the shared layout:
 *   - the trigger (user / system) lives in the top All / User / System filter,
 *     not a per-card badge;
 *   - an "Undo merge" button surfaces over the timestamp on card hover;
 *   - a selection check fades in on hover for cross-card bulk undo.
 */

export function MergeRulesView() {
  const [query, setQuery] = useState("");
  const [requestedQuery, setRequestedQuery] = useState("");
  const [triggerFilter, setTriggerFilter] = useState("all"); // all | user | system
  const [collapsed, setCollapsed] = useState(() => new Set()); // identity keys collapsed
  const [selected, setSelected] = useState(() => new Set()); // identity keys selected
  const [confirmUndo, setConfirmUndo] = useState(null); // { keys: string[], label } | null
  const [undoError, setUndoError] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => setRequestedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const page = useCursorPage({
    resetKey: `${triggerFilter}:${requestedQuery}`,
    pageSize: 25,
    loadPage: ({ limit, cursor }) =>
      listMergeRuleGroups({
        limit,
        cursor,
        q: requestedQuery || undefined,
        kind: triggerFilter === "all" ? undefined : triggerFilter,
      }),
    itemKey: (group) => group.key,
  });
  const identities = page.items;
  const loadedRuleCount = identities.reduce(
    (count, identity) => count + (identity.sources?.length ?? 0),
    0,
  );
  useEffect(() => {
    setSelected(new Set());
    setCollapsed(new Set());
  }, [triggerFilter, requestedQuery]);

  function toggleCollapse(key) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelect(key) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const allSelected = identities.length > 0 && identities.every((g) => selected.has(g.key));
  function toggleSelectAll() {
    setSelected(() => (allSelected ? new Set() : new Set(identities.map((g) => g.key))));
  }

  // Collect the rule + group ids backing a set of identity keys, so undo
  // deletes whole cluster batches in one call and singletons individually.
  function undoTargets(keys) {
    const keySet = new Set(keys);
    const groupIds = new Set();
    const ruleIds = new Set();
    for (const g of identities) {
      if (!keySet.has(g.key)) continue;
      for (const s of g.sources) {
        if (s.groupId) groupIds.add(s.groupId);
        else ruleIds.add(s.ruleId);
      }
    }
    return { groupIds: [...groupIds], ruleIds: [...ruleIds] };
  }

  async function performUndo() {
    const target = confirmUndo;
    setConfirmUndo(null);
    if (!target) return;
    const { groupIds, ruleIds } = undoTargets(target.keys);
    try {
      await Promise.all([
        ...groupIds.map((gid) => deleteMergeRuleGroup(gid)),
        ...ruleIds.map((rid) => deleteMergeRule(rid)),
      ]);
      setUndoError(null);
      setSelected(new Set());
      await page.reload();
    } catch (err) {
      setUndoError(t("content.mergeRules.undoFailed", { error: err.message }));
    }
  }

  function askUndo(keys) {
    const n = keys.length;
    const label = n === 1
      ? t("content.mergeRules.undoOneBody")
      : t("content.mergeRules.undoManyBody", { count: n });
    setConfirmUndo({ keys, label });
  }

  const seg = (val, label) => html`
    <button class=${triggerFilter === val ? "active" : ""} onClick=${() => setTriggerFilter(val)}>${label}</button>
  `;

  function renderIdentity(g) {
    const isCollapsed = collapsed.has(g.key);
    const isSelected = selected.has(g.key);
    const ruleCount = g.sources.length;
    const personHref = g.person ? `/portal/people/${encodeURIComponent(g.person.id)}` : null;
    return html`
      <div class=${`mr-card ${isSelected ? "selected" : ""}`} key=${g.key}>
        <div class="mr-card-header" onClick=${() => toggleCollapse(g.key)}>
          <button
            class=${`mr-check ${isSelected ? "checked" : ""}`}
            role="checkbox"
            aria-checked=${isSelected}
            aria-label=${t("content.mergeRules.selectIdentityAria")}
            onClick=${(e) => { e.stopPropagation(); toggleSelect(g.key); }}
          >${isSelected ? "✓" : ""}</button>
          <span class="mr-chevron">${isCollapsed ? "▸" : "▾"}</span>
          ${renderAvatar(g.name, "sm")}
          <div class="mr-card-id">
            <div class="mr-card-name-row">
              ${g.person
                ? html`<a
                    class="mr-name"
                    href=${personHref}
                    onClick=${(e) => { e.preventDefault(); e.stopPropagation(); navigate(personHref); }}
                    title=${t("content.mergeRules.openName", { name: g.name })}
                  >${g.name}</a>`
                : html`<span class="mr-name mr-name-dormant" title=${t("content.mergeRules.noMatchingPeopleTitle")}>${g.name}</span>`}
              <span class="mr-rule-count">${ruleCount === 1 ? t("content.mergeRules.ruleOne", { count: ruleCount }) : t("content.mergeRules.ruleMany", { count: ruleCount })}</span>
            </div>
            ${g.canonicalEmail && html`<div class="mr-card-canonical mono">${g.canonicalEmail}</div>`}
          </div>
          <div class="mr-card-when">
            <span class="mr-when">${g.latest ? timeAgo(g.latest) : ""}</span>
            <button
              class="mr-undo-btn"
              onClick=${(e) => { e.stopPropagation(); askUndo([g.key]); }}
              title=${t("content.mergeRules.undoTooltip")}
            >${t("content.mergeRules.undoBtn")}</button>
          </div>
        </div>
        ${!isCollapsed && html`
          <div class="mr-card-sources">
            ${g.sources.map((s, i) => html`
              <div class="mr-card-source" key=${`${g.key}:${s.ruleId}:${i}`} title=${`${s.aliasType}: ${s.alias}`}>
                <span class="mr-source-arrow">↳</span>
                <div class="mr-card-source-text">
                  <div class="mr-card-source-alias mono">
                    ${s.personId
                      ? html`<a
                          class="mr-source-alias-link"
                          href=${`/portal/people/${encodeURIComponent(s.personId)}`}
                          onClick=${(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/portal/people/${encodeURIComponent(s.personId)}`); }}
                        >${s.alias}</a>`
                      : s.alias}
                  </div>
                  ${s.name && html`<div class="mr-card-source-name">${s.name}</div>`}
                  ${s.reason && !s.judgement && html`<div class="mr-card-source-reason" title=${s.reason}>${s.reason}</div>`}
                  ${s.judgement && html`
                    <div class="mr-card-source-reason">${t("content.mergeRules.mergedByOmnesis")}</div>
                    <${MergeTechnicalDetails} judgement=${s.judgement} />
                  `}
                </div>
                ${renderSourceStripFromIds(s.sourceIds)}
              </div>
            `)}
          </div>
        `}
      </div>
    `;
  }

  return html`
    <div class="people-view" style="max-width:100%;">
      <div style="margin-bottom:16px;">
        <h2 style="margin:0 0 8px 0;">${t("content.mergeRules.heading")}</h2>
        ${page.loaded && html`
          <div class="people-stats-bar">
            <span><strong>${identities.length}</strong>${identities.length === 1 ? t("content.mergeRules.groupOneLoaded") : t("content.mergeRules.groupManyLoaded")}</span>
            <span>${loadedRuleCount === 1 ? t("content.mergeRules.ruleOne", { count: loadedRuleCount }) : t("content.mergeRules.ruleMany", { count: loadedRuleCount })}</span>
          </div>
        `}
      </div>

      ${page.loaded && html`
        <div class="mr-toolbar">
          <input
            class="search-input mr-search"
            type="text"
            placeholder=${t("content.mergeRules.searchPlaceholder")}
            value=${query}
            onInput=${(e) => setQuery(e.target.value)}
          />
          <div class="segmented mr-trigger-seg">
            ${seg("all", t("content.mergeRules.filterAll"))}
            ${seg("user", t("content.mergeRules.filterUser"))}
            ${seg("system", t("content.mergeRules.filterSystem"))}
          </div>
        </div>
      `}

      ${selected.size > 0 && html`
        <div class="mr-selection-bar">
          <span class="mr-selection-count">${t("content.mergeRules.selectedCount", { count: selected.size })}</span>
          <div style="flex:1 1 auto;"></div>
          <button class="mr-bulk-clear" onClick=${toggleSelectAll}>${allSelected ? t("content.mergeRules.deselectAll") : t("content.mergeRules.selectAll")}</button>
          <button class="mr-bulk-undo" onClick=${() => askUndo([...selected])}>${t("content.mergeRules.undoMergeBtn")}</button>
          <button class="mr-bulk-clear" onClick=${() => setSelected(new Set())}>${t("content.mergeRules.clear")}</button>
        </div>
      `}

      ${page.loading && html`<${Loading} label=${t("content.mergeRules.loadingRules")} />`}
      ${page.error && html`<${PageState} title=${t("content.mergeRules.loadError")} error=${page.error} onRetry=${page.reload} />`}

      ${page.loaded && identities.length === 0 && !requestedQuery && triggerFilter === "all" && html`
        <div class="pc-empty-state">
          <div class="pc-empty-state-icon">⚯</div>
          <div class="pc-empty-state-title">${t("content.mergeRules.emptyTitle")}</div>
          <div class="pc-empty-state-body">
            ${t("content.mergeRules.emptyBody")}
          </div>
        </div>
      `}

      ${page.loaded && identities.length === 0 && (requestedQuery || triggerFilter !== "all") && html`
        <div class="pc-empty-state">
          <div class="pc-empty-state-icon">∅</div>
          <div class="pc-empty-state-title">${t("content.mergeRules.noMatchTitle")}</div>
          <div class="pc-empty-state-body">${t("content.mergeRules.noMatchBody")}</div>
        </div>
      `}

      ${identities.length > 0 && html`
        <div class=${`mr-cards ${selected.size > 0 ? "mr-cards--selecting" : ""}`}>
          ${identities.map((g) => renderIdentity(g))}
        </div>
      `}
      <${LoadMore}
        hasMore=${page.hasMore}
        loading=${page.loadingMore}
        error=${page.loadMoreError}
        onLoadMore=${page.loadMore}
        label=${t("content.mergeRules.loadMore")}
      />

      <${ConfirmModal}
        open=${confirmUndo !== null}
        title=${t("content.mergeRules.undoModalTitle")}
        body=${confirmUndo?.label ?? ""}
        confirmLabel=${t("content.mergeRules.undoMergeBtn")}
        destructive=${true}
        onCancel=${() => setConfirmUndo(null)}
        onConfirm=${performUndo}
      />
      <${ConfirmModal}
        open=${!!undoError}
        title=${t("content.mergeRules.undoFailedTitle")}
        body=${undoError ?? ""}
        confirmLabel=${t("content.mergeRules.ok")}
        hideCancel=${true}
        onCancel=${() => setUndoError(null)}
        onConfirm=${() => setUndoError(null)}
      />
    </div>
  `;
}
