// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState, useEffect, useRef, useCallback } from "preact/hooks";
import {
  getPeople,
  getPeopleStats,
  getPerson,
  getPersonDocuments,
  getPersonAnnotations,
  getDocumentsBulk,
  getMergeRulesForPerson,
  createMergeRule,
  deleteMergeRule,
  getDocumentsPeopleBulk,
  getSelfCandidate,
  setSelf,
} from "../api.js";
import { AnnotationList, OmnesisSparkle } from "../components/annotation-list.js";
import { PageState } from "../components/page-state.js";
import { Loading } from "../components/loading.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { cursorPageBoundaryState, LoadMore } from "../components/load-more.js";
import { PeopleBubbles } from "../components/people-bubbles.js";
import { PreviewThumbnail } from "../components/document-preview.js";
import { TabBar } from "../components/tab-bar.js";
import { sourceIcon, sourceLabel, timeAgo } from "../lib/format.js";
import { t, tRich } from "../lib/i18n.js";
import { navigate, replaceUrl } from "../lib/router.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { MergeRulesView } from "./merge-rules.js";
import { MergeCandidatesView } from "./merge-candidates.js";
import {
  renderFeaturedPersonCard,
  renderCompactPersonRow,
  renderAvatar,
  renderAliasChips,
  renderSourceStripFromIds,
} from "../lib/person-card.js";

/**
 * People list — leaderboard layout.
 *
 * Hierarchy:
 *   - Search input.
 *   - Stats bar.
 *   - Section: "Top contacts" (top-N by interaction score) — featured
 *     cards in a grid (avatar + score dots + meta). Self pinned first
 *     with an accent border.
 *   - Section: "Everyone" (the rest) — compact rows with hashed avatars.
 *
 * No results fall back to a single section.
 */

function formatLastSeen(s) {
  if (!s) return "";
  return timeAgo(s);
}

export function shouldShowPersonAnnotations(annotations, annotationPage) {
  return Boolean(
    ((annotations?.length ?? 0) > 0 || cursorPageBoundaryState(annotationPage).visible),
  );
}

export function personMergeRuleBoundaryState(page) {
  return cursorPageBoundaryState(page);
}

/**
 * Nudge shown on the People page when no canonical self exists yet but the
 * gateway can infer one from a synced account (the account email IS the source
 * id). "Set as me" makes it the self person at once and records it in
 * `config.self`. A suggestion, never an automatic election.
 */
function SelfCandidateBanner({ candidate, onDismiss, onSaved }) {
  const [state, setState] = useState("idle"); // idle | saving | saved | error
  const [error, setError] = useState(null);

  async function setAsMe() {
    setState("saving");
    setError(null);
    const res = await setSelf({ email: candidate.email });
    if (res.ok) {
      setState("saved");
      onSaved?.();
    } else {
      setState("error");
      setError(res.body?.error || `HTTP ${res.status}`);
    }
  }

  if (state === "saved") {
    return html`
      <div class="people-self-candidate saved">
        <span>${t("content.people.selfSavedPrefix")}<strong>${candidate.email}</strong>${t("content.people.selfSavedSuffix")}</span>
        <button class="btn-tiny" onClick=${onDismiss}>${t("content.people.dismissLower")}</button>
      </div>
    `;
  }

  return html`
    <div class="people-self-candidate">
      <span class="people-self-candidate-msg">
        ${tRich("content.people.selfPrompt", { email: html`<strong>${candidate.email}</strong>`, fromMe: html`<code>from:me</code>` })}
      </span>
      <div class="people-self-candidate-actions">
        <button class="btn-primary btn-tiny" disabled=${state === "saving"} onClick=${setAsMe}>
          ${state === "saving" ? t("content.people.saving") : t("content.people.setAsMe")}
        </button>
        <button class="btn-tiny" onClick=${onDismiss}>${t("content.people.dismiss")}</button>
      </div>
      ${error && html`<span class="people-self-candidate-error">${error}</span>`}
    </div>
  `;
}

function PersonList({ initialQuery = "" }) {
  const [query, setQuery] = useState(initialQuery);
  const [requestedQuery, setRequestedQuery] = useState(initialQuery);
  const [stats, setStats] = useState(null);
  // Self-candidate nudge: only when no self has been detected yet.
  const [candidate, setCandidate] = useState(null);
  const [candidateDismissed, setCandidateDismissed] = useState(false);
  const inputRef = useRef(null);
  const debounceRef = useRef(null);
  const peoplePage = useCursorPage({
    resetKey: requestedQuery,
    pageSize: 50,
    loadPage: ({ limit, cursor }) => getPeople(requestedQuery, limit, cursor),
    selectItems: (payload) => payload.people ?? payload.items ?? [],
  });

  useEffect(() => {
    getPeopleStats().then(setStats).catch(() => {});
    inputRef.current?.focus();
    return () => clearTimeout(debounceRef.current);
  }, []);

  // Once stats land, offer an inferred self only if none was detected.
  useEffect(() => {
    if (!stats || stats.selfDetected) {
      setCandidate(null);
      return;
    }
    getSelfCandidate()
      .then((res) => {
        const cand = res?.candidate ?? null;
        if (!cand) {
          setCandidate(null);
          return;
        }
        setCandidateDismissed(
          localStorage.getItem(`omnesis:self-candidate-dismissed:${cand.email}`) === "1",
        );
        setCandidate(cand);
      })
      .catch(() => setCandidate(null));
  }, [stats]);

  function dismissCandidate() {
    if (candidate) {
      localStorage.setItem(`omnesis:self-candidate-dismissed:${candidate.email}`, "1");
    }
    setCandidateDismissed(true);
  }

  function syncQueryToUrl(q) {
    const path = q ? `/portal/people?q=${encodeURIComponent(q)}` : "/portal/people";
    if (location.pathname + location.search !== path) {
      replaceUrl(path);
    }
  }

  function handleInput(e) {
    const val = e.target.value;
    setQuery(val);
    syncQueryToUrl(val);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => setRequestedQuery(val), 250);
  }

  // Split into self / featured / rest.
  const filtered = peoplePage.items;
  const self = filtered.find((p) => p.isSelf);
  const others = filtered.filter((p) => !p.isSelf);
  // The list is already sorted by interaction score desc on the server
  // (default sort). Featured = top 9 (3×3 on a wide screen) when not
  // searching; when searching, treat all results uniformly as a list
  // (search intent is "find someone specific", not "browse top contacts").
  const isSearching = query.trim().length > 0;
  const FEATURED_COUNT = 9;
  const featured = isSearching ? [] : others.slice(0, FEATURED_COUNT);
  const rest = isSearching ? others : others.slice(FEATURED_COUNT);

  return html`
    <div class="people-view">
      <div class="people-search-bar">
        <input
          ref=${inputRef}
          class="search-input"
          type="text"
          placeholder=${t("content.people.searchPlaceholder")}
          aria-label=${t("content.people.searchAria")}
          value=${query}
          onInput=${handleInput}
        />
      </div>

      ${candidate && !candidateDismissed && stats && !stats.selfDetected && html`
        <${SelfCandidateBanner} candidate=${candidate} onDismiss=${dismissCandidate} onSaved=${peoplePage.reload} />
      `}

      ${stats && html`
        <div class="people-stats-bar">
          <span>${t("content.people.statsPeople", { count: stats.totalPeople })}</span>
          <span>${t("content.people.statsAliases", { count: stats.totalAliases })}</span>
          <span>${t("content.people.statsLinks", { count: stats.totalLinks })}</span>
          ${stats.selfDetected ? html`<span class="people-self-badge">${t("content.people.selfDetected")}</span>` : ""}
        </div>
      `}

      ${peoplePage.loading && html`<${Loading} variant="people" label=${t("content.people.loadingPeople")} />`}
      ${peoplePage.error && html`<${PageState} title=${t("content.people.loadErrorTitle")} message=${t("content.people.loadErrorMessage")} error=${peoplePage.error} onRetry=${peoplePage.reload} />`}

      ${!peoplePage.loading && !peoplePage.error && filtered.length === 0 && html`
        <div class="pc-empty-state">
          <div class="pc-empty-state-icon">∅</div>
          <div class="pc-empty-state-title">${t("content.people.noPeopleTitle")}</div>
          <div class="pc-empty-state-body">
            ${query ? t("content.people.noPeopleSearch") : t("content.people.noPeopleEmpty")}
          </div>
        </div>
      `}

      ${!peoplePage.loading && filtered.length > 0 && html`
        <div class="results-count" role="status">${filtered.length === 1 ? t("content.people.resultsLoadedOne", { count: filtered.length }) : t("content.people.resultsLoadedMany", { count: filtered.length })}</div>

        ${self && !isSearching && html`
          <div class="pc-page-section-h">
            <span>${t("content.people.sectionYou")}</span>
            <span class="pc-page-section-h-rule"></span>
          </div>
          <div class="pc-featured-grid">
            ${renderFeaturedPersonCard(self)}
          </div>
        `}

        ${featured.length > 0 && html`
          <div class="pc-page-section-h">
            <span>${t("content.people.sectionTopContacts")}</span>
            <span class="pc-page-section-h-rule"></span>
            <span style="font-size:10px;color:var(--text-muted);text-transform:none;letter-spacing:normal;">${t("content.people.byInteractionScore")}</span>
          </div>
          <div class="pc-featured-grid">
            ${featured.map((p) => renderFeaturedPersonCard(p))}
          </div>
        `}

        ${rest.length > 0 && html`
          ${!isSearching && html`
            <div class="pc-page-section-h">
              <span>${t("content.people.sectionEveryone")}</span>
              <span class="pc-page-section-h-rule"></span>
              <span style="font-size:10px;color:var(--text-muted);text-transform:none;letter-spacing:normal;">${t("content.people.moreCount", { count: rest.length })}</span>
            </div>
          `}
          <div style="display:flex;flex-direction:column;gap:4px;">
            ${rest.map((p) => renderCompactPersonRow(p, { formatDate: formatLastSeen }))}
          </div>
        `}
        <${LoadMore}
          hasMore=${peoplePage.hasMore}
          loading=${peoplePage.loadingMore}
          error=${peoplePage.loadMoreError}
          onLoadMore=${peoplePage.loadMore}
          label=${t("content.people.loadMorePeople")}
        />
      `}
    </div>
  `;
}

/**
 * Format an interaction score for display. Returns a 1e-4 precision
 * string for non-zero scores, or null when there's nothing to show
 * (lets the caller skip rendering the chip entirely on cold rows).
 * Scores live in [0, 1] but the typical range is much smaller (top
 * relationships sit around 1-5%); we use scientific-friendly
 * formatting so tiny values stay readable.
 */
function formatScore(score) {
  if (typeof score !== "number" || score <= 0) return null;
  if (score >= 0.01) return score.toFixed(3);
  return score.toExponential(1);
}

function PersonDetail({ id }) {
  const [person, setPerson] = useState(null);
  const [docDetails, setDocDetails] = useState({});
  const [peopleByDoc, setPeopleByDoc] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showMergePicker, setShowMergePicker] = useState(false);
  // Filter state: pills are inclusion-by-default; clicking a pill adds
  // its key to the disabled set, hiding documents that match it.
  const [disabledSources, setDisabledSources] = useState(() => new Set());
  const [disabledRoles, setDisabledRoles] = useState(() => new Set());
  // In-portal modals: confirm delete-merge-rule, plus a one-button alert
  // for the failure path (replaces window.confirm() / window.alert()).
  const [confirmDeleteRule, setConfirmDeleteRule] = useState(null); // ruleId | null
  const [ruleAlert, setRuleAlert] = useState(null);
  // Merge materialization: rule mutations kick the gateway's
  // merge-rules eval, so the merged state lands within a few seconds.
  // `applying` shows a progress banner while we poll for it;
  // `reloadNonce` re-runs the full load effect once it lands.
  const [applying, setApplying] = useState(null); // banner text | null
  const [applyNotice, setApplyNotice] = useState(null); // timeout modal text | null
  const [reloadNonce, setReloadNonce] = useState(0);
  const documentPage = useCursorPage({
    resetKey: `person-documents:${id}:${reloadNonce}`,
    pageSize: 20,
    loadPage: ({ limit, cursor }) => getPersonDocuments(id, limit, cursor),
    itemKey: (entry) => entry.id,
  });
  const annotationPage = useCursorPage({
    resetKey: `person-annotations:${id}:${reloadNonce}`,
    pageSize: 20,
    loadPage: ({ limit, cursor }) =>
      getPersonAnnotations(id, { limit, cursor, includeDependents: false }),
    selectItems: (payload) => payload.annotations ?? [],
  });
  const mergeRulePage = useCursorPage({
    resetKey: `person-merge-rules:${id}:${reloadNonce}`,
    pageSize: 25,
    loadPage: ({ limit, cursor }) => getMergeRulesForPerson(id, { limit, cursor }),
    selectItems: (payload) => payload.rules ?? [],
  });
  const mergeRules = mergeRulePage.items;
  const annotationBoundary = cursorPageBoundaryState(annotationPage);
  const mergeRuleBoundary = personMergeRuleBoundaryState(mergeRulePage);
  const documents = documentPage.items.map((entry) => entry.id);
  const rolesByDoc = Object.fromEntries(
    documentPage.items.map((entry) => [entry.id, entry.roles ?? []]),
  );
  // Async detail enrichment and merge-poll continuations must still belong to
  // the rendered person before touching state.
  const currentIdRef = useRef(id);
  currentIdRef.current = id;
  const enrichedDocumentIdsRef = useRef(new Set());

  function toggleDisabled(setter, key) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // A navigation to another person mid-poll must not carry over the
  // previous person's progress banner or timeout modal. Keyed on [id]
  // only — a reloadNonce bump may legitimately coincide with setting
  // the timeout notice.
  useEffect(() => {
    setApplying(null);
    setApplyNotice(null);
  }, [id]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    let current = true;
    getPerson(id)
      .then((personData) => {
        if (!current || currentIdRef.current !== id) return;
        setPerson(personData);
      })
      .catch((err) => {
        if (!current || currentIdRef.current !== id) return;
        setError(err);
      })
      .finally(() => {
        if (current && currentIdRef.current === id) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [id, reloadNonce]);

  useEffect(() => {
    const pending = documents.filter(
      (documentId) => !enrichedDocumentIdsRef.current.has(documentId),
    );
    if (pending.length === 0) return;
    for (const documentId of pending) {
      enrichedDocumentIdsRef.current.add(documentId);
    }
    void fetchDocDetails(pending, id);
  }, [id, documentPage.items]);

  function handleDeleteRule(ruleId) {
    setConfirmDeleteRule(ruleId);
  }

  async function performDeleteRule() {
    const ruleId = confirmDeleteRule;
    setConfirmDeleteRule(null);
    if (!ruleId) return;
    const forId = id;
    const isStale = () => currentIdRef.current !== forId;
    try {
      await deleteMergeRule(ruleId);
      // Rule deletion kicks the gateway's merge-rules eval. When this
      // page renders merged state, poll until it changes (the unmerge
      // lands within a couple of seconds); a dormant rule changes no
      // person state, so just reload after a beat.
      setApplying(t("content.people.updatingMergeState"));
      if (person?.mergedInto || (person?.mergedFrom?.length ?? 0) > 0) {
        await waitForPersonChange(id, personMergeSignature(person), { isStale });
      } else {
        await new Promise((r) => setTimeout(r, 1_000));
      }
      if (isStale()) return;
      setApplying(null);
      setReloadNonce((n) => n + 1);
    } catch (err) {
      if (isStale()) return;
      setApplying(null);
      setRuleAlert(t("content.people.deleteRuleFailed", { error: err.message }));
    }
  }

  async function fetchDocDetails(docIds, forId) {
    if (docIds.length === 0) return;
    // One bulk round-trip instead of N parallel /documents/:id calls.
    // The server returns only present IDs; we backfill misses as null
    // so the consumer's lookups still resolve to a value.
    let bulk = { docs: {} };
    try {
      bulk = await getDocumentsBulk(docIds);
    } catch {
      // On failure, fall through with an empty result map — every doc
      // ends up null below, same as the previous per-id catch arm.
    }
    const results = {};
    for (const docId of docIds) {
      results[docId] = bulk.docs?.[docId] ?? null;
    }
    if (currentIdRef.current !== forId) return;
    setDocDetails((prev) => ({ ...prev, ...results }));
    // Bubble enrichment: parallel single bulk call per page of docs.
    getDocumentsPeopleBulk(docIds)
      .then((b) => {
        if (currentIdRef.current !== forId) return;
        setPeopleByDoc((prev) => ({ ...prev, ...(b.docs ?? {}) }));
      })
      .catch(() => {});
  }

  function goBack(e) {
    e.preventDefault();
    if (history.length > 1) {
      history.back();
    } else {
      navigate("/portal/people");
    }
  }

  if (loading) return html`<${Loading} variant="detail" label=${t("content.people.loadingPerson")} />`;
  if (error) return html`<${PageState} title=${error.status === 404 ? t("content.people.personNotFound") : t("content.people.personLoadError")} message=${error.status === 404 ? t("content.people.personNotFoundMsg") : t("content.people.personLoadErrorMsg")} error=${error} onRetry=${() => setReloadNonce((n) => n + 1)} action=${html`<a class="btn-secondary" href="/portal/people">${t("content.people.backToPeopleBtn")}</a>`} />`;
  if (!person) return html`<${PageState} title=${t("content.people.personNotFound")} message=${t("content.people.returnToPeopleMsg")} action=${html`<a class="btn-secondary" href="/portal/people">${t("content.people.backToPeopleBtn")}</a>`} />`;

  // Loser pages render a banner pointing at the canonical instead of
  // the "Merge with..." button. The portal getPerson API does NOT
  // walk merged_into anymore (so loser pages show the loser's own
  // pre-merge state — aliases, docs, counts).
  const isLoser = person.mergedInto !== null;
  // Source-icon strip data: collect every distinct source_id from
  // this identity's aliases AND its docs.
  //
  //   - Canonical: `person.aliases` is the union (own + losers'
  //     aliases, deduped server-side); `getPersonDocuments` UNIONs
  //     docs across the equivalence class. So the strip shows the
  //     full footprint of this identity.
  //   - Loser:     `person.aliases` is loser-only (mergedFrom=[]
  //     for loser rows); `getPersonDocuments` returns only this
  //     row's directly-attributed docs. So the strip shows just
  //     this loser's pre-merge sources.
  //
  // Use `person.aliases` (not `aliasesOwn`) so the canonical's strip
  // includes losers' alias sources — `aliasesOwn || aliases` was
  // a bug because `aliasesOwn` is always an array (truthy), so the
  // `||` never fell through.
  const aliasSourceIds = (person.aliases || [])
    .map((a) => a.sourceId)
    .filter(Boolean);
  const docSourceIds = Object.values(docDetails)
    .filter(Boolean)
    .map((d) => d.source_id)
    .filter(Boolean);
  const allSourceIds = Array.from(new Set([...aliasSourceIds, ...docSourceIds]));

  return html`
    <div>
      <a class="doc-back" href="/portal/people" onClick=${goBack}>${t("content.people.backToPeopleLink")}</a>

      ${applying && html`
        <div class="loading"><span class="spinner"></span> ${applying}</div>
      `}

      <div class="person-detail-header">
        ${renderAvatar(person.canonicalName, "lg")}
        <div class="person-detail-header-body">
          <h1 class="person-detail-name">
            ${person.canonicalName}
            ${person.isSelf ? html`<span class="people-self-tag">${t("content.people.selfTag")}</span>` : ""}
          </h1>
          <div class="person-detail-meta">
            ${renderSourceStripFromIds(allSourceIds)}
            <span>${person.source}</span>
            ${person.firstSeen ? html`<span>${t("content.people.firstSeen", { ago: timeAgo(person.firstSeen) })}</span>` : ""}
            ${person.lastSeen ? html`<span>${t("content.people.lastSeen", { ago: timeAgo(person.lastSeen) })}</span>` : ""}
          </div>
        </div>
        ${!isLoser && html`
          <button
            class="sql-run-btn person-detail-merge-btn"
            onClick=${() => setShowMergePicker(true)}
          >
            ${t("content.people.mergeWith")}
          </button>
        `}
      </div>

      ${shouldShowPersonAnnotations(annotationPage.items, annotationPage) && html`
        <div class="meta-panel meta-panel--mb-lg person-annotations-panel">
          <div class="meta-enriched-title">
            ${OmnesisSparkle}
            <span>${person.isSelf
              ? t("content.people.profileHeading")
              : t("content.people.learnedAbout", { name: person.canonicalName || t("content.people.thisPerson") })}</span>
          </div>
          <${AnnotationList} annotations=${annotationPage.items} store="person" />
          <${LoadMore}
            hasMore=${annotationBoundary.hasMore}
            loading=${annotationBoundary.loading}
            error=${annotationBoundary.error}
            onLoadMore=${annotationBoundary.onLoadMore}
            label=${t("content.people.loadMoreObservations")}
          />
        </div>
      `}

      ${isLoser && html`
        <div class="person-merged-banner">
          <div class="person-merged-banner-icon">⤴</div>
          <div class="person-merged-banner-body">
            <div class="person-merged-banner-title">
              ${t("content.people.mergedIntoPrefix")}<a
                href="/portal/people/${encodeURIComponent(person.mergedInto)}"
                onClick=${(e) => { e.preventDefault(); navigate(`/portal/people/${encodeURIComponent(person.mergedInto)}`); }}
              >${person.mergedIntoCanonicalName ?? person.mergedInto}</a>.
            </div>
            <div class="person-merged-banner-body-text">
              ${t("content.people.mergedBannerNote")}
            </div>
            ${mergeRules.length > 0 && html`
              <div class="person-merged-banner-rules">
                ${mergeRules.length === 1 ? t("content.people.causedByOne") : t("content.people.causedByMany", { count: mergeRules.length })}
                ${mergeRules.map((rule) => html`
                  <span class="person-merged-banner-rule" key=${rule.id}>
                    <code>(${rule.sideA.aliasType}=${rule.sideA.alias}) ↔ (${rule.sideB.aliasType}=${rule.sideB.alias})</code>
                    <button
                      class="sql-run-btn person-merged-banner-rule-action"
                      onClick=${() => handleDeleteRule(rule.id)}
                      title=${rule.kind === "system" ? t("content.people.vetoTitle") : t("content.people.removeTitle")}
                    >
                      ${rule.kind === "system" ? t("content.people.vetoBtn") : t("content.people.removeBtn")}
                    </button>
                  </span>
                `)}
              </div>
            `}
          </div>
        </div>
      `}

      ${person.mergedFrom && person.mergedFrom.length > 0 && html`
        <div class="meta-panel meta-panel--mb-lg">
          <div class="meta-panel-title">
            ${person.mergedFrom.length === 1 ? t("content.people.mergedFromCountOne", { count: person.mergedFrom.length }) : t("content.people.mergedFromCountMany", { count: person.mergedFrom.length })}
          </div>
          <div class="meta-panel-sub">
            ${t("content.people.mergedFromSub")}
          </div>
          <div class="merge-loser-list">
            ${person.mergedFrom.map((mp) => html`
              <a
                key=${mp.id}
                class="merged-from-line merged-from-line-link"
                href="/portal/people/${encodeURIComponent(mp.id)}"
                onClick=${(e) => { e.preventDefault(); navigate(`/portal/people/${encodeURIComponent(mp.id)}`); }}
              >
                ${renderAvatar(mp.canonicalName, "sm")}
                <span class="merged-from-link">${mp.canonicalName}</span>
                ${(mp.sourceIds && mp.sourceIds.length > 0) && renderSourceStripFromIds(mp.sourceIds)}
                ${mp.appliedAt ? html`<span class="merged-from-when">${t("content.people.mergedAgo", { ago: timeAgo(mp.appliedAt) })}</span>` : ""}
              </a>
            `)}
          </div>
        </div>
      `}

      ${!isLoser && mergeRules.length > 0 && person.mergedFrom?.length === 0 && html`
        <div class="meta-panel meta-panel--mb-lg">
          <div class="meta-panel-title">${t("content.people.dormantRulesTitle")}</div>
          <div class="meta-panel-sub--dim">
            ${t("content.people.dormantRulesSub")}
          </div>
          <div class="people-alias-list">
            ${mergeRules.map((rule) => html`
              <span class="people-alias-pill" key=${rule.id}>
                <span class="people-alias-type">${rule.kind}:</span>
                (${rule.sideA.aliasType}=${rule.sideA.alias}) \u2194 (${rule.sideB.aliasType}=${rule.sideB.alias})
                ${rule.reason ? html`<span class="people-alias-source"> — ${rule.reason}</span>` : ""}
                <button
                  class="sql-run-btn merge-rule-action"
                  onClick=${() => handleDeleteRule(rule.id)}
                  title=${rule.kind === "system" ? t("content.people.vetoTitle") : t("content.people.removeTitle")}
                >
                  ${rule.kind === "system" ? t("content.people.vetoBtn") : t("content.people.removeBtn")}
                </button>
              </span>
            `)}
          </div>
        </div>
      `}
      <${LoadMore}
        hasMore=${mergeRuleBoundary.hasMore}
        loading=${mergeRuleBoundary.loading}
        error=${mergeRuleBoundary.error}
        onLoadMore=${mergeRuleBoundary.onLoadMore}
        label=${t("content.mergeRules.loadMore")}
      />

      ${showMergePicker && html`
        <${MergePicker}
          person=${person}
          onClose=${() => setShowMergePicker(false)}
          onMerged=${async ({ otherPersonId }) => {
            const forId = id;
            const isStale = () => currentIdRef.current !== forId;
            setShowMergePicker(false);
            mergeRulePage.reload();
            setApplying(t("content.people.applyingMerge"));
            const landed = await waitForMergeApplied(id, otherPersonId, { isStale });
            if (isStale()) return;
            setApplying(null);
            setReloadNonce((n) => n + 1);
            if (!landed) {
              setApplyNotice(t("content.people.mergeNotMaterialized"));
            }
          }}
        />
      `}

      ${(person.aliases || []).length > 0 && html`
        <div class="meta-panel" style="margin-bottom: 24px;">
          <div class="meta-panel-title">${t("content.people.aliasesHeading")}</div>
          ${renderAliasChips(person.aliases)}
        </div>
      `}

      ${formatScore(person.interactionScoreRecent) !== null && html`
        <div class="meta-panel" style="margin-bottom: 24px;">
          <div class="meta-panel-title">${t("content.people.interactionHeading")}</div>
          <div class="people-alias-list">
            <span class="people-alias-pill">
              <span class="people-alias-type">${t("content.people.recentLabel")}</span>
              ${t("content.people.scoreIn")}${formatScore(person.inboundScoreRecent) ?? "0"} \u00B7
              ${t("content.people.scoreOut")}${formatScore(person.outboundScoreRecent) ?? "0"} \u00B7
              ${t("content.people.scoreLabel")}${formatScore(person.interactionScoreRecent)}
            </span>
            ${formatScore(person.interactionScore) !== null && html`
              <span class="people-alias-pill">
                <span class="people-alias-type">${t("content.people.lifetimeLabel")}</span>
                ${t("content.people.scoreIn")}${formatScore(person.inboundScore) ?? "0"} \u00B7
                ${t("content.people.scoreOut")}${formatScore(person.outboundScore) ?? "0"} \u00B7
                ${t("content.people.scoreLabel")}${formatScore(person.interactionScore)}
              </span>
            `}
            <span class="people-alias-pill">
              <span class="people-alias-type">${t("content.people.edgesLabel")}</span>
              ${t("content.people.edgesInOut", { inbound: person.inboundCount, outbound: person.outboundCount })}
            </span>
          </div>
        </div>
      `}

      ${(() => {
        // Pill universe = every distinct source_id / role observed in
        // the loaded documents. Pills appear lazily (only after the
        // first page of doc details + roles arrives) and grow as
        // additional pages enter the viewport. A doc is shown unless its source is
        // disabled, OR every role it carries for this person is
        // disabled (so partial-role overlap still renders the row).
        const sourceIds = new Set();
        const roles = new Set();
        for (const docId of documents) {
          const doc = docDetails[docId];
          if (doc?.source_id) sourceIds.add(doc.source_id);
          for (const r of rolesByDoc[docId] || []) roles.add(r);
        }
        const sourceList = Array.from(sourceIds).sort();
        const roleList = Array.from(roles).sort();
        const visibleDocs = documents.filter((docId) => {
          const doc = docDetails[docId];
          if (doc?.source_id && disabledSources.has(doc.source_id)) return false;
          const docRoles = rolesByDoc[docId] || [];
          if (docRoles.length > 0 && docRoles.every((r) => disabledRoles.has(r))) return false;
          return true;
        });
        return html`
          <div class="meta-panel-title" style="margin-bottom: 12px;">
            ${t("content.people.documentsHeading", { shown: visibleDocs.length, ofTotal: visibleDocs.length !== documents.length ? t("content.people.ofTotal", { total: documents.length }) : "" })}
          </div>

          ${(sourceList.length > 0 || roleList.length > 0) && html`
            <div class="people-filter-bar">
              ${sourceList.length > 0 && html`
                <div class="people-filter-row">
                  <span class="people-filter-label">${t("content.people.filterSources")}</span>
                  <div class="people-filter-pills">
                    ${sourceList.map((sid) => {
                      const active = !disabledSources.has(sid);
                      return html`
                        <button
                          key=${sid}
                          class="people-filter-pill ${active ? "active" : "inactive"}"
                          onClick=${() => toggleDisabled(setDisabledSources, sid)}
                          title=${active ? t("content.people.hideSource") : t("content.people.showSource")}
                        >
                          <span class="people-filter-pill-icon">${sourceIcon(sid, { size: 12 })}</span>
                          ${sourceLabel(sid)}
                        </button>
                      `;
                    })}
                  </div>
                </div>
              `}
              ${roleList.length > 0 && html`
                <div class="people-filter-row">
                  <span class="people-filter-label">${t("content.people.filterRelationship")}</span>
                  <div class="people-filter-pills">
                    ${roleList.map((role) => {
                      const active = !disabledRoles.has(role);
                      return html`
                        <button
                          key=${role}
                          class="people-filter-pill ${active ? "active" : "inactive"}"
                          onClick=${() => toggleDisabled(setDisabledRoles, role)}
                          title=${active ? t("content.people.hideRelationship") : t("content.people.showRelationship")}
                        >
                          ${role}
                        </button>
                      `;
                    })}
                  </div>
                </div>
              `}
            </div>
          `}

          ${documents.length === 0 && documentPage.loading && html`
            <${Loading} label=${t("content.people.loadingDocuments")} />
          `}

          ${documents.length === 0 && documentPage.loaded && html`
            <div class="empty-state" style="padding: 20px;">
              <p>${t("content.people.noDocsLinked")}</p>
            </div>
          `}

          ${documents.length > 0 && visibleDocs.length === 0 && html`
            <div class="empty-state" style="padding: 20px;">
              <p>${t("content.people.noDocsMatchFilters")}</p>
            </div>
          `}

          <div class="people-doc-list">
            ${visibleDocs.map((docId) => {
              const doc = docDetails[docId];
              const summary = peopleByDoc[docId];
              if (!doc) {
                return html`
                  <div class="people-doc-item" key=${docId}>
                    <span class="people-doc-id">${docId.substring(0, 12)}...</span>
                  </div>
                `;
              }
              const meta = typeof doc.metadata === "string" ? JSON.parse(doc.metadata || "{}") : (doc.metadata || {});
              const docRoles = rolesByDoc[docId] || [];
              return html`
                <div
                  class="people-doc-item"
                  key=${docId}
                  onClick=${() => navigate(`/portal/doc/${encodeURIComponent(docId)}`)}
                >
                  <span class="people-doc-icon">${sourceIcon(doc.source_id)}</span>
                  <div class="people-doc-info">
                    <span class="people-doc-title">${doc.title || t("content.document.untitled")}</span>
                    <span class="people-doc-meta">
                      ${sourceLabel(doc.source_id)}
                      ${meta.documentType ? ` \u00B7 ${meta.documentType}` : ""}
                      ${docRoles.length > 0 ? ` \u00B7 ${docRoles.join(", ")}` : ""}
                      ${doc.source_created_at ? ` \u00B7 ${timeAgo(doc.source_created_at)}` : ""}
                    </span>
                  </div>
                  <${PreviewThumbnail} preview=${doc.preview} documentType=${meta.documentType} className="people-doc-thumb" />
                  ${summary && summary.people?.length > 0 && html`
                    <${PeopleBubbles}
                      people=${summary.people}
                      totalCount=${summary.total}
                      maxVisible=${4}
                      excludePersonId=${id}
                    />
                  `}
                </div>
              `;
            })}
          </div>
        `;
      })()}

      <${LoadMore}
        hasMore=${documentPage.hasMore || Boolean(documentPage.error)}
        loading=${documentPage.loading || documentPage.loadingMore}
        error=${documentPage.loadMoreError ?? documentPage.error}
        onLoadMore=${documentPage.error ? documentPage.reload : documentPage.loadMore}
        label=${t("content.people.loadMoreDocuments")}
        loadingLabel=${t("content.people.loadingDocsEllipsis")}
      />
      <${ConfirmModal}
        open=${confirmDeleteRule !== null}
        title=${t("content.people.deleteRuleTitle")}
        body=${t("content.people.deleteRuleBody")}
        confirmLabel=${t("content.document.deleteBtn")}
        destructive=${true}
        onCancel=${() => setConfirmDeleteRule(null)}
        onConfirm=${performDeleteRule}
      />
      <${ConfirmModal}
        open=${!!applyNotice}
        title=${t("content.people.mergeStillApplyingTitle")}
        body=${applyNotice ?? ""}
        confirmLabel=${t("content.mergeRules.ok")}
        hideCancel=${true}
        onCancel=${() => setApplyNotice(null)}
        onConfirm=${() => setApplyNotice(null)}
      />
      <${ConfirmModal}
        open=${!!ruleAlert}
        title=${t("content.people.deleteRuleErrorTitle")}
        body=${ruleAlert ?? ""}
        confirmLabel=${t("content.mergeRules.ok")}
        hideCancel=${true}
        onCancel=${() => setRuleAlert(null)}
        onConfirm=${() => setRuleAlert(null)}
      />
    </div>
  `;
}

/**
 * Poll both sides of a freshly-created merge rule until one of them
 * has `mergedInto` set. Rule mutations kick the gateway's merge-rules
 * eval, so this typically lands within a couple of seconds. Resolves
 * true once the merge materialized, false on timeout (the periodic
 * eval still picks the rule up later) or when `isStale()` reports the
 * caller no longer cares.
 */
async function waitForMergeApplied(idA, idB, { attempts = 15, intervalMs = 1000, isStale } = {}) {
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (isStale?.()) return false;
    try {
      const [a, b] = await Promise.all([getPerson(idA), getPerson(idB)]);
      if (a.mergedInto !== null || b.mergedInto !== null) return true;
    } catch {
      // Transient fetch error — keep polling until attempts run out.
    }
  }
  return false;
}

/** Stable string capturing a person's merge state, for change polling. */
function personMergeSignature(p) {
  return JSON.stringify([p?.mergedInto ?? null, (p?.mergedFrom ?? []).map((m) => m.id).sort()]);
}

/**
 * Poll a person until their merge state differs from `beforeSignature`
 * (an unmerge landing, or a remaining rule re-applying). False on
 * timeout — e.g. deleting one of several rules can legitimately leave
 * the merge state unchanged.
 */
async function waitForPersonChange(
  personId,
  beforeSignature,
  { attempts = 8, intervalMs = 1000, isStale } = {},
) {
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (isStale?.()) return false;
    try {
      const p = await getPerson(personId);
      if (personMergeSignature(p) !== beforeSignature) return true;
    } catch {
      // Transient fetch error — keep polling until attempts run out.
    }
  }
  return false;
}

/**
 * MergePicker — modal-style search picker that lets the user pick
 * another person to merge into the current one. Picks the strongest
 * available alias (email > phone > lid > name) from each side and POSTs
 * a `kind='user'` rule. Rule creation kicks the merge-rules eval task,
 * so the merge itself applies within a few seconds; the parent view
 * polls for it via `waitForMergeApplied` and reloads.
 */
function MergePicker({ person, onClose, onMerged }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [winnerSide, setWinnerSide] = useState("a"); // "a" = current person wins
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  // Full detail of the selected target — fetched eagerly on select so
  // we can preview the resolved aliases BEFORE the user clicks confirm.
  // Without this, a misleading canonical_name (e.g. "priyanair@example.com"
  // displayed despite there being NO email alias on the row) would
  // hide what the rule actually matches on. Picker now surfaces the
  // exact (aliasType=value) tuple it'll send.
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [selectedDetailError, setSelectedDetailError] = useState(null);
  const debounceRef = useRef(null);

  function pickBestAlias(p) {
    if (!p?.aliases?.length && !p?.aliases) return null;
    const aliases = p.aliases || [];
    const order = ["email", "phone", "lid", "name"];
    for (const t of order) {
      const a = aliases.find((al) => al.aliasType === t);
      if (a) return { aliasType: a.aliasType, alias: a.alias };
    }
    // Fall back to canonicalName as a name alias. The fallback is
    // *labelled* in the preview as a "fallback" match because
    // canonical_name isn't always an authoritative identifier (e.g.
    // it can be email-shaped without there being an actual email
    // alias — which means the rule matches on a `name` value that
    // happens to look like an email).
    if (p.canonicalName) return { aliasType: "name", alias: p.canonicalName, fallback: true };
    return null;
  }

  // The "current person" preview is computed once from the prop.
  const sideAPreview = pickBestAlias(person);

  // The "target" preview updates whenever selectedDetail loads.
  const sideBPreview = selectedDetail ? pickBestAlias(selectedDetail) : null;

  function handleSearch(val) {
    setQuery(val);
    clearTimeout(debounceRef.current);
    if (!val.trim()) {
      setResults([]);
      return;
    }
    setSearching(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const data = await getPeople(val, 20);
        // Exclude the current person from the picker results.
        setResults((data.people || []).filter((p) => p.id !== person.id));
      } catch (err) {
        const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
        setError(`${err.message}${reqId}`);
      } finally {
        setSearching(false);
      }
    }, 250);
  }

  const selectionRequest = useRef(0);
  useEffect(() => () => { selectionRequest.current++; }, []);

  async function handleSelect(p) {
    const request = ++selectionRequest.current;
    setSelected(p);
    setSelectedDetail(null);
    setSelectedDetailError(null);
    try {
      const detail = await getPerson(p.id);
      if (request === selectionRequest.current) setSelectedDetail(detail);
    } catch (err) {
      if (request === selectionRequest.current) setSelectedDetailError(err.message);
    }
  }

  async function handleMerge() {
    if (!selected || !selectedDetail) return;
    setSubmitting(true);
    setError(null);
    try {
      const sideA = sideAPreview;
      const sideB = sideBPreview;
      if (!sideA || !sideB) {
        throw new Error(
          t("content.people.noUsableAliases", { side: !sideA ? t("content.people.sideThisPerson") : t("content.people.sideTargetPerson") }),
        );
      }
      // `created: false` (rule already active) is fine — the parent's
      // poll resolves immediately when the merge is already in effect.
      await createMergeRule({
        sideA: { aliasType: sideA.aliasType, alias: sideA.alias },
        sideB: { aliasType: sideB.aliasType, alias: sideB.alias },
        winnerSide,
        reason: reason || null,
      });
      onMerged({ otherPersonId: selected.id });
    } catch (err) {
      const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
      setError(`${err.message}${reqId}`);
    } finally {
      setSubmitting(false);
    }
  }

  return html`
    <div class="meta-panel meta-panel--mb-lg merge-picker">
      <div class="merge-picker-head">
        <span>${t("content.people.mergePickerTitle", { name: person.canonicalName })}</span>
        <button class="btn-secondary merge-picker-cancel" onClick=${onClose}>${t("content.memberPicker.cancel")}</button>
      </div>
      <input
        class="search-input merge-picker-search"
        type="text"
        placeholder=${t("content.people.mergePickerSearchPlaceholder")}
        aria-label=${t("content.people.mergePickerSearchAria")}
        value=${query}
        onInput=${(e) => handleSearch(e.target.value)}
        autofocus
      />
      ${searching && html`<${Loading} variant="people" label=${t("content.people.searching")} />`}
      ${results.length > 0 && html`
        <div class="merge-picker-results">
          ${results.map((r) => html`
            <button
              type="button"
              class="merge-picker-result"
              aria-pressed=${selected?.id === r.id}
              key=${r.id}
              onClick=${() => handleSelect(r)}
            >
              ${renderAvatar(r.canonicalName, "sm")}
              <span class="merge-picker-result-body">
                <span class="merge-picker-result-name">${r.canonicalName}</span>
                <span class="merge-picker-result-meta">
                  ${renderSourceStripFromIds(r.sourceIds ?? [])}
                  <span>${(r.documentCount ?? 0) === 1 ? t("content.personCard.docOne", { count: r.documentCount ?? 0 }) : t("content.personCard.docMany", { count: r.documentCount ?? 0 })} · ${(r.aliasCount ?? 0) === 1 ? t("content.personCard.aliasOne", { count: r.aliasCount ?? 0 }) : t("content.personCard.aliasMany", { count: r.aliasCount ?? 0 })}</span>
                </span>
              </span>
              <span class="merge-picker-result-check" aria-hidden="true">${selected?.id === r.id ? "✓" : ""}</span>
            </button>
          `)}
        </div>
      `}
      ${selected && html`
        <div class="merge-picker-detail">
          <div class="merge-picker-selected-label">
            ${t("content.people.selectedPrefix")}<strong>${selected.canonicalName}</strong>
          </div>
          ${selectedDetail && renderAliasChips(selectedDetail.aliases)}

          ${selectedDetailError && html`<div class="sql-error">${selectedDetailError}</div>`}
          ${!selectedDetail && !selectedDetailError && html`
            <${Loading} variant="compact" count=${2} label=${t("content.people.resolvingAliases")} />
          `}
          ${selectedDetail && html`
            <div class="merge-picker-rule-preview">
              <div class="merge-picker-rule-preview-label">${t("content.people.willCreateRule")}</div>
              <div class="merge-picker-rule-preview-tuple">
                <span class=${sideAPreview?.fallback ? "merge-picker-rule-warn--fallback" : ""}>(${sideAPreview ? `${sideAPreview.aliasType}=${sideAPreview.alias}` : "??"})</span>
                ${" \u2194 "}
                <span class=${sideBPreview?.fallback ? "merge-picker-rule-warn--fallback" : ""}>(${sideBPreview ? `${sideBPreview.aliasType}=${sideBPreview.alias}` : "??"})</span>
              </div>
              ${(sideAPreview?.fallback || sideBPreview?.fallback) && html`
                <div class="merge-picker-rule-warn">
                  ${t("content.people.fallbackAliasWarn")}
                </div>
              `}
              ${sideAPreview && sideBPreview &&
                sideAPreview.aliasType === "name" && sideBPreview.aliasType === "name" && html`
                <div class="merge-picker-rule-warn">
                  ${t("content.people.bothNameAliasWarn")}
                </div>
              `}
            </div>
          `}

          <label class="merge-picker-radio">
            <input
              type="radio"
              name="winner"
              checked=${winnerSide === "a"}
              onChange=${() => setWinnerSide("a")}
            />
            ${t("content.people.keepCanonicalPrefix")}<strong>${person.canonicalName}</strong>${t("content.people.keepCanonicalSuffix")}
          </label>
          <label class="merge-picker-radio">
            <input
              type="radio"
              name="winner"
              checked=${winnerSide === "b"}
              onChange=${() => setWinnerSide("b")}
            />
            ${t("content.people.keepCanonicalPrefix")}<strong>${selected.canonicalName}</strong>${t("content.people.keepCanonicalSuffix")}
          </label>
          <input
            class="search-input merge-picker-search"
            type="text"
            placeholder=${t("content.people.reasonPlaceholder")}
            aria-label=${t("content.people.reasonAria")}
            value=${reason}
            onInput=${(e) => setReason(e.target.value)}
          />
          ${error && html`<div class="sql-error">${error}</div>`}
          <button
            class="sql-run-btn merge-picker-confirm"
            onClick=${handleMerge}
            disabled=${submitting || !selectedDetail}
          >
            ${submitting ? t("content.people.creatingRule") : t("content.people.createMergeRule")}
          </button>
        </div>
      `}
    </div>
  `;
}

export function PeopleView({ personId, tab = "list", initialQuery = "" }) {
  if (personId) {
    return html`<${PersonDetail} key=${personId} id=${personId} />`;
  }
  const activeTab = tab === "rules" || tab === "candidates" ? tab : "list";
  function selectTab(next) {
    if (next === activeTab) return;
    if (next === "rules") return navigate("/portal/people?tab=rules");
    if (next === "candidates") return navigate("/portal/people?tab=candidates");
    return navigate("/portal/people");
  }
  return html`
    <div>
      <${TabBar}
        style="margin-bottom: 16px;"
        active=${activeTab}
        onSelect=${selectTab}
        tabs=${[
          { key: "list", label: t("content.people.tabPeople") },
          { key: "candidates", label: t("content.people.tabDuplicates") },
          { key: "rules", label: t("content.people.tabMergeRules") },
        ]}
      />
      ${activeTab === "list"
        ? html`<${PersonList} initialQuery=${initialQuery} />`
        : activeTab === "candidates"
        ? html`<${MergeCandidatesView} />`
        : html`<${MergeRulesView} />`}
    </div>
  `;
}
