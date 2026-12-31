// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useState, useEffect, useMemo } from "preact/hooks";
import { listMergeCandidates, denyMergeCandidate, mergeCluster } from "../api.js";
import { MergeTechnicalDetails } from "../components/merge-technical-details.js";
import { mergeStance, startsTicked } from "../lib/merge-suggestion.js";
import { renderAvatar } from "../lib/person-card.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { LoadMore } from "../components/load-more.js";
import { PageState } from "../components/page-state.js";
import { useCursorPage } from "../lib/use-cursor-page.js";

/**
 * Possible duplicates: groups of people who may be the same person, for the
 * owner to merge or dismiss.
 *
 * Everyone in a group starts ticked unless an opinion on it is anything but
 * "the same person"; then nobody does. What the owner ticks or unticks is kept
 * over that, across reloads. Each opinion reads as one sentence, with the
 * check's scores and model folded under "Technical details".
 *
 * The API returns candidates already cluster-contiguous and cluster-ranked, so
 * iterating `items` in order preserves the queue ordering.
 */

const ALIAS_RANK = { email: 0, phone: 1, lid: 2, name: 3 };
const ATTR_LIMIT = 4; // attributes shown before the "+N more" toggle

/** A person's aliases, strongest first (email > phone > lid > name). */
function sortedAliases(person) {
  return [...(person.aliases ?? [])].sort((a, b) => {
    const ra = ALIAS_RANK[a.aliasType] ?? 9;
    const rb = ALIAS_RANK[b.aliasType] ?? 9;
    return ra !== rb ? ra - rb : a.alias.localeCompare(b.alias);
  });
}

/** Group the flat candidate list into clusters, preserving API order. */
function buildClusters(items) {
  const clusters = new Map();
  for (const it of items) {
    const cid = it.clusterId ?? it.id;
    let cl = clusters.get(cid);
    if (!cl) {
      cl = { id: cid, members: new Map(), candidates: [] };
      clusters.set(cid, cl);
    }
    for (const p of [...(it.resolvedSideA ?? []), ...(it.resolvedSideB ?? [])]) {
      if (!p?.id) continue;
      if (!cl.members.has(p.id)) cl.members.set(p.id, p);
    }
    cl.candidates.push({
      id: it.id,
      status: it.status,
      adjudicationVerdict: it.adjudicationVerdict ?? null,
      adjudicationReason: it.adjudicationReason ?? null,
      adjudicatedAt: it.adjudicatedAt ?? null,
      judgement: it.judgement ?? null,
      names: { first: personName(it.resolvedSideA?.[0]), second: personName(it.resolvedSideB?.[0]) },
    });
  }
  return [...clusters.values()].map((cl) => ({ ...cl, members: [...cl.members.values()] }));
}

/**
 * Whether the verdict stamped on a candidate is the merge judge's own, which
 * its technical details already show: the judge enforced it and nothing
 * adjudicated the candidate after the judge's ledger row was written.
 */
function stampedByJudge(c) {
  const at = Date.parse(c.adjudicatedAt ?? "");
  return c.judgement?.enforced === true && Number.isFinite(at) && at <= c.judgement.createdAt;
}

const personName = (person) => person?.canonicalName || t("content.mergeCand.unnamed");

/** The opinion held on each of a group's pairs, for the pairs that have one. */
function clusterOpinions(cl) {
  return cl.candidates.flatMap((c) => {
    const stance = mergeStance(c);
    if (!stance) return [];
    return [{
      key: c.id,
      stance,
      pair: cl.candidates.length > 1 ? t("content.mergeCand.pair", c.names) : null,
      reason: stampedByJudge(c) ? null : c.adjudicationReason,
      judgement: c.judgement,
    }];
  });
}

/** Cluster title: a name-like member name, preferring the most active. */
function clusterTitle(members) {
  const named = members.filter((m) => /\s/.test(m.canonicalName) && !m.canonicalName.includes("@"));
  const pool = named.length > 0 ? named : members;
  const best = [...pool].sort(
    (a, b) => (b.interactionScoreRecent ?? 0) - (a.interactionScoreRecent ?? 0),
  )[0];
  return best?.canonicalName ?? t("content.mergeCand.unknownName");
}

function emptyCopy(statusFilter) {
  if (statusFilter === "denied") {
    return { icon: "⃠", title: t("content.mergeCand.emptyDeniedTitle"), body: t("content.mergeCand.emptyDeniedBody") };
  }
  return { icon: "✓", title: t("content.mergeCand.emptyPendingTitle"), body: t("content.mergeCand.emptyPendingBody") };
}

export function MergeCandidatesView() {
  const [statusFilter, setStatusFilter] = useState("pending"); // pending | denied
  const [query, setQuery] = useState("");
  const [requestedQuery, setRequestedQuery] = useState("");
  // Cluster ids with an in-flight merge/dismiss. A Set, not a single slot: the
  // merge flow can hold a card busy for several seconds while it waits for
  // materialization, and other cards stay usable.
  const [busyIds, setBusyIds] = useState(() => new Set());
  const [notice, setNotice] = useState(null);
  // What the owner ticked or unticked: cluster id → person id → ticked.
  const [ticks, setTicks] = useState({});
  const [collapsed, setCollapsed] = useState(() => new Set()); // cluster ids collapsed
  const [attrExpanded, setAttrExpanded] = useState(() => new Set()); // `${cid}:${pid}` expanded

  useEffect(() => {
    const timer = setTimeout(() => setRequestedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const page = useCursorPage({
    resetKey: `${statusFilter}:${requestedQuery}`,
    pageSize: 20,
    loadPage: ({ limit, cursor }) =>
      listMergeCandidates({
        status: statusFilter,
        clusterLimit: limit,
        cursor,
        q: requestedQuery || undefined,
      }),
    selectMeta: (payload) => payload.counts ?? null,
    mergeMeta: (_previous, next) => next,
  });
  const clusters = useMemo(() => {
    return buildClusters(page.items);
  }, [page.items]);
  useEffect(() => {
    setCollapsed(new Set());
    setAttrExpanded(new Set());
  }, [statusFilter, requestedQuery]);

  const isPending = statusFilter === "pending";
  const isChecked = (cl, personId) => ticks[cl.id]?.[personId] ?? startsTicked(cl.candidates);

  function setTicked(cl, personIds, ticked) {
    const chosen = Object.fromEntries(personIds.map((id) => [id, ticked]));
    setTicks((prev) => ({ ...prev, [cl.id]: { ...prev[cl.id], ...chosen } }));
  }

  function checkedMemberIds(cl) {
    return cl.members.filter((m) => isChecked(cl, m.id)).map((m) => m.id);
  }

  function dropTicks(clusterId) {
    setTicks(({ [clusterId]: _dropped, ...rest }) => rest);
  }

  function toggleCollapse(clusterId) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(clusterId)) next.delete(clusterId);
      else next.add(clusterId);
      return next;
    });
  }

  function toggleAttrs(key) {
    setAttrExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setBusy(clusterId, busy) {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(clusterId);
      else next.delete(clusterId);
      return next;
    });
  }

  async function handleMerge(cl) {
    const ids = checkedMemberIds(cl);
    if (ids.length < 2) return;
    setBusy(cl.id, true);
    setNotice(null);
    try {
      await mergeCluster(ids);
      dropTicks(cl.id);
      await page.reload();
      setNotice({
        kind: "ok",
        text: t("content.mergeCand.mergeSuccess", { count: ids.length }),
      });
    } catch (err) {
      setNotice({ kind: "err", text: t("content.mergeCand.mergeFailed", { error: err.message }) });
    } finally {
      setBusy(cl.id, false);
    }
  }

  async function handleDismiss(cl) {
    setBusy(cl.id, true);
    setNotice(null);
    try {
      await Promise.all(cl.candidates.map((c) => denyMergeCandidate(c.id)));
      setNotice({ kind: "ok", text: t("content.mergeCand.dismissSuccess") });
      dropTicks(cl.id);
      await page.reload();
    } catch (err) {
      setNotice({ kind: "err", text: t("content.mergeCand.dismissFailed", { error: err.message }) });
    } finally {
      setBusy(cl.id, false);
    }
  }

  function renderAttr(a) {
    return html`
      <span class="mc-attr" key=${`${a.aliasType}:${a.alias}`}>
        <span class="mc-attr-type">${a.aliasType}</span>
        <span class="mc-attr-val mono">${a.alias}</span>
      </span>
    `;
  }

  function renderMemberRow(cl, m) {
    const checked = isChecked(cl, m.id);
    const name = personName(m);
    const attrs = sortedAliases(m);
    const key = `${cl.id}:${m.id}`;
    const expanded = attrExpanded.has(key);
    const shown = expanded ? attrs : attrs.slice(0, ATTR_LIMIT);
    const hidden = attrs.length - shown.length;
    const busy = busyIds.has(cl.id);
    return html`
      <div class="mc-member" key=${m.id}>
        ${isPending
          ? html`<button
              class=${`mc-check ${checked ? "checked" : ""}`}
              role="checkbox"
              aria-checked=${checked}
              aria-label=${t("content.mergeCand.includeAria", { name })}
              disabled=${busy}
              onClick=${() => setTicked(cl, [m.id], !checked)}
            >${checked ? "✓" : ""}</button>`
          : html`<span class="mc-check-spacer"></span>`}
        <div class="mc-member-body">
          <a
            class="mc-member-title"
            href=${`/portal/people/${encodeURIComponent(m.id)}`}
            title=${t("content.mergeRules.openName", { name })}
            onClick=${(e) => { e.preventDefault(); e.stopPropagation(); navigate(`/portal/people/${encodeURIComponent(m.id)}`); }}
          >${name}</a>
          <div class="mc-attr-line">
            ${shown.map((a) => renderAttr(a))}
            ${attrs.length > ATTR_LIMIT && html`
              <button class="mc-attr-more" onClick=${() => toggleAttrs(key)}>
                ${expanded ? t("content.mergeCand.showLess") : t("content.mergeCand.moreCount", { count: hidden })}
              </button>
            `}
          </div>
        </div>
      </div>
    `;
  }

  function renderClusterCard(cl) {
    const isCollapsed = collapsed.has(cl.id);
    const checkedCount = checkedMemberIds(cl).length;
    const allChecked = checkedCount === cl.members.length;
    const busy = busyIds.has(cl.id);
    return html`
      <div class=${`mc-cluster ${busy ? "busy" : ""}`} key=${cl.id}>
        <div class="mc-cluster-header">
          ${renderAvatar(clusterTitle(cl.members), "sm")}
          <div class="mc-cluster-titlewrap" onClick=${() => toggleCollapse(cl.id)}>
            <span class="mc-cluster-name">${clusterTitle(cl.members)}</span>
            <span class="mc-cluster-count">${cl.members.length === 1 ? t("content.mergeCand.personOne", { count: cl.members.length }) : t("content.mergeCand.personMany", { count: cl.members.length })}</span>
          </div>
          ${isPending && html`<span class="mc-selected-count">${t("content.mergeCand.selectedOf", { selected: checkedCount, total: cl.members.length })}</span>`}
          <div style="flex:1 1 auto;"></div>
          ${isPending && html`
            <button class="mc-toggle-all" disabled=${busy} onClick=${() => setTicked(cl, cl.members.map((m) => m.id), !allChecked)}>
              ${allChecked ? t("content.mergeCand.untickAll") : t("content.mergeCand.tickAll")}
            </button>
            <button
              class="candidate-accept-btn"
              disabled=${busy || checkedCount < 2}
              onClick=${() => handleMerge(cl)}
              title=${t("content.mergeCand.mergeTitle")}
            >${checkedCount < 2 ? t("content.mergeCand.merge") : t("content.mergeCand.mergeBtn", { count: checkedCount })}</button>
            <button
              class="candidate-reject-btn"
              disabled=${busy}
              onClick=${() => handleDismiss(cl)}
              title=${t("content.mergeCand.dismissTitle")}
            >${t("content.mergeCand.dismissBtn")}</button>
          `}
          <button class="mc-collapse-btn" aria-label=${isCollapsed ? t("content.mergeCand.expand") : t("content.mergeCand.collapse")} onClick=${() => toggleCollapse(cl.id)}>
            ${isCollapsed ? "▸" : "▾"}
          </button>
        </div>
        ${!isCollapsed && html`
          <div class="mc-member-list">
            ${cl.members.map((m) => renderMemberRow(cl, m))}
          </div>
          ${clusterOpinions(cl).map(({ key, stance, pair, reason, judgement }) => html`
            <div class="mc-opinion" key=${key}>
              ${pair && html`<div class="mc-opinion-pair">${pair}</div>`}
              <div class="mc-opinion-sentence">${t(`content.mergeCand.stance.${stance}`)}</div>
              ${reason && html`<div class="mc-opinion-reason">${reason}</div>`}
              ${judgement && html`<${MergeTechnicalDetails} judgement=${judgement} />`}
            </div>
          `)}
        `}
      </div>
    `;
  }

  const seg = (val, label) => html`
    <button class=${statusFilter === val ? "active" : ""} onClick=${() => setStatusFilter(val)}>${label}</button>
  `;
  const empty = emptyCopy(statusFilter);

  return html`
    <div style="max-width:100%;">
      <div style="margin-bottom:12px;">
        <h2 style="margin:0 0 8px 0;">${t("content.mergeCand.heading")}</h2>
        ${page.meta && html`
          <div class="people-stats-bar">
            <span><strong class="mc-count-pending">${page.meta.pending}</strong>${t("content.mergeCand.pendingCount")}</span>
            <span>${t("content.mergeCand.deniedCount", { count: page.meta.denied })}</span>
          </div>
        `}
        ${isPending && html`<p class="mc-explainer">${t("content.mergeCand.hint")}</p>`}
      </div>

      <div class="mr-toolbar">
        <input
          class="search-input mr-search"
          type="text"
          placeholder=${t("content.mergeCand.searchPlaceholder")}
          value=${query}
          onInput=${(e) => setQuery(e.target.value)}
        />
        <div class="segmented mr-trigger-seg">
          ${seg("pending", t("content.mergeCand.filterPending"))}
          ${seg("denied", t("content.mergeCand.filterDenied"))}
        </div>
      </div>

      ${notice && html`
        <div class=${`mc-notice ${notice.kind === "ok" ? "ok" : "err"}`}>${notice.text}</div>
      `}

      ${page.loading && html`<${Loading} variant="people" label=${t("content.mergeCand.loading")} />`}
      ${page.error && html`<${PageState} title=${t("content.mergeCand.loadError")} error=${page.error} onRetry=${page.reload} />`}

      ${page.loaded && clusters.length === 0 && html`
        <div class="pc-empty-state">
          <div class="pc-empty-state-icon">${empty.icon}</div>
          <div class="pc-empty-state-title">${requestedQuery ? t("content.mergeCand.noMatchTitle") : empty.title}</div>
          ${!requestedQuery && html`<div class="pc-empty-state-body">${empty.body}</div>`}
        </div>
      `}

      ${clusters.length > 0 && html`
        <div class="mc-cluster-list">
          ${clusters.map((cl) => renderClusterCard(cl))}
        </div>
      `}
      <${LoadMore}
        hasMore=${page.hasMore}
        loading=${page.loadingMore}
        error=${page.loadMoreError}
        onLoadMore=${page.loadMore}
        label=${t("content.mergeCand.loadMore")}
      />
    </div>
  `;
}
