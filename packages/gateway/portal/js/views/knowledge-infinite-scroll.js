// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useRef } from "preact/hooks";
import { t } from "../lib/i18n.js";

/** A visible boundary must leave and re-enter before another admission. */
export function observeKnowledgeBoundary({ target, root, current, Observer = globalThis.IntersectionObserver }) {
  if (typeof Observer !== "function") return () => {};
  let active = true, visible = false;
  const observer = new Observer((entries) => {
    if (!active) return;
    const entry = entries.at(-1);
    if (!entry) return;
    const entered = entry.isIntersecting && !visible;
    visible = entry.isIntersecting;
    const page = current();
    if (entered && page.hasMore && !page.loading && !page.loadingMore && !page.error && !page.loadMoreError) void page.loadMore();
  }, { root, rootMargin: "0px 0px 100px 0px" });
  observer.observe(target);
  return () => { active = false; observer.disconnect(); };
}

export function KnowledgeInfiniteScroll({ page, listRef, resetKey }) {
  const targetRef = useRef(null), currentRef = useRef(page);
  currentRef.current = page;
  useEffect(() => {
    if (!page.loaded || !targetRef.current) return undefined;
    let cleanup = () => {};
    const connect = () => {
      cleanup();
      const list = listRef.current;
      const root = list && getComputedStyle(list).overflowY === "auto" ? list : null;
      cleanup = observeKnowledgeBoundary({ target: targetRef.current, root, current: () => currentRef.current });
    };
    connect();
    window.addEventListener("resize", connect);
    return () => { cleanup(); window.removeEventListener("resize", connect); };
  }, [page.loaded, resetKey]);
  return html`<div ref=${targetRef} class="kn-page-boundary">
    ${page.loadingMore && html`<${Loading} variant="compact" count=${2} label=${t("content.knowledge.loadingMorePages")} />`}
    ${page.loadMoreError && (page.loadMoreError.code === "STALE_PAGE_CURSOR"
      ? html`<p role="status">${t("content.knowledge.libraryChanged")}</p><button class="kn-button" onClick=${page.reload}>${t("content.knowledge.refreshLibrary")}</button>`
      : html`<p role="alert">${t("content.knowledge.morePagesError")}</p><button class="kn-button" onClick=${page.loadMore}>${t("content.knowledge.retryLoadingPages")}</button>`)}
    ${page.cursorStalled && html`<p role="status">${t("content.knowledge.cursorStalled")}</p>`}
  </div>`;
}
