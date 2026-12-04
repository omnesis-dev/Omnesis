// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { KnowledgeInfiniteScroll } from "./knowledge-infinite-scroll.js";
import { annotationLifecycle } from "./knowledge-annotation-state.js";
import { useEffect, useState, useRef } from "preact/hooks";
import {
  getKnowledgeLibrary,
  getKnowledgeLibraryRetirement,
  getKnowledgeNodes,
  getKnowledgeNode,
  getKnowledgeHistory,
  getDocumentSummariesBulk,
} from "../api.js";
import {
  KnowledgeDetail,
  KnowledgeBadge,
  knowledgePath,
  knowledgeKinds,
  kindLabel,
  dateLabel,
  readable,
} from "./knowledge-reader.js";
export { KnowledgeDetail, knowledgeReferenceHref } from "./knowledge-reader.js";

import { KnowledgeIcon } from "../lib/knowledge-link-icons.js";
import { extractKnowledgeReferences } from "./knowledge-claim-markdown.js";
import { navigate, replaceUrl } from "../lib/router.js";
import {
  LoopContext,
  LoopActivity,
  loopDeadlineLabel,
  sortLibraryLoops,
} from "./knowledge-loop-library.js";

import { KnowledgeSubjectContext } from "./knowledge-subject-context.js";
import { ObservationDetail, libraryStatusOptions, libraryStateLabel, RetirementMetadata, RetiredLoopDetail } from "./knowledge-canonical-library.js";
import { t } from "../lib/i18n.js";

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
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  navigate(event.currentTarget.getAttribute("href"));
}

export function PageCard({ node, selectedId, kind, status }) {
  const lifecycle = annotationLifecycle(node);
  const annotationNote = ["person_annotation", "doc_annotation"].includes(node.kind);
  const cardClass = `kn-card ${selectedId === node.id ? "is-selected" : ""}`;
  const card = html`<a
    class=${annotationNote ? "kn-card-link" : cardClass}
    href=${knowledgeSelectionHref(node.id, kind, status, node.kind)}
    onClick=${navigateKnowledgeSelection}
    aria-current=${selectedId === node.id ? "page" : undefined}
    ><div class="kn-card-meta">
      <span>${kindLabel(node.kind)}</span>${node.validity === "stale" &&
      html`<span class="kn-needs-review">${t("debug.kn.needsReview")}</span>`}
    </div>
    <h3><${KnowledgeIcon} kind=${node.kind} />${node.title}</h3>
    ${lifecycle.length > 0 && html`<div class="kn-loop-card-meta">${lifecycle.map((label) => html`<span class="kn-badge">${label}</span>`)}</div>`}
    ${["loop", "observation"].includes(node.kind) && html`<div class="kn-loop-card-meta"><span class="kn-badge">${libraryStateLabel(node)}</span>${node.kind === "observation" && node.canonicalFields?.closeReason && html`<span>${readable(node.canonicalFields.closeReason)}</span>`}<${RetirementMetadata} node=${node} /></div>`}
    ${node.kind === "loop" &&
    html`<div class="kn-loop-card-meta">
${node.canonicalFields?.deadline &&
      html`<span>${loopDeadlineLabel(node.canonicalFields.deadline)}</span>`}${typeof node
        .canonicalFields?.importance === "number" &&
      html`<span>${t("debug.kn.importancePct", { pct: Math.round(node.canonicalFields.importance * 100) })}</span>`}
    </div>`}
    <p>${preview(node.plainText).slice(0, 140) || t("debug.kn.cardPlaceholder")}</p>
    <span class="kn-card-date"
      >${node.kind === "observation" ? t("debug.kn.createdAt", { date: dateLabel(node.canonicalFields?.createdAt) }) : t("debug.kn.updatedAt", { date: dateLabel(node.updatedAt) })} <span aria-hidden="true">↗</span></span
    ></a
  >`;
  return annotationNote ? html`<article class=${cardClass}>${card}<${KnowledgeSubjectContext} node=${node} /></article>` : card;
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
  const [kind, setKind] = useState(routeKind),
    [query, setQuery] = useState(""),
    [validity, setValidity] = useState("");
  const requestedStatus = new URLSearchParams(routeSearch).get("status") ?? (new URLSearchParams(routeSearch).get("view") === "retired" ? "retired" : "all");
  const [loopState, setLoopState] = useState(requestedStatus),
    [loopSort, setLoopSort] = useState("updated");
  const [root, setRoot] = useState(null);
  const [detail, setDetail] = useState(null),
    [detailError, setDetailError] = useState("");
  const [references, setReferences] = useState({});
  const [detailMissing, setDetailMissing] = useState(false);
  const [canonicalLoopId, setCanonicalLoopId] = useState(null);
  const [selectedClaim, setSelectedClaim] = useState(null);
  const [refresh, setRefresh] = useState(0),
    [activeTab, setActiveTab] = useState("overview");
  const [rootState, setRootState] = useState("loading");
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
    setRootState("loading");
    getKnowledgeNodes({ kind: "root", limit: 1 }).then((overview) => {
      if (alive) { setRootState("ready"); setRoot(overview.items[0] ?? null); }
    }, () => { if (alive) { setRootState("error"); setRoot(null); } });
    return () => {
      alive = false;
    };
  }, [refresh]);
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
  const filtered = (kind === "loop" ? sortLibraryLoops(page.items, loopSort) : page.items).filter(
    (node) =>
      (["loop", "observation"].includes(kind) || !validity || node.validity === validity) &&
      (!query ||
        `${node.title} ${node.plainText ?? ""}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase())),
  );
  return html`<div class=${`knowledge-library kn-library-page ${selectedId ? "has-selection" : ""}`}>
    <header class="kn-header">
      <div>
        <p class="kn-eyebrow">${t("debug.kn.eyebrow")}</p>
        <h1>${t("debug.kn.title")}</h1>
        <p>${t("debug.kn.subtitle")}</p>
      </div>
      <button
        class="kn-button kn-refresh"
        title=${t("debug.kn.refreshTitle")}
        disabled=${loading}
        onClick=${() => setRefresh((value) => value + 1)}
      >
        ${t("debug.kn.refreshBtn")}
      </button>
    </header>
    <div class="kn-workspace" ref=${workspaceRef}>
      <aside class="kn-library" aria-label=${t("debug.kn.libraryAria")}>
        <div class="kn-library-tools">
          <label class="kn-search"
            ><span aria-hidden="true">⌕</span
            ><input
              type="search"
              aria-label=${t("debug.kn.searchAria")}
              placeholder=${t("debug.kn.searchPlaceholder")}
              value=${query}
              onInput=${(event) => setQuery(event.target.value)}
          /></label>
          <div class="kn-filters">
            <select
              aria-label=${t("debug.kn.typeAria")}
              value=${kind}
              onChange=${(event) => {
                const next = event.target.value;
                setKind(next);
                setLoopState("all");
                const query = new URLSearchParams(window.location.search);
                query.delete("status"); query.delete("view");
                if (next) query.set("kind", next);
                else query.delete("kind");
                replaceUrl(
                  `${window.location.pathname}${query.size ? `?${query}` : ""}${window.location.hash}`,
                );
              }}
            >
              ${knowledgeKinds.map(
                ([value, label]) => html`<option value=${value}>${label}</option>`,
              )}</select
            >${!["loop", "observation"].includes(kind) &&
            html`<select
              aria-label=${t("debug.kn.pageStatusAria")}
              value=${validity}
              onChange=${(event) => setValidity(event.target.value)}
            >
              <option value="">${t("debug.kn.anyStatus")}</option>
              <option value="current">${t("debug.kn.statusCurrent")}</option>
              <option value="stale">${t("debug.kn.statusStale")}</option>
            </select>`}
            ${["loop", "observation"].includes(kind) && html`<select
                aria-label=${kind === "observation" ? t("debug.kn.obsStatusAria") : t("debug.kn.loopStatusAria")}
                value=${loopState}
                onChange=${(event) => {
                  const status = event.target.value; setLoopState(status);
                  const params = new URLSearchParams(window.location.search);
                  if (status === "all") params.delete("status"); else params.set("status", status);
                  params.delete("view"); replaceUrl(`${window.location.pathname}?${params}`);
                }}
              >${libraryStatusOptions(kind).map(([value, label]) => html`<option value=${value}>${label}</option>`)}</select>`}
            ${kind === "loop" && html`<select
                aria-label=${t("debug.kn.sortLoopsAria")}
                value=${loopSort}
                onChange=${(event) => setLoopSort(event.target.value)}
              >
                <option value="updated">${t("debug.kn.sortUpdated")}</option>
                <option value="deadline">${t("debug.kn.sortDeadline")}</option>
                <option value="importance">${t("debug.kn.sortImportance")}</option>
              </select>`}
          </div>
          <p class="kn-caption">
            ${t("debug.kn.loadedCount", { filtered: filtered.length, total: page.items.length, noun: t(kind === "loop" ? "debug.kn.nounOutcomesSorting" : "debug.kn.nounPages"), searching: query ? t("debug.kn.searchingLoaded") : "" })}
          </p>
        </div>
        ${error &&
        html`<div class="kn-error" role="alert">
          <strong>${t("debug.kn.loadErrorTitle")}</strong>
          <p>${error}</p>
          <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>${t("debug.kn.retry")}</button>
        </div>`}
        <nav class="kn-card-list" aria-label=${t("debug.kn.pagesAria")} ref=${listRef}>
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
            <p>${t("debug.kn.loadingKnowledge")}</p>
          </div>`}${!loading &&
          !error &&
          !filtered.length &&
          html`<div class="kn-empty kn-empty-small">
            <h3>
              ${query || validity || kind ? t("debug.kn.noMatchingPages") : t("debug.kn.emptyLibraryTitle")}
            </h3>
            <p>
              ${query || validity || kind
                ? t("debug.kn.noMatchingBody")
                : t("debug.kn.emptyLibraryBody")}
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
              ${t("debug.kn.clearFilters")}
            </button>`}
          </div>`}
          <${KnowledgeInfiniteScroll} page=${page} listRef=${listRef} resetKey=${JSON.stringify([kind, loopState, query, validity, refresh])} />
        </nav>
      </aside>
      <main class="kn-reading-pane" ref=${readerRef}>
        ${selectedId
          ? html`<a
                class="kn-back"
                href=${knowledgeSelectionHref(null, kind, loopState)}
                onClick=${navigateKnowledgeSelection}
                >${t("debug.kn.backToLibrary")}</a
              >${(!detail && detailKind === "loop" && !selectedId.startsWith("retired-loop:")) &&
              html`<${LoopContext}
                id=${selectedId}
                refresh=${refresh}
                onReady=${setCanonicalLoopId}
                synthesisText=${detail?.node?.plainText ?? null}
              />`}${detailError
                ? detailKind === "observation" ? html`<${ObservationDetail} id=${selectedId} />` : detailKind === "loop" && detailMissing
                  ? html`<div class="kn-empty">
                      <h2>${t("debug.kn.noSynthesisTitle")}</h2>
                      <p>
                        ${t("debug.kn.noSynthesisBody")}
                      </p>
                    </div>`
                  : html`<div class="kn-empty kn-error" role="alert">
                      <h2>${t("debug.kn.cannotOpenTitle")}</h2>
                      <p>${t("debug.kn.cannotOpenBody")}</p>
                      <p class="kn-caption">${detailError}</p>
                      <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>
                        ${t("debug.kn.retry")}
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
                        ${t("debug.kn.loadingHistory")}
                      </p>`}${activeTab === "history" &&
                      detail.historyError &&
                      html`<p class="kn-history-status" role="alert">
                        ${t("debug.kn.historyError")}
                        <button class="kn-button" onClick=${() => setRefresh((value) => value + 1)}>
                          ${t("debug.kn.retry")}
                        </button>
                      </p>`}`
                  : html`<div class="kn-empty" role="status">
                      <span class="kn-orbit" aria-hidden="true">◌</span>
                      <h2>${t("debug.kn.openingPage")}</h2>
                    </div>`}`
          : html` <section class="kn-home">
              <div class="kn-home-intro">
                <h2>${t("debug.kn.homeTitle")}</h2>
                <p>
                  ${t("debug.kn.homeBody")}
                </p>
              </div>
              ${rootState === "loading"
                ? html`<div class="kn-root-placeholder" role="status">
                    ${t("debug.kn.loadingRoot")}
                  </div>`
                : rootState === "error"
                  ? html`<div class="kn-root-placeholder" role="alert">
                      <h3>${t("debug.kn.rootUnavailableTitle")}</h3>
                      <p>${t("debug.kn.rootUnavailableBody")}</p>
                    </div>`
                  : root
                    ? html`<a
                        class="kn-root-card"
                        href=${knowledgeSelectionHref(root.id, kind)}
                        onClick=${navigateKnowledgeSelection}
                        ><div class="kn-eyebrow">
                          ${t("debug.kn.rootEyebrow")}
                          <span aria-hidden="true">↗</span>
                        </div>
                        <h3><${KnowledgeIcon} kind="root" />${root.title}</h3>
                        <p>
                          ${preview(root.plainText).slice(0, 380) ||
                          t("debug.kn.rootPlaceholder")}
                        </p>
                        <div>
                          <${KnowledgeBadge} value=${root.validity} /><span class="kn-caption"
                            >${t("debug.kn.openRoot")}</span
                          >
                        </div></a
                      >`
                    : html`<div class="kn-root-placeholder">
                        <h3>${t("debug.kn.rootEmptyTitle")}</h3>
                        <p>
                          ${t("debug.kn.rootEmptyPrefix")}${" "}
                          ${page.items.length
                            ? t("debug.kn.rootEmptyWithPages")
                            : t("debug.kn.rootEmptyNoPages")}
                        </p>
                      </div>`}
            </section>`}
      </main>
    </div>
  </div>`;
}
