// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { sourceTypeOf } from "../lib/source-id.js";
import { sourceIsExperimental, sourceLabel } from "../lib/format.js";
import { buildSourceChips } from "../lib/search-source-filter.js";
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "preact/hooks";
import {
  search,
  getSearchReadiness,
  getDocumentsPeopleBulk,
  getPeople,
  getStatus,
  getAdminSources,
  searchAgentContext,
  getDocumentSummariesBulk,
} from "../api.js";
import { SearchSourcePicker } from "../components/search-source-picker.js";
import { Loading } from "../components/loading.js";
import { LoadMore } from "../components/load-more.js";
import { ResultCard } from "../components/result-card.js";
import { ImageMatchBar } from "../components/image-match-bar.js";
import { FacetPanel } from "../components/facets.js";
import { useImageUnderstanding } from "../lib/image-understanding.js";
import { PipelineDebug } from "../components/pipeline-debug.js";
import { IndexerWarmingCard } from "../components/indexer-warming-card.js";
import { STORAGE_PREFIXES } from "../lib/storage.js";
import { t, tRich } from "../lib/i18n.js";
import { replaceUrl } from "../lib/router.js";
import { addingResults, firstLimit, nextLimit, ownerUnknown, searchComplete } from "../lib/search-paging.js";
import { SearchProvenance } from "../components/search-provenance.js";
import { provenanceForResults, provenancePanels, provenanceDocumentIds, graphContextNotice } from "../lib/search-provenance.js";

// Pull the Omnesis prefix from the shared storage module so logout's
// `clearOmnesisStorage()` and this view's cache key stay in sync — if a
// future logout helper is added, it will already cover this key.
const SEARCH_CACHE_KEY = `${STORAGE_PREFIXES[0]}search_cache`;

// Hard refresh = empty search. Browser back-nav from a doc = restore
// cached results. The Performance Navigation Timing API distinguishes
// the two: a reload returns "reload" here exactly once per page load,
// so wiping the cache at module load is enough — subsequent in-SPA
// back/forward navigations don't re-evaluate the module and keep the
// cache that was saved during the last SearchView unmount.
try {
  const navType = performance.getEntriesByType("navigation")[0]?.type;
  if (navType === "reload") {
    sessionStorage.removeItem(SEARCH_CACHE_KEY);
  }
} catch { /* performance API not available — leave cache alone */ }

function saveSearchCache(data) {
  try {
    sessionStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify(data));
  } catch { /* ignore quota errors */ }
}

function loadSearchCache() {
  try {
    const raw = sessionStorage.getItem(SEARCH_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clearSearchCache() {
  sessionStorage.removeItem(SEARCH_CACHE_KEY);
}

/**
 * Mirror the completed search in the URL without adding a history entry, so
 * the address bar can be shared or bookmarked. Only the search page's own
 * address carries a query; other paths this view answers keep theirs.
 */
function syncQueryToUrl(text, imagesOnly = false) {
  if (typeof location === "undefined") return;
  if (location.pathname !== "/portal/search" && location.pathname !== "/portal/search/") return;
  const path = text
    ? `/portal/search?q=${encodeURIComponent(text)}${imagesOnly ? "&images=1" : ""}`
    : "/portal/search";
  if (location.pathname + location.search !== path) replaceUrl(path);
}

/**
 * The search page. `initialQuery` comes from the URL (`/portal/search?q=…`),
 * so a link can open the page on a search, and `initialImagesOnly` from its
 * `images=1`, which keeps only picture matches while Image Understanding is on; each completed search is written
 * back to the URL, which then always names what the page shows.
 */
export function SearchView({ initialQuery = "", initialImagesOnly = false } = {}) {
  const cached = loadSearchCache();

  const [query, setQuery] = useState(initialQuery || cached?.query || "");
  const [verbose, setVerbose] = useState(cached?.verbose || false);
  const [results, setResults] = useState(cached?.results || null);
  const [response, setResponse] = useState(cached?.response || null);
  // Whether the results shown are the picture matches alone.
  const [imagesOnly, setImagesOnly] = useState(cached?.imagesOnly || false);
  // Whether the gateway has no more results than those shown.
  const [complete, setComplete] = useState(
    () => cached?.complete ?? searchComplete(cached?.results ?? [], firstLimit(cached?.imagesOnly)),
  );
  // Asking for more of the same results: "idle", "loading" or "failed".
  const [more, setMore] = useState("idle");
  const [peopleByDoc, setPeopleByDoc] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [completedQuery, setCompletedQuery] = useState(
    typeof cached?.response?.query?.original === "string" ? cached.response.query.original : null,
  );
  const [agentContext, setAgentContext] = useState(null);
  const [contextDocuments, setContextDocuments] = useState({});
  const [contextNotice, setContextNotice] = useState(null);
  const searchSequence = useRef(0);
  // Indexer readiness snapshot. Polled every 3s while the
  // embedder is still loading so the "warming up" banner disappears on
  // its own when the worker becomes ready.
  const [readiness, setReadiness] = useState(null);
  // Corpus-anchored examples for the empty-state syntax help — fetched
  // once at mount so the user sees `from:<their top contact>` instead
  // of `from:alice@example.com`. Falls back to generic placeholders if
  // the gateway hasn't responded yet (or the corpus is still empty).
  const [exampleAnchors, setExampleAnchors] = useState(null);
  // What the source chips are built from: the registered sources, their
  // document counts and the gateway's experimental mode. Null until loaded;
  // a failed load leaves the page without chips.
  const [chipInputs, setChipInputs] = useState(null);
  const [searchesImages, setSearchesImages] = useState(false);
  const pictures = useImageUnderstanding();
  // What the address asks for: null until the gateway says whether it can.
  const initialPictures = initialImagesOnly ? pictures : false;
  const inputRef = useRef(null);

  // The unmount snapshot reads the latest committed search state.
  const stateRef = useRef({ query, verbose, results, response, imagesOnly, complete });
  useLayoutEffect(() => {
    stateRef.current = { query, verbose, results, response, imagesOnly, complete };
  }, [query, verbose, results, response, imagesOnly, complete]);

  // Pick corpus-anchored example values once at mount. Best-effort:
  // any failure leaves `exampleAnchors` null and the help block falls
  // back to its generic placeholders, so a cold gateway / un-synced
  // corpus never blocks the empty-state from rendering.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [peopleResp, status, adminSources] = await Promise.all([
          getPeople("", 10).catch(() => ({ people: [] })),
          getStatus().catch(() => null),
          getAdminSources().catch(() => null),
        ]);
        if (cancelled) return;
        setSearchesImages(["ready", "indexing"].includes(status?.imageSearch?.state));
        if (adminSources) {
          setChipInputs({
            sources: adminSources.items ?? [],
            documentCounts: status?.documents?.bySource ?? null,
            experimental: status?.experimental === true,
          });
        }
        const topPerson = (peopleResp.people || []).find((p) => !p.isSelf) ?? null;
        const bySource = status?.documents?.bySource ?? {};
        // Prefer an account-bearing source (`<type>:<account>`), which is
        // typically more useful in a search example than an internal source.
        const ranked = Object.entries(bySource)
          .filter(([id]) => typeof id === "string")
          .sort((a, b) => (b[1] || 0) - (a[1] || 0));
        const topAccountSource = ranked.find(([id]) => id.includes(":"))?.[0] ?? null;
        const topAnySource = ranked[0]?.[0] ?? null;
        setExampleAnchors({ topPerson, topAccountSource, topAnySource });
      } catch {
        /* leave anchors null; help block falls back to placeholders */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Auto-focus search input on mount; restore scroll position from cache
  // Save scroll position + state to sessionStorage on unmount
  useLayoutEffect(() => {
    inputRef.current?.focus();
    let restoreScrollFrame;
    if (cached?.scrollY != null && (!initialQuery || initialQuery === cached?.query)) {
      restoreScrollFrame = requestAnimationFrame(() => window.scrollTo(0, cached.scrollY));
    }
    // Backfill people-bubbles when restoring from cache (the bubble
    // map isn't persisted). Fire-and-forget; bubbles are optional.
    if (cached?.results?.length) {
      const ids = cached.results.map((r) => r.documentId).filter(Boolean);
      if (ids.length > 0) {
        getDocumentsPeopleBulk(ids)
          .then((bulk) => setPeopleByDoc(bulk.docs ?? {}))
          .catch(() => {});
      }
    }
    return () => {
      if (restoreScrollFrame !== undefined) cancelAnimationFrame(restoreScrollFrame);
      searchSequence.current++;
      const s = stateRef.current;
      if (s.results) {
        saveSearchCache({ query: s.query, verbose: s.verbose, results: s.results, response: s.response, imagesOnly: s.imagesOnly, complete: s.complete, scrollY: window.scrollY });
      }
    };
  }, []);

  const doSearch = useCallback(async (text, v, picturesOnly = false) => {
    if (!text.trim()) return;
    const sequence = ++searchSequence.current;
    setLoading(true);
    setError(null);
    setCompletedQuery(null);
    setMore("idle");
    setAgentContext(null);
    setContextDocuments({});
    setContextNotice(null);
    // Capability belongs to this request epoch; do not reuse a previous grant.
    setReadiness((current) => ({ ...current, agentContextAvailable: false }));
    getSearchReadiness()
      .then((current) => { if (sequence === searchSequence.current) setReadiness(current); })
      .catch(() => {});
    try {
      const res = await search(text, { verbose: v, ...(picturesOnly ? { imagesOnly: true, limit: firstLimit(true) } : {}) });
      if (sequence !== searchSequence.current) return;
      const isComplete = searchComplete(res.results || [], firstLimit(picturesOnly));
      setResponse(res);
      setResults(res.results || []);
      setComplete(isComplete);
      setImagesOnly(picturesOnly);
      setCompletedQuery(text);
      syncQueryToUrl(text, picturesOnly);
      setPeopleByDoc({});
      saveSearchCache({ query: text, verbose: v, results: res.results || [], response: res, imagesOnly: picturesOnly, complete: isComplete, scrollY: 0 });
      const ids = (res.results || []).map((x) => x.documentId).filter(Boolean);
      if (ids.length > 0) {
        getDocumentsPeopleBulk(ids)
          .then((bulk) => { if (sequence === searchSequence.current) setPeopleByDoc(bulk.docs ?? {}); })
          .catch(() => {});
      }
    } catch (err) {
      if (sequence !== searchSequence.current) return;
      console.error("Search error:", err);
      // Keep the prior results null so we don't show a misleading
      // "No results found" when the backend actually failed. The UI
      // renders the error banner instead.
      setResults(null);
      setResponse(null);
      // Surface the X-Request-Id (first 8 chars) so the user can
      // copy-paste it when filing a bug. The id flows through from
      // `request()` in api.js.
      const message = err instanceof Error ? err.message : String(err);
      const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
      setError(`${message}${reqId}`);
      clearSearchCache();
    } finally {
      if (sequence === searchSequence.current) setLoading(false);
    }
  }, []);

  // The gateway ranks a longer list each time; what is already on the page
  // keeps its place, and only the results it did not have are added.
  async function loadMore() {
    if (complete || more === "loading" || loading || !completedQuery) return;
    const sequence = searchSequence.current;
    const limit = nextLimit(results);
    setMore("loading");
    try {
      const res = await search(completedQuery, { verbose, limit, ...(imagesOnly ? { imagesOnly: true } : {}) });
      if (sequence !== searchSequence.current) return;
      const next = addingResults(results, res.results || [], limit);
      setResults(next.results);
      setComplete(next.complete);
      setMore("idle");
      const ids = next.added.map((result) => result.documentId).filter(Boolean);
      const bulk = await getDocumentsPeopleBulk(ids).catch(() => null);
      if (bulk?.docs && sequence === searchSequence.current) setPeopleByDoc((shown) => ({ ...shown, ...bulk.docs }));
    } catch (err) {
      if (sequence !== searchSequence.current) return;
      console.error("Loading more results failed:", err);
      setMore("failed");
    }
  }

  // A query in the URL that the page does not already show is searched, on
  // arrival and when a link changes it while the page is open.
  useEffect(() => {
    const shown = stateRef.current;
    if (!initialQuery || initialPictures === null) return;
    if (initialQuery === shown.response?.query?.original && initialPictures === shown.imagesOnly) return;
    setQuery(initialQuery);
    doSearch(initialQuery, shown.verbose, initialPictures);
  }, [initialQuery, initialPictures]);

  // Results kept from while Image Understanding was on are searched again
  // once it is off, since pictures may have found some of them.
  useEffect(() => {
    const { response: kept, imagesOnly: keptPictures, verbose: v } = stateRef.current;
    const text = kept?.query?.original;
    if (pictures === false && text && (keptPictures || kept.imageMatches !== undefined)) doSearch(text, v);
  }, [pictures]);

  // Diagnostic context is never cached. A capability change or a newer search
  // invalidates the in-flight response before it can attach to another query.
  const hasResults = Boolean(results?.length);
  useEffect(() => {
    let cancelled = false;
    const sequence = searchSequence.current;
    setAgentContext(null);
    setContextDocuments({});
    setContextNotice(null);
    if (readiness?.agentContextAvailable === true && completedQuery && hasResults) {
      searchAgentContext(completedQuery)
        .then(async (context) => {
          if (cancelled || sequence !== searchSequence.current) return;
          let documents = {};
          try {
            documents = (await getDocumentSummariesBulk(provenanceDocumentIds(context))).docs || {};
          } catch { /* Missing summaries retain linked document placeholders. */ }
          if (!cancelled && sequence === searchSequence.current) {
            setContextDocuments(documents);
            setAgentContext(context);
          }
        })
        .catch((err) => {
          if (!cancelled && sequence === searchSequence.current) {
            setContextNotice(graphContextNotice(err));
            if ([403, 404, 405].includes(err?.status)) {
              setReadiness((current) => ({ ...current, agentContextAvailable: false }));
            }
          }
        });
    }
    return () => { cancelled = true; };
  }, [completedQuery, hasResults, readiness?.agentContextAvailable]);
  const provenanceByDoc = useMemo(() => provenanceForResults(agentContext, results ?? []), [agentContext, results]);

  function handleSubmit(e) {
    e.preventDefault();
    // Other words are a new search, which starts from every kind of result.
    doSearch(query, verbose, imagesOnly && query === completedQuery);
  }

  // A chip edits the query text. With a blank query it only sets the token,
  // as typing it would, and the search runs when the operator submits;
  // otherwise the edited query is searched straight away.
  function handleSourceQuery(next) {
    setQuery(next);
    if (!next.trim()) {
      // Clearing the last filter must also retire an in-flight filter-only search.
      searchSequence.current++;
      setLoading(false);
      setResults(null);
      setResponse(null);
      setError(null);
      setCompletedQuery(null);
      clearSearchCache();
      syncQueryToUrl("");
    } else if (query.trim()) {
      doSearch(next, verbose, imagesOnly);
    }
  }

  function handleFilter(filterType, value) {
    const prefix = filterType === "type" ? "type:" : "source:";
    const newQuery = `${query.trim()} ${prefix}${value}`;
    setQuery(newQuery);
    doSearch(newQuery, verbose, imagesOnly);
  }

  // Readiness polling. Only runs while the worker is not yet ready —
  // stops once it reports ready/failed/disabled so we don't hammer the
  // endpoint forever.
  useEffect(() => {
    let cancelled = false;
    let timer = null;
    const tick = async () => {
      const sequence = searchSequence.current;
      try {
        const r = await getSearchReadiness();
        if (cancelled) return;
        if (sequence === searchSequence.current) setReadiness(r);
        if (r?.indexer?.status === "loading-model" || r?.indexer?.status === "spawning") {
          timer = setTimeout(tick, r?.indexer?.status === "loading-model" ? 1000 : 3000);
        }
      } catch {
        if (cancelled) return;
        timer = setTimeout(tick, 5000);
      }
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const hasSearched = results !== null;
  const sourceChips = chipInputs
    ? buildSourceChips({ ...chipInputs, isExperimental: sourceIsExperimental, label: sourceLabel })
    : [];
  const contextPanels = readiness?.agentContextAvailable === true
    ? provenancePanels(results, provenanceByDoc)
    : Object.create(null);

  return html`
    <div class="search-view">
      <form class="search-bar" onSubmit=${handleSubmit}>
        <div class="search-input-wrap">
          <input
            ref=${inputRef}
            class="search-input"
            type="text"
            placeholder=${t("content.search.placeholder")}
            aria-label=${t("content.search.queryAria")}
            value=${query}
            onInput=${(e) => setQuery(e.target.value)}
          />
          <button
            type="submit"
            class="search-submit"
            disabled=${loading || !query.trim()}
            title=${t("content.search.submitTitle")}
          >
            ${loading ? html`<span class="spinner"></span>` : t("content.search.submitBtn")}
          </button>
        </div>
        <div class="search-controls">
          ${sourceChips.length > 0 && html`<${SearchSourcePicker} chips=${sourceChips} query=${query} onEdit=${handleSourceQuery} />`}
          <label class="toggle-label">
            <input type="checkbox" checked=${verbose} onChange=${(e) => setVerbose(e.target.checked)} />
            ${t("content.search.showDiagnostics")}
          </label>
        </div>
      </form>

      <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">${loading ? t("content.search.searchingStatus") : !error && hasSearched ? t("content.search.resultsFoundSr", { count: results?.length ?? 0 }) : ""}</div>
      <${IndexerWarmingCard} readiness=${readiness} imageSearch=${searchesImages} />

      ${!loading && error && html`
        <div class="search-error" role="alert">
          <div class="search-error-title">${t("content.search.failedTitle")}</div>
          <div class="search-error-message">${error}</div>
          <button class="search-error-retry" onClick=${() => doSearch(query, verbose, imagesOnly)}>
            ${t("content.search.retry")}
          </button>
        </div>
      `}

      ${loading && html`<${Loading} label=${null} />`}

      ${pictures && !loading && !error && hasSearched && html`<${ImageMatchBar}
        response=${response}
        imagesOnly=${imagesOnly}
        onChange=${(next) => { setQuery(completedQuery ?? query); doSearch(completedQuery ?? query, verbose, next); }}
      />`}

      ${!loading && !error && hasSearched && results.length === 0 && html`
        <div class="empty-state">
          <h2>${t("content.search.noResultsTitle")}</h2>
          <p>${ownerUnknown(response)
            ? tRich("content.search.ownerUnknown", { people: html`<a href="/portal/people">${t("nav.label.people")}</a>` })
            : t("content.search.noResultsBody")}</p>
        </div>
      `}

      ${!loading && !hasSearched && html`
        <${SearchHelp} anchors=${exampleAnchors} onSearch=${(text) => { setQuery(text); doSearch(text, verbose); }} />
      `}

      ${!loading && results && results.length > 0 && html`
        <div>
          ${verbose && response && html`<${PipelineDebug} response=${response} />`}
          ${contextNotice && html`<p class="search-context-notice" role="status">${contextNotice}</p>`}
          <div class="results-count">${!complete
            ? t("content.search.resultsFirst", { count: results.length })
            : results.length === 1 ? t("content.search.resultOne", { count: results.length }) : t("content.search.resultMany", { count: results.length })}</div>
          <div class="results-layout">
            <div class="result-list">
              ${results.map((r) => html`
                <div class="search-result-with-context" key=${r.documentId}>
                <${ResultCard}
                  result=${r}
                  query=${query}
                  verbose=${verbose}
                  peopleSummary=${peopleByDoc[r.documentId]}
                />
                ${contextPanels[r.documentId] && !contextPanels[r.documentId].repeated && html`<${SearchProvenance} provenance=${contextPanels[r.documentId].provenance} documents=${contextDocuments} panelId=${contextPanels[r.documentId].panelId} resultDocumentId=${r.documentId} />`}

                </div>
              `)}
              <${LoadMore}
                hasMore=${!complete && Boolean(completedQuery)}
                loading=${more === "loading"}
                error=${more === "failed" ? t("content.search.moreFailed") : null}
                onLoadMore=${loadMore}
                label=${t("content.search.loadMore")}
              />
            </div>
            <${FacetPanel} results=${results} onFilter=${handleFilter} />
          </div>
        </div>
      `}
    </div>
  `;
}

/**
 * Pick a person email-alias if one exists. Falls back to the canonical
 * name. Used to render two `from:` examples — one with the bare name
 * (substring match on the people graph's `name`-type aliases) and one
 * with the full email (exact match on `email`-type aliases), so the
 * help text demonstrates that both work.
 */
function pickPersonEmail(person) {
  if (!person?.aliases) return null;
  const emailAlias = person.aliases.find((a) => a.aliasType === "email");
  return emailAlias?.alias ?? null;
}

/**
 * Empty-state syntax help. Every example is corpus-anchored when the
 * gateway returns enough data (top non-self person for `from:`,
 * top account-bearing source for `source:`); falls back to generic
 * placeholders while the fetch is in flight or on a cold corpus.
 *
 * The list intentionally covers a broad set of filter shapes; more may
 * be added over time (negation, `has:`, `is:`, person-graph traversal,
 * etc.).
 */
function SearchHelp({ anchors, onSearch }) {
  const person = anchors?.topPerson ?? null;
  // Pick a one-word name fragment (the people graph does a
  // case-insensitive substring match on `name`-type aliases, so a
  // first name is enough). Fall back to a non-loaded placeholder
  // that's clearly a placeholder ("Sarah"), not a real corpus value.
  const firstName = person?.canonicalName?.split(/\s+/)?.[0] ?? "Sarah";
  const fullName = person?.canonicalName ?? "Sarah Connor";
  const email = pickPersonEmail(person) ?? "sarah@work.com";
  const fullSource = anchors?.topAccountSource ?? "gmail:user@example.com";
  // Derive a bare-type example by stripping the account half off the
  // top account-bearing source. Defaults to `gmail` so users always
  // see how the bare form looks even on a fresh gateway.
  const bareType = sourceTypeOf(fullSource) || "gmail";

  return html`
    <div class="search-start">
      <h2>${t("content.search.helpTitle")}</h2>
      <p>${t("content.search.helpSubtitle")}</p>
      <div class="search-examples">
        ${[
          { text: 'after:"last week"', label: t("content.search.exLastWeek") },
          { text: `from:${firstName}`, label: t("content.search.exFromPerson", { name: firstName }) },
          { text: "type:note", label: t("content.search.exYourNotes") },
        ].map((example) => html`<button type="button" class="search-example" onClick=${() => onSearch(example.text)}>${example.label}</button>`)}
      </div>
      <details><summary>${t("content.search.syntaxSummary")}</summary>
      <dl class="syntax-help">
        <dt>from:${firstName}</dt>
        <dd>${t("content.search.syntaxFromName")}</dd>
        <dt>from:${email}</dt>
        <dd>${tRich("content.search.syntaxFromEmail", { phone: html`<code>+15551234567</code>`, me: html`<code>me</code>` })}</dd>
        <dt>to:me</dt>
        <dd>${t("content.search.syntaxToMe")}</dd>
        <dt>with:"${fullName}"</dt>
        <dd>${t("content.search.syntaxWith")}</dd>
        <dt>from:alice to:bob</dt>
        <dd>${t("content.search.syntaxAnd")}</dd>
        <dt>type:email</dt>
        <dd>${t("content.search.syntaxTypePrefix")}<code>email</code>, <code>event</code>, <code>note</code>, <code>conversation</code>, <code>file</code>, <code>attachment</code>, <code>task</code>, <code>contact</code>, <code>bookmark</code>, <code>webpage</code>, <code>browsing-history</code>, <code>activity</code>, <code>document</code>, <code>reminder</code>, <code>project</code></dd>
        <dt>source:${fullSource}</dt>
        <dd>${t("content.search.syntaxSourceFull")}</dd>
        <dt>source:${bareType}</dt>
        <dd>${t("content.search.syntaxSourceBare", { type: bareType })}</dd>
        <dt>source:google</dt>
        <dd>${t("content.search.syntaxProvider")}</dd>
        <dt>after:"last week"</dt>
        <dd>${t("content.search.syntaxAfterPrefix")}<code>today</code>, <code>yesterday</code>, <code>"last month"</code>, <code>"last year"</code></dd>
        <dt>before:2024-01-01</dt>
        <dd>${t("content.search.syntaxBeforePrefix")}<code>YYYY-MM-DD</code>${t("content.search.syntaxBeforeSuffix")}</dd>
        <dt>#INBOX</dt>
        <dd>${t("content.search.syntaxTagPrefix")}<code>tag:work</code>${t("content.search.syntaxTagSuffix")}</dd>
      </dl>
      <p class="syntax-help-hint">
        ${t("content.search.syntaxHint1")}<code>from:alice from:bob</code>${t("content.search.syntaxHint2")}<code>AND</code>/<code>OR</code>/<code>NOT</code>${t("content.search.syntaxHint3")}
      </p>
      </details>
    </div>
  `;
}
