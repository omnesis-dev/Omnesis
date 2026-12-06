// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { BrainSplitView, InspectorClose } from "./cognition-layout.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { KnowledgeInfiniteScroll } from "./knowledge-infinite-scroll.js";
import { annotationLifecycle } from "./knowledge-annotation-state.js";
import { useEffect, useState, useRef } from "preact/hooks";
import {
  getKnowledgeLibrary,
  getKnowledgeLibraryRetirement,
  getKnowledgeNode,
  getKnowledgeHistory,
  getDocumentSummariesBulk,
} from "../api.js";
import {
  KnowledgeDetail,
  knowledgePath,
  knowledgeKinds,
  kindLabel,
  dateLabel,
  readable,
} from "./knowledge-reader.js";
export { KnowledgeDetail, knowledgeReferenceHref } from "./knowledge-reader.js";

import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { extractKnowledgeReferences } from "./knowledge-claim-markdown.js";
import { navigate, replaceUrl, replaceRoute } from "../lib/router.js";
import {
  LoopContext,
  LoopActivity,
  loopDeadlineLabel,
  sortLibraryLoops,
} from "./knowledge-loop-library.js";

import { KnowledgeSubjectContext } from "./knowledge-subject-context.js";
import { ObservationDetail, libraryStatusOptions, libraryStateLabel, RetirementMetadata, RetiredLoopDetail } from "./knowledge-canonical-library.js";

const preview = (text) =>
  String(text ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*`_]/g, "")
    .trim();
export function knowledgeSelectionHref(id, kind = "", status = "all", entryKind = "") {
  const path = id ? knowledgePath(id) : "/portal/debug/brain/knowledge";
  const query = new URLSearchParams();
  if (kind) query.set("kind", kind);
  if (id && !kind && ["loop", "observation"].includes(entryKind)) query.set("entryKind", entryKind);
  if (["loop", "observation"].includes(kind) && status !== "all") query.set("status", status);
  return path + (query.size ? `?${query}` : "");
}

/** Preserve normal new-tab actions while ordinary selections reuse the mounted library. */
export function navigateKnowledgeSelection(event) {
  if (
    event.defaultPrevented ||
    (event.button != null && event.button !== 0) ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href"));
}

/** Compact catalogue row; canonical subject links remain siblings of the selection link. */
export function PageCard({ node, selectedId, kind, status }) {
  const lifecycle = annotationLifecycle(node);
  const annotationNote = ["person_annotation", "doc_annotation"].includes(node.kind);
  const canonical = ["loop", "observation"].includes(node.kind);
  const state = canonical ? libraryStateLabel(node) : lifecycle.join(" · ") || (node.validity === "stale" ? "Needs review" : node.validity === "current" ? "Current" : "");
  const summary = preview(node.plainText);
  const classes = `kn-card kn-catalog-row ${selectedId === node.id ? "is-selected" : ""}`;
  const content = html`<span class="kn-row-main">
      <h3 title=${node.title}><${KnowledgeIcon} kind=${node.kind} />${node.title || "Untitled entry"}</h3>
      ${summary && html`<span class="kn-row-preview" title=${summary}>${summary.slice(0, 160)}</span>`}
    </span>
    <span class="kn-row-kind">${kindLabel(node.kind)}</span>
    <span class=${`kn-row-state${node.validity === "stale" || lifecycle.length ? " kn-row-state--review" : ""}`}>${state || "—"}${canonical && node.validity === "stale" && html`<span class="kn-row-review">Needs review</span>`}</span>
    <span class="kn-row-context">
      ${node.kind === "loop" && html`${node.canonicalFields?.deadline && html`<span>${loopDeadlineLabel(node.canonicalFields.deadline)}</span>`}${typeof node.canonicalFields?.importance === "number" && html`<span>Importance ${Math.round(node.canonicalFields.importance * 100)}%</span>`}`}
      ${node.kind === "observation" && node.canonicalFields?.closeReason && html`<span>${readable(node.canonicalFields.closeReason)}</span>`}
      <${RetirementMetadata} node=${node} />
    </span>
    <time class="kn-card-date" title=${node.kind === "observation" ? `Created ${dateLabel(node.canonicalFields?.createdAt)}` : `Updated ${dateLabel(node.updatedAt)}`}>
      ${dateLabel(node.kind === "observation" ? node.canonicalFields?.createdAt : node.updatedAt)}
    </time>`;
  const link = html`<a class=${annotationNote ? "kn-card-link kn-catalog-link" : `${classes} kn-catalog-link`}
    href=${knowledgeSelectionHref(node.id, kind, status, node.kind)} onClick=${navigateKnowledgeSelection}
    aria-current=${selectedId === node.id ? "page" : undefined}>${content}</a>`;
  return annotationNote ? html`<article class=${classes}>${link}<${KnowledgeSubjectContext} node=${node} /></article>` : link;
}
export function KnowledgeTab({ selectedId, developer = false }) {
  const listRef = useRef(null);
  const workspaceRef = useRef(null);
  const readerRef = useRef(null);
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return undefined;
    const resize = () => workspace.style.setProperty("--kn-workspace-height", `${Math.max(240, window.innerHeight - workspace.getBoundingClientRect().top - 20)}px`);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(workspace.parentElement);
    window.addEventListener("resize", resize);
    return () => { observer.disconnect(); window.removeEventListener("resize", resize); };
  }, []);
  useEffect(() => { if (readerRef.current) readerRef.current.scrollTop = 0; }, [selectedId]);
  const routeSearch = window.location.search;
  const requestedKind = new URLSearchParams(routeSearch).get("kind");
  const routeKind = /\/cognition\/loops(?:\/|$)/.test(window.location.pathname)
    ? "loop"
    : knowledgeKinds.some(([value]) => value === requestedKind)
      ? requestedKind
      : "";
  // A canonical detail hint must not narrow the surrounding Library filter.
  const entryKind = new URLSearchParams(routeSearch).get("entryKind");
  const detailKind = ["loop", "observation"].includes(entryKind) ? entryKind : routeKind;
  const [showSummaries, setShowSummaries] = useState(false);
  const [kind, setKind] = useState(routeKind),
    [query, setQuery] = useState(""),
    [validity, setValidity] = useState("");
  const requestedStatus = new URLSearchParams(routeSearch).get("status") ?? (new URLSearchParams(routeSearch).get("view") === "retired" ? "retired" : "all");
  const [loopState, setLoopState] = useState(requestedStatus),
    [loopSort, setLoopSort] = useState("updated");
  const [detail, setDetail] = useState(null),
    [detailError, setDetailError] = useState("");
  const [references, setReferences] = useState({});
  const [detailMissing, setDetailMissing] = useState(false);
  const [canonicalLoopId, setCanonicalLoopId] = useState(null);
  const [selectedClaim, setSelectedClaim] = useState(null);
  const [refresh, setRefresh] = useState(0),
    [activeTab, setActiveTab] = useState("overview");
  const page = useCursorPage({
    resetKey: JSON.stringify([kind, loopState, refresh]),
    pageSize: 30,
    staleCursorBehavior: "preserve",
    loadPage: ({ limit, cursor }) => getKnowledgeLibrary({ kind: kind || undefined, limit, cursor, consistency: "live",
      ...(["loop", "observation"].includes(kind) && loopState !== "all" ? { status: loopState } : {}) }),
  });
  const loading = page.loading;
  const error = page.error?.message ?? "";
  useEffect(() => {
    setKind(routeKind);
    setLoopState(requestedStatus);
  }, [selectedId, routeSearch]);
  useEffect(() => {
    const params = new URLSearchParams(routeSearch);
    const claim = params.get("claim");
    setSelectedClaim(claim);
    const tab = params.get("tab");
    setActiveTab(
      params.has("field")
        ? "advanced"
        : params.has("claim")
          ? "overview"
          : ["connections", "history", "advanced"].includes(tab)
            ? tab
            : "overview",
    );
  }, [selectedId, routeSearch]);
  function selectClaim(id) {
    setSelectedClaim(id);
    setActiveTab("overview");
    const params = new URLSearchParams(window.location.search);
    params.delete("field");
    params.set("tab", "overview");
    if (id) params.set("claim", id);
    else params.delete("claim");
    replaceUrl(
      `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`,
    );
  }
  function selectTab(tab) {
    setActiveTab(tab);
    const params = new URLSearchParams(window.location.search);
    params.set("tab", tab);
    if (tab !== "overview") {
      params.delete("claim");
      setSelectedClaim(null);
    }
    if (tab !== "advanced") params.delete("field");
    replaceUrl(`${window.location.pathname}?${params}${window.location.hash}`);
  }
  useEffect(() => {
    let alive = true;
    setDetail(null);
    setCanonicalLoopId(null);
    setDetailError("");
    setDetailMissing(false);
    setReferences({});
    if (selectedId)
      (selectedId.startsWith("retired-loop:") ? getKnowledgeLibraryRetirement(selectedId) : getKnowledgeNode(selectedId))
        .then(async (node) => {
          if (!alive) return;
          setDetail({ node, history: [], historyLoading: node.libraryType !== "retired-loop" });
          if (node.libraryType === "retired-loop") return;
          const historyItems = await getKnowledgeHistory(selectedId)
            .then((history) => {
              if (alive)
                setDetail((value) => ({ ...value, history: history.items, historyLoading: false }));
              return history.items;
            })
            .catch(() => {
              if (alive)
                setDetail((value) => ({ ...value, historyLoading: false, historyError: true }));
              return [];
            });
          if (!alive) return;
          const refs = [
            ...new Set([
              ...(node.dependencies ?? []).map((dep) => dep.ref),
              ...extractKnowledgeReferences(node.markdown ?? node.plainText ?? ""),
              ...historyItems.flatMap((item) => extractKnowledgeReferences(item.plainText ?? "")),
            ]),
          ].slice(0, 256);
          const sources = refs
            .filter((ref) => ref.startsWith("source:"))
            .map((ref) => ref.slice(7).split("#")[0]);
          const ids = [
            ...new Set([
              ...refs
                .filter((ref) => !ref.startsWith("source:"))
                .map((ref) => ref.split(":").slice(1).join(":").split("#")[0]),
            ]),
          ].slice(0, 24);
          const [documents, related] = await Promise.all([
            getDocumentSummariesBulk([...new Set(sources)].slice(0, 100)).catch(() => ({
              docs: {},
            })),
            Promise.allSettled(ids.map((id) => getKnowledgeNode(id))),
          ]);
          if (!alive) return;
          const refMetadata = {};
          for (const [id, doc] of Object.entries(documents.docs ?? {}))
            for (const ref of refs)
              if (ref.split("#")[0] === `source:${id}`) {
                refMetadata[ref] = { kind: "source", sourceId: doc.source_id, title: doc.title };
              }
          related.forEach((result) => {
            if (result.status !== "fulfilled") return;
            const item = result.value;
            refMetadata[`node:${item.id}`] = { kind: item.kind, title: item.title };
            for (const ref of refs)
              if (ref.split("#")[0].split(":").slice(1).join(":") === item.id) {
                refMetadata[ref] = { kind: item.kind, title: item.title };
              }
          });
          setReferences(refMetadata);
        })
        .catch((failure) => {
          if (alive) {
            setDetailError(failure.message);
            setDetailMissing(failure.status === 404);
          }
        });
    return () => {
      alive = false;
    };
  }, [selectedId, refresh]);
  function catalogueFilterPath(status = loopState) {
    const params = new URLSearchParams(window.location.search);
    for (const key of ["view", "entryKind", "tab", "claim", "field"]) params.delete(key);
    if (kind) params.set("kind", kind); else params.delete("kind");
    if (["loop", "observation"].includes(kind) && status !== "all") params.set("status", status);
    else params.delete("status");
    return `/portal/debug/brain/knowledge${params.size ? `?${params}` : ""}`;
  }
  function selectStatus(next) {
    if (next === loopState) return;
    setLoopState(next);
    const path = catalogueFilterPath(next);
    if (selectedId) replaceRoute(path); else replaceUrl(path);
  }
  function selectValidity(next) {
    if (next === validity) return;
    setValidity(next);
    if (selectedId) replaceRoute(catalogueFilterPath());
  }
  function selectKind(next) {
    if (next === kind) return;
    setKind(next);
    setLoopState("all");
    setValidity("");
    const params = new URLSearchParams(window.location.search);
    for (const key of ["status", "view", "entryKind", "tab", "claim", "field"]) params.delete(key);
    if (next) params.set("kind", next); else params.delete("kind");
    const path = `${selectedId ? "/portal/debug/brain/knowledge" : window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`;
    if (selectedId) replaceRoute(path); else replaceUrl(path);
  }
  const filtered = (kind === "loop" ? sortLibraryLoops(page.items, loopSort) : page.items).filter(
    (node) =>
      (["loop", "observation"].includes(kind) || !validity || node.validity === validity) &&
      (!query ||
        `${node.title} ${node.plainText ?? ""}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())),
  );
  return html`<div class=${`knowledge-library kn-library-page ${selectedId ? "has-selection" : ""}${showSummaries ? " kn-show-summaries" : ""}`}>
    <header class="kn-header">
      <div>
        <h1>Knowledge library</h1>
        <p>Inspect maintained understanding, claim evidence, and the history behind each entry.</p>
      </div>
    </header>
        <div class="kn-library-tools">
          <label class="kn-search"><span>Search</span><input
              type="search"
              aria-label="Search entries"
              placeholder="Search entries…"
              aria-describedby=${query && page.hasMore ? "kn-search-scope" : undefined}
              value=${query}
              onInput=${(event) => setQuery(event.target.value)}
          /></label>
          <div class="kn-filters">
            <label class="kn-filter-control"><span>Type</span><select class="kn-type-select"
              aria-label="Knowledge type"
              value=${kind}
              onChange=${(event) => selectKind(event.target.value)}
            >
              ${knowledgeKinds.map(
                ([value, label]) => html`<option value=${value}>${label}</option>`,
              )}</select></label>${!["loop", "observation"].includes(kind) &&
            html`<label class="kn-filter-control"><span>Status</span><select
              aria-label="Page status"
              value=${validity}
              onChange=${(event) => selectValidity(event.target.value)}
            >
              <option value="">Any status</option>
              <option value="current">Up to date with linked evidence</option>
              <option value="stale">Needs review</option>
            </select></label>`}
            ${["loop", "observation"].includes(kind) && html`<label class="kn-filter-control"><span>Status</span><select
                aria-label=${kind === "observation" ? "Observation status" : "Loop status"}
                value=${loopState}
                onChange=${(event) => selectStatus(event.target.value)}
              >${libraryStatusOptions(kind).map(([value, label]) => html`<option value=${value}>${label}</option>`)}</select></label>`}
            ${kind === "loop" && html`<label class="kn-filter-control kn-sort-control"><span>Sort</span><select
                aria-label="Sort loops"
                value=${loopSort}
                onChange=${(event) => setLoopSort(event.target.value)}
              >
                <option value="updated">Recently updated</option>
                <option value="deadline">Soonest deadline</option>
                <option value="importance">Highest importance</option>
              </select></label>`}
          </div>
          ${!selectedId && html`<button class="kn-button kn-summary-toggle" aria-pressed=${showSummaries} onClick=${() => setShowSummaries((value) => !value)}>Show summaries</button>`}
        </div>
    <div class="kn-catalog-status"><p class="kn-caption" role="status">${page.loaded ? html`<strong>${filtered.length}</strong> ${query ? (filtered.length === 1 ? "matching entry" : "matching entries") : (filtered.length === 1 ? "entry" : "entries")}${page.hasMore ? " · more available" : ""}` : error ? "Entries unavailable" : "Loading entries…"}</p>
      ${query && page.hasMore && html`<p class="kn-caption" id="kn-search-scope">Search covers this part of the library. Continue scrolling to include more entries.</p>`}
    </div>
    <${BrainSplitView} selected=${Boolean(selectedId)} className="kn-workspace" frameRef=${workspaceRef}>
      <aside class="kn-library" aria-label="Knowledge library">
        ${error &&
        html`<div class="kn-error" role="alert">
          <strong>Knowledge could not be loaded</strong>
          <p>${error}</p>
          <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>Retry</button>
        </div>`}
        <div class="kn-catalog-head" aria-hidden="true"><span>Entry</span><span>Type</span><span>State</span><span>Context</span><span>Updated / created</span></div>
        <nav class="kn-card-list" aria-label="Knowledge pages" ref=${listRef}>
          ${filtered.map(
            (node) =>
              html`<${PageCard}
                key=${node.id}
                node=${node}
                selectedId=${selectedId}
                kind=${kind}
                status=${loopState}
              />`,
          )}${loading &&
          html`<div class="kn-loading" role="status">
            <span></span><span></span>
            <p>Loading your knowledge…</p>
          </div>`}${!loading &&
          !error &&
          !filtered.length &&
          html`<div class="kn-empty kn-empty-small">
            <h3>
              ${query || validity || kind ? "No matching entries" : "Your knowledge starts here"}
            </h3>
            <p>
              ${query || validity || kind
                ? "Clear the search and filters, or continue scrolling to include more entries."
                : "As the Brain learns from your sources, its pages and notes will appear here."}
            </p>
            ${(query || validity || kind) &&
            html`<button
              class="kn-button"
              onClick=${() => {
                setQuery("");
                setKind("");
                setValidity("");
                setLoopState("all");
                const parameters = new URLSearchParams(window.location.search);
                parameters.delete("kind");
                parameters.delete("status");
                parameters.delete("view");
                replaceUrl(
                  `${window.location.pathname}${parameters.size ? `?${parameters}` : ""}${window.location.hash}`,
                );
              }}
            >
              Clear filters
            </button>`}
          </div>`}
          ${page.hasMore && !page.loadMoreError && html`<button type="button" class="kn-button kn-load-more" disabled=${page.loading || page.loadingMore} onClick=${page.loadMore}>${page.loadingMore ? "Loading entries…" : "Load more entries"}</button>`}
          <${KnowledgeInfiniteScroll} page=${page} listRef=${listRef} resetKey=${JSON.stringify([kind, loopState, query, validity, refresh])} />
        </nav>
      </aside>
      <main class="kn-reading-pane" ref=${readerRef}>
        ${selectedId
          ? html`<div class="brain-inspector-toolbar kn-inspector-toolbar"><${InspectorClose} href=${knowledgeSelectionHref(null, kind, loopState)} label="Close document" /></div>${(!detail && detailKind === "loop" && !selectedId.startsWith("retired-loop:")) &&
              html`<${LoopContext}
                id=${selectedId}
                refresh=${refresh}
                onReady=${setCanonicalLoopId}
                synthesisText=${detail?.node?.plainText ?? null}
              />`}${detailError
                ? detailKind === "observation" ? html`<${ObservationDetail} id=${selectedId} />` : detailKind === "loop" && detailMissing
                  ? html`<div class="kn-empty">
                      <h2>No synthesis available</h2>
                      <p>
                        Read the canonical outcome and its activity above. This outcome may not have
                        a synthesis page.
                      </p>
                    </div>`
                  : html`<div class="kn-empty kn-error" role="alert">
                      <h2>This page could not be opened</h2>
                      <p>It may have been removed or access may have changed.</p>
                      <p class="kn-caption">${detailError}</p>
                      <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>
                        Retry
                      </button>
                    </div>`
                : detail
                  ? detail.node.libraryType === "retired-loop" ? html`<${RetiredLoopDetail} node=${detail.node} developer=${developer} />` : html`<${KnowledgeDetail}
                        ...${detail}
                        references=${references}
                        headerContent=${detail.node.kind === "loop" && html`<${LoopContext}
                          id=${selectedId}
                          refresh=${refresh}
                          onReady=${setCanonicalLoopId}
                          synthesisText=${detail.node.plainText ?? null}
                          embedded
                        />`}
                        overviewRenderer=${detail.node.kind === "observation" ? (content) => html`<${ObservationDetail} id=${selectedId} content=${content} embedded />` : null}
                        overviewContent=${detail.node.kind === "loop" && html`<${LoopActivity}
                          id=${selectedId} refresh=${refresh} synthesisText=${detail.node.plainText ?? null}
                        />`}
                        hideTitle=${detail.node.kind === "loop" && canonicalLoopId === selectedId}
                        activeTab=${activeTab}
                        selectedClaim=${selectedClaim}
                        onClaim=${selectClaim}
                        onTab=${selectTab}
                      />${activeTab === "history" &&
                      detail.historyLoading &&
                      html`<p class="kn-history-status" role="status">
                        Loading revision history…
                      </p>`}${activeTab === "history" &&
                      detail.historyError &&
                      html`<p class="kn-history-status" role="alert">
                        Revision history could not be loaded.
                        <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>
                          Retry
                        </button>
                      </p>`}`
                  : html`<div class="kn-empty" role="status">
                      <span class="kn-orbit" aria-hidden="true">◌</span>
                      <h2>Opening your page…</h2>
                    </div>`}`
          : null}
      </main>
    </${BrainSplitView}>
  </div>`;
}
