// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { t } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";
import { BrainSplitView, InspectorClose } from "./cognition-layout.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { KnowledgeInfiniteScroll } from "./knowledge-infinite-scroll.js";
import { useEffect, useState, useRef, useMemo } from "preact/hooks";
import {
  getKnowledgeLibrary,
  getCognitionLoop,
  getKnowledgeLibraryRetirement,
  getKnowledgeNode,
  getKnowledgeHistory,
  getDocumentSummariesBulk,
} from "../api.js";
import {
  KnowledgeDetail,
  annotationLifecycleLabels,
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

const LIBRARY_STATE_LABELS = {"open": "brain.library.status.open", "snoozed": "brain.library.status.snoozed", "done": "brain.library.status.done", "dismissed": "brain.library.status.dismissed", "decayed": "brain.library.status.decayed", "deleted": "brain.library.status.deleted", "live": "brain.library.status.live", "held": "brain.library.status.held", "shipped": "brain.library.status.shipped", "dropped": "brain.library.status.dropped", "active": "brain.library.status.active", "resolved": "brain.library.status.resolved", "retired": "brain.library.status.retired"};
function localizedLibraryState(node) {
  const key = LIBRARY_STATE_LABELS[node.canonicalFields?.state];
  if (!key) return libraryStateLabel(node);
  const state = t(key);
  return node.libraryType === "retired-loop" ? t("brain.library.retiredState", { state }) : state;
}
function libraryFilterLabel(kind, value, fallback) {
  if (value === "all") return t(kind === "observation" ? "brain.library.status.allObservations" : "brain.library.status.allOutcomes");
  return LIBRARY_STATE_LABELS[value] ? t(LIBRARY_STATE_LABELS[value]) : fallback;
}

/** Compact catalogue row; canonical subject links remain siblings of the selection link. */
export function PageCard({ node, selectedId, kind, status }) {
  const lifecycle = annotationLifecycleLabels(node);
  const annotationNote = ["person_annotation", "doc_annotation"].includes(node.kind);
  const canonical = ["loop", "observation"].includes(node.kind);
  const state = canonical ? localizedLibraryState(node) : lifecycle.join(" · ") || (node.validity === "stale" ? t("brain.library.needsReview") : node.validity === "current" ? t("brain.library.current") : "");
  const summary = preview(node.plainText);
  const classes = `kn-card kn-catalog-row ${selectedId === node.id ? "is-selected" : ""}`;
  const content = html`<span class="kn-row-main">
      <h3 title=${node.title}><${KnowledgeIcon} kind=${node.kind} />${node.title || t("brain.library.untitledEntry")}</h3>
      ${summary && html`<span class="kn-row-preview" title=${summary}>${summary.slice(0, 160)}</span>`}
    </span>
    <span class="kn-row-kind">${kindLabel(node.kind)}</span>
    <span class=${`kn-row-state${node.validity === "stale" || lifecycle.length ? " kn-row-state--review" : ""}`}>${state || "—"}${canonical && node.validity === "stale" && html`<span class="kn-row-review">${t("brain.library.needsReview")}</span>`}</span>
    <span class="kn-row-context">
      ${node.kind === "loop" && html`${node.canonicalFields?.deadline && html`<span>${loopDeadlineLabel(node.canonicalFields.deadline)}</span>`}${typeof node.canonicalFields?.importance === "number" && html`<span>${t("brain.library.importance", { value: formatNumber(Math.round(node.canonicalFields.importance * 100)) })}</span>`}`}
      ${node.kind === "observation" && node.canonicalFields?.closeReason && html`<span>${readable(node.canonicalFields.closeReason)}</span>`}
      <${RetirementMetadata} node=${node} />
    </span>
    <time class="kn-card-date" title=${node.kind === "observation" ? t("brain.library.createdAt", { date: dateLabel(node.canonicalFields?.createdAt) }) : t("brain.library.updatedAt", { date: dateLabel(node.updatedAt) })}>
      ${dateLabel(node.kind === "observation" ? node.canonicalFields?.createdAt : node.updatedAt)}
    </time>`;
  const link = html`<a class=${annotationNote ? "kn-card-link kn-catalog-link" : `${classes} kn-catalog-link`}
    href=${knowledgeSelectionHref(node.id, kind, status, node.kind)} onClick=${navigateKnowledgeSelection}
    aria-current=${selectedId === node.id ? "page" : undefined}>${content}</a>`;
  return annotationNote ? html`<article class=${classes}>${link}<${KnowledgeSubjectContext} node=${node} /></article>` : link;
}
// The compact selector stays available beside an open record and on small screens.
function LibraryKinds({ kind, onSelect }) {
  return html`<div class="kn-kind-index" role="group" aria-label=${t("brain.library.knowledgeType")}>
    ${knowledgeKinds.map(([value, label]) => html`<button type="button" key=${value}
      aria-pressed=${kind === value} onClick=${() => onSelect(value)}>
      ${value && html`<${KnowledgeIcon} kind=${value} />`}
      ${t(label)}
    </button>`)}
  </div>`;
}

// null requests the regular timeline. Invalid selections (0) must never
// silently open the latest version or overflow the exclusive upper bound.
function requestedRevision(params) {
  if (params.get("tab") !== "history" || params.has("claim") || params.has("field")) return null;
  const values = params.getAll("revision");
  if (!values.length) return null;
  const value = Number(values[0]);
  return values.length === 1 && /^[1-9]\d*$/.test(values[0]) && Number.isSafeInteger(value + 1)
    ? value
    : 0;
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
  const routeSearch = window.location.search;
  const routeParams = new URLSearchParams(routeSearch);
  const historyRevision = requestedRevision(routeParams);
  useEffect(() => { if (readerRef.current) readerRef.current.scrollTop = 0; }, [selectedId, historyRevision]);
  const requestedKind = routeParams.get("kind");
  const routeKind = /\/cognition\/loops(?:\/|$)/.test(window.location.pathname)
    ? "loop"
    : knowledgeKinds.some(([value]) => value === requestedKind)
      ? requestedKind
      : "";
  // A canonical detail hint must not narrow the surrounding Library filter.
  const entryKind = routeParams.get("entryKind");
  const detailKind = ["loop", "observation"].includes(entryKind) ? entryKind : routeKind;
  const [showSummaries, setShowSummaries] = useState(false);
  const [kind, setKind] = useState(routeKind),
    [query, setQuery] = useState(""),
    [validity, setValidity] = useState("");
  const requestedStatus = routeParams.get("status") ?? (routeParams.get("view") === "retired" ? "retired" : "all");
  const [loopState, setLoopState] = useState(requestedStatus),
    [loopSort, setLoopSort] = useState("updated");
  const [loadedDetail, setDetail] = useState(null),
    [detailError, setDetailError] = useState("");
  const detail = loadedDetail && loadedDetail.requestId === selectedId &&
    loadedDetail.historyRevision === historyRevision ? loadedDetail : null;
  const [references, setReferences] = useState({});
  const [detailMissing, setDetailMissing] = useState(false);
  const [canonicalLoopId, setCanonicalLoopId] = useState(null);
  const [selectedClaim, setSelectedClaim] = useState(null);
  const [refresh, setRefresh] = useState(0),
    [activeTab, setActiveTab] = useState("overview");
  // The placeholder, header and activity share one canonical loop snapshot.
  // A new selection or refresh gets a fresh reader, including on Back.
  const readLoop = useMemo(() => {
    let request;
    return () => {
      request ??= getCognitionLoop(selectedId, { includeChildren: false }).catch((error) => {
        request = null;
        throw error;
      });
      return request;
    };
  }, [selectedId, refresh]);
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
          : ["connections", "history", "advanced", "checks"].includes(tab)
            ? tab
            : "overview",
    );
  }, [selectedId, routeSearch]);
  function selectClaim(id) {
    setSelectedClaim(id);
    setActiveTab("overview");
    const params = new URLSearchParams(window.location.search);
    params.delete("field");
    params.delete("revision");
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
    if (historyRevision != null && tab !== "history") {
      params.delete("revision");
      navigate(`${window.location.pathname}?${params}${window.location.hash}`);
      return;
    }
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
          const historyLoading = node.libraryType !== "retired-loop" && historyRevision !== 0;
          setDetail({ node, requestId: selectedId, historyRevision, history: [], historyLoading });
          if (!historyLoading) return;
          // A direct link needs one bounded window ending at its requested
          // revision, even for pages with thousands of later edits.
          const request = historyRevision == null
            ? getKnowledgeHistory(selectedId)
            : getKnowledgeHistory(selectedId, historyRevision + 1);
          const historyItems = await request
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
          // A focused comparison renders literal historical text. Avoid
          // resolving links from older snapshots in this window.
          if (!alive || historyRevision != null) return;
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
  }, [selectedId, historyRevision, refresh]);
  function catalogueFilterPath(status = loopState) {
    const params = new URLSearchParams(window.location.search);
    for (const key of ["view", "entryKind", "tab", "claim", "field", "revision"]) params.delete(key);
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
    for (const key of ["status", "view", "entryKind", "tab", "claim", "field", "revision"]) params.delete(key);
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
        <h1>${t("brain.library.title")}</h1>
        <p aria-live="polite">${t(`brain.records.kind.${kind || "all"}`)}</p>
      </div>
    </header>
    ${!selectedId && html`<${LibraryKinds} kind=${kind} onSelect=${selectKind} />`}
        <div class="kn-library-tools">
          <label class="kn-search"><span>${t("brain.library.search")}</span><input
              type="search"
              aria-label=${t("brain.library.searchEntries")}
              placeholder=${t("brain.library.searchPlaceholder")}
              aria-describedby=${query && page.hasMore ? "kn-search-scope" : undefined}
              value=${query}
              onInput=${(event) => setQuery(event.target.value)}
          /></label>
          <div class="kn-filters">
            <label class="kn-filter-control kn-kind-control"><span>${t("brain.library.type")}</span><select class="kn-type-select"
              aria-label=${t("brain.library.knowledgeType")}
              value=${kind}
              onChange=${(event) => selectKind(event.target.value)}
            >
              ${knowledgeKinds.map(
                ([value, label]) => html`<option value=${value}>${t(label)}</option>`,
              )}</select></label>${!["loop", "observation"].includes(kind) &&
            html`<label class="kn-filter-control"><span>${t("brain.library.status")}</span><select
              aria-label=${t("brain.library.pageStatus")}
              value=${validity}
              onChange=${(event) => selectValidity(event.target.value)}
            >
              <option value="">${t("brain.library.anyStatus")}</option>
              <option value="current">${t("brain.library.currentEvidence")}</option>
              <option value="stale">${t("brain.library.needsReview")}</option>
            </select></label>`}
            ${["loop", "observation"].includes(kind) && html`<label class="kn-filter-control"><span>${t("brain.library.status")}</span><select
                aria-label=${kind === "observation" ? t("brain.library.observationStatus") : t("brain.library.loopStatus")}
                value=${loopState}
                onChange=${(event) => selectStatus(event.target.value)}
              >${libraryStatusOptions(kind).map(([value, label]) => html`<option value=${value}>${libraryFilterLabel(kind, value, label)}</option>`)}</select></label>`}
            ${kind === "loop" && html`<label class="kn-filter-control kn-sort-control"><span>${t("brain.library.sort")}</span><select
                aria-label=${t("brain.library.sortLoops")}
                value=${loopSort}
                onChange=${(event) => setLoopSort(event.target.value)}
              >
                <option value="updated">${t("brain.library.recentlyUpdated")}</option>
                <option value="deadline">${t("brain.library.soonestDeadline")}</option>
                <option value="importance">${t("brain.library.highestImportance")}</option>
              </select></label>`}
          </div>
          ${!selectedId && html`<button class="kn-button kn-summary-toggle" aria-pressed=${showSummaries} onClick=${() => setShowSummaries((value) => !value)}>${t("brain.library.showSummaries")}</button>`}
        </div>
    <div class="kn-catalog-status"><p class="kn-caption" role="status">${page.loaded ? t(query ? (page.hasMore ? "brain.library.matchingCountMore" : "brain.library.matchingCount") : (page.hasMore ? "brain.library.entryCountMore" : "brain.library.entryCount"), { count: filtered.length, value: formatNumber(filtered.length) }) : error ? t("brain.library.entriesUnavailable") : t("brain.library.loadingEntries")}</p>
      ${query && page.hasMore && html`<p class="kn-caption" id="kn-search-scope">${t("brain.library.searchScope")}</p>`}
    </div>
    <${BrainSplitView} selected=${Boolean(selectedId)} className="kn-workspace" frameRef=${workspaceRef}>
      <aside class="kn-library" aria-label=${t("brain.library.title")}>
        ${error &&
        html`<div class="kn-error" role="alert">
          <strong>${t("brain.library.libraryError")}</strong>
          <p>${error}</p>
          <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.library.retry")}</button>
        </div>`}
        <div class="kn-catalog-head" aria-hidden="true"><span>${t("brain.library.entry")}</span><span>${t("brain.library.type")}</span><span>${t("brain.library.state")}</span><span>${t("brain.library.context")}</span><span>${t("brain.library.updatedCreated")}</span></div>
        <nav class="kn-card-list" aria-label=${t("brain.library.pages")} ref=${listRef}>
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
          html`<${Loading} variant="cards" label=${t("brain.library.loadingKnowledge")} />`}${!loading &&
          !error &&
          !filtered.length &&
          html`<div class="kn-empty kn-empty-small">
            <h3>
              ${query || validity || kind ? t("brain.library.noMatching") : t("brain.library.startsHere")}
            </h3>
            <p>
              ${query || validity || kind
                ? t("brain.library.clearAdvice")
                : t("brain.library.firstEntries")}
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
            >${t("brain.library.clearFilters")}</button>`}
          </div>`}
          ${page.hasMore && !page.loadMoreError && html`<button type="button" class="kn-button kn-load-more" disabled=${page.loading || page.loadingMore} onClick=${page.loadMore}>${page.loadingMore ? t("brain.library.loadingEntries") : t("brain.library.loadMore")}</button>`}
          <${KnowledgeInfiniteScroll} page=${page} listRef=${listRef} resetKey=${JSON.stringify([kind, loopState, query, validity, refresh])} />
        </nav>
      </aside>
      <main class="kn-reading-pane" ref=${readerRef}>
        ${selectedId
          ? html`<div class="brain-inspector-toolbar kn-inspector-toolbar">
            ${(detail?.node.kind ?? detailKind) === "observation" && html`<a href=${`/portal/debug/brain/observations/${encodeURIComponent(selectedId)}`}>${t("brain.library.observationsDelivery")}</a>`}
            <${InspectorClose} href=${knowledgeSelectionHref(null, kind, loopState)} label=${t("brain.library.closeDocument")} /></div>${(!detail && detailKind === "loop" && !selectedId.startsWith("retired-loop:")) &&
              html`<${LoopContext} readLoop=${readLoop}
                id=${selectedId}
                refresh=${refresh}
                onReady=${setCanonicalLoopId}
                synthesisText=${detail?.node?.plainText ?? null}
              />`}${detailError
                ? detailKind === "observation" ? html`<${ObservationDetail} key=${selectedId} id=${selectedId} embedded showHeading />` : detailKind === "loop" && detailMissing
                  ? html`<div class="kn-empty">
                      <h2>${t("brain.library.noSynthesis")}</h2>
                      <p>${t("brain.library.canonicalAdvice")}</p>
                    </div>`
                  : html`<div class="kn-empty kn-error" role="alert">
                      <h2>${t("brain.library.pageOpenError")}</h2>
                      <p>${t("brain.library.pageRemoved")}</p>
                      <p class="kn-caption">${detailError}</p>
                      <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.library.retry")}</button>
                    </div>`
                : detail
                  ? detail.node.libraryType === "retired-loop" ? html`<${RetiredLoopDetail} node=${detail.node} developer=${developer} />` : html`<${KnowledgeDetail}
                        ...${detail}
                        references=${references}
                        headerContent=${detail.node.kind === "loop" && html`<${LoopContext} readLoop=${readLoop}
                          id=${selectedId}
                          refresh=${refresh}
                          onReady=${setCanonicalLoopId}
                          synthesisText=${detail.node.plainText ?? null}
                          embedded
                        />`}
                        overviewRenderer=${detail.node.kind === "observation" ? (content) => html`<${ObservationDetail} key=${selectedId} id=${selectedId} content=${content} embedded />` : null}
                        overviewContent=${detail.node.kind === "loop" && html`<${LoopActivity} readLoop=${readLoop}
                          id=${selectedId} refresh=${refresh} synthesisText=${detail.node.plainText ?? null}
                        />`}
                        hideTitle=${detail.node.kind === "loop" && canonicalLoopId === selectedId}
                        activeTab=${activeTab}
                        selectedClaim=${selectedClaim}
                        onReload=${() => setRefresh((value) => value + 1)}
                        onClaim=${selectClaim}
                        onTab=${selectTab}
                      />${activeTab === "history" &&
                      detail.historyLoading &&
                      html`<${Loading} variant="compact" label=${t("brain.library.loadingHistory")} />`}${activeTab === "history" &&
                      detail.historyError &&
                      html`<p class="kn-history-status" role="alert">${t("brain.library.historyError")}<button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("brain.library.retry")}</button>
                      </p>`}`
                  : html`<div class="kn-empty" role="status">
                      <span class="kn-orbit" aria-hidden="true">◌</span>
                      <h2>${t("brain.library.openingPage")}</h2>
                    </div>`}`
          : null}
      </main>
    </${BrainSplitView}>
  </div>`;
}
