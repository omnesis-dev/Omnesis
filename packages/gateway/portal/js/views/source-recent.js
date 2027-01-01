// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Recent items for a single source — portal equivalent of
// `npm run cli -- recent <sourceId>`. Reachable from "See recent" in each
// source's action menu on /portal/sources, and from the Add a source
// catalogue for a type that is added already. For document sources, shows the N
// newest documents and clicks through to the existing viewer. For pure-structured sources the
// server transparently falls back to the best-matching analytics table
// and we render it with the shared DataTable.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { navigate } from "../lib/router.js";
import { getSourceRecent, getDocumentsPeopleBulk, deleteDocument } from "../api.js";
import { deleteConfirmCopy } from "../lib/document-delete.js";
import { NOTES_SOURCE_ID, manageNotesHref, notesDayForDocument } from "../lib/notes.js";
import { sourceIcon, sourceLabel, timeAgo, docTypeLabel } from "../lib/format.js";
import { DataTable } from "../components/data-table.js";
import { PeopleBubbles } from "../components/people-bubbles.js";
import { documentPageHref } from "../components/attachment-strip.js";
import { PreviewThumbnail, previewSrc } from "../components/document-preview.js";
import { FileTypeIcon } from "../lib/file-type-icons.js";
import { useImageUnderstanding } from "../lib/image-understanding.js";
import { repeatsTitle } from "../lib/snippet.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { LoadMore } from "../components/load-more.js";
import { SourcePageActions } from "../components/source-page-actions.js";
import { useCursorPage } from "../lib/use-cursor-page.js";
import { t, tRich } from "../lib/i18n.js";
import { formatNumber } from "../lib/locale-format.js";

const DEFAULT_LIMIT = 25;

function pageMeta(payload) {
  if (!payload) return null;
  const { documents: _documents, rows: _rows, ...meta } = payload;
  return meta;
}

export function completePeopleEnrichment(documentIds, bulk) {
  return Object.fromEntries(
    documentIds.map((id) => [id, bulk?.docs?.[id] ?? []]),
  );
}

export function SourceRecentView({ sourceId }) {
  const [peopleByDoc, setPeopleByDoc] = useState({});
  // Doc pending a privacy delete (drives the confirm modal); null = none.
  const [confirmDoc, setConfirmDoc] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const page = useCursorPage({
    resetKey: sourceId,
    pageSize: DEFAULT_LIMIT,
    loadPage: ({ limit, cursor }) => getSourceRecent(sourceId, limit, cursor),
    selectItems: (payload) =>
      payload?.kind === "documents"
        ? payload.documents ?? []
        : payload?.kind === "analytics"
          ? payload.rows ?? []
          : [],
    selectMeta: pageMeta,
    mergeMeta: (previous, next) => ({ ...(previous ?? {}), ...(next ?? {}) }),
    // Analytics rows include their declared primary-key columns, so the full
    // wire row is a stable identity even for tables with composite keys.
    itemKey: (item) => item?.id ?? JSON.stringify(item),
  });
  const data =
    page.meta?.kind === "documents"
      ? { ...page.meta, documents: page.items }
      : page.meta?.kind === "analytics"
        ? { ...page.meta, rows: page.items }
        : page.meta;

  useEffect(() => {
    setPeopleByDoc({});
  }, [sourceId]);

  useEffect(() => {
    if (data?.kind !== "documents" || page.items.length === 0) return;
    const missing = page.items
      .map((doc) => doc.id)
      .filter((id) => !Object.prototype.hasOwnProperty.call(peopleByDoc, id));
    if (missing.length === 0) return;
    let cancelled = false;
    getDocumentsPeopleBulk(missing)
      .then((bulk) => {
        if (cancelled) return;
        // Mark every requested id as attempted, including rows that vanished
        // between the recent-page read and this enrichment request. Otherwise
        // a missing response key would retrigger this effect indefinitely.
        const resolved = completePeopleEnrichment(missing, bulk);
        setPeopleByDoc((previous) => ({ ...previous, ...resolved }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data?.kind, page.items, peopleByDoc]);

  function goBack(e) {
    e.preventDefault();
    if (history.length > 1) history.back();
    else navigate("/portal/sources");
  }

  function openInSql() {
    if (!data || data.kind !== "analytics") return;
    const sql = `SELECT * FROM ${data.table} ORDER BY 1 DESC LIMIT 100`;
    const params = new URLSearchParams({ store: "duckdb", sql });
    navigate(`/portal/debug/sql?${params}`);
  }

  // Generated Notes day documents are read-only: no delete offer, a
  // Manage-notes link per row instead. Everything else keeps the
  // copy/for-good choice. The link is Notes-specific, so it keys on the
  // source id rather than the generic `internal` flag.
  const isNotesSource = sourceId === NOTES_SOURCE_ID;
  const deleteCopy = deleteConfirmCopy({ deleting });

  async function confirmDelete(keepCopy) {
    if (!confirmDoc) return;
    const target = confirmDoc;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDocument(target.id, { keepCopy });
      setConfirmDoc(null);
      page.setItems((items) => items.filter((doc) => doc.id !== target.id));
    } catch (err) {
      const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
      setDeleteError(`${err.message}${reqId}`);
      setConfirmDoc(null);
    } finally {
      setDeleting(false);
    }
  }

  return html`
    <div class="source-recent-view">
      <a class="doc-back" href="/portal/sources" onClick=${goBack}>${t("sources.recent.back")}</a>
      <div class="source-recent-header">
        <span class="source-icon-wrap">${sourceIcon(sourceId)}</span>
        <div>
          <h1 class="source-recent-title">${sourceLabel(sourceId)}</h1>
          <div class="source-recent-subtitle">
            ${tRich("sources.recent.subtitle", { id: html`<code>${sourceId}</code>` })}
          </div>
        </div>
        <${SourcePageActions} sourceId=${sourceId} onError=${setActionError} />
      </div>

      ${actionError && html`<div class="sources-banner-v2 error" role="alert">${actionError}</div>`}
      ${page.loading && html`<${Loading} label=${t("sources.recent.loading")} />`}
      ${page.error && html`<div class="sources-banner-v2 error">${page.error.message ?? String(page.error)}</div>`}
      ${deleteError && html`<div class="sources-banner-v2 error">${deleteError}</div>`}

      ${!page.loading && !page.error && data && data.kind === "documents" && html`
        <${DocumentList}
          documents=${data.documents}
          peopleByDoc=${peopleByDoc}
          onRequestDelete=${isNotesSource ? undefined : setConfirmDoc}
          manageDayForDoc=${isNotesSource ? notesDayForDocument : undefined}
        />
      `}

      ${!page.loading && !page.error && data && data.kind === "analytics" && html`
        <section class="source-recent-section">
          <div class="source-recent-section-header">
            <div>
              <h2>${tRich("sources.recent.rowsTitle", { from: html`<span class="muted">${tRich("sources.recent.rowsFrom", { table: html`<code>${data.table}</code>` })}</span>` })}</h2>
              <p class="muted">${t("sources.recent.rowsHint")}</p>
            </div>
            <button class="btn-primary" onClick=${openInSql}>${t("sources.recent.openSql")}</button>
          </div>
          <${DataTable} columns=${data.columns} rows=${data.rows} columnDefs=${data.columnDefs} />
        </section>
      `}

      ${!page.loading && !page.error && data && data.kind === "empty" && html`
        <div class="empty-state">
          <h2>${t("sources.recent.nothingYet")}</h2>
          <p class="muted">
            ${data?.internal === true
              ? t("sources.recent.internalEmpty")
              : tRich("sources.recent.externalEmpty", {
                  sourcesLink: html`<a href="/portal/sources" onClick=${(e) => { e.preventDefault(); navigate("/portal/sources"); }}>${t("sources.recent.sourcesLink")}</a>`,
                })}
          </p>
        </div>
      `}

      ${!page.loading && !page.error && data?.kind !== "empty" && html`
        <${LoadMore}
          hasMore=${page.hasMore}
          loading=${page.loadingMore}
          error=${page.loadMoreError}
          onLoadMore=${page.loadMore}
          label=${data?.kind === "analytics" ? t("sources.recent.loadMoreRows") : t("sources.recent.loadMoreDocs")}
        />
      `}

      ${!isNotesSource && html`<${ConfirmModal}
        open=${!!confirmDoc}
        title=${t("sources.recent.deleteTitle", { title: confirmDoc?.title || t("sources.recent.untitled") })}
        body=${deleteCopy.body}
        confirmLabel=${deleteCopy.confirmLabel}
        destructive
        confirmDisabled=${deleting}
        cancelDisabled=${deleting}
        secondaryLabel=${deleteCopy.secondaryLabel}
        secondaryDestructive
        onConfirm=${() => confirmDelete(false)}
        onSecondary=${deleteCopy.secondaryLabel ? () => confirmDelete(true) : undefined}
        onCancel=${() => setConfirmDoc(null)}
      />`}
    </div>
  `;
}

/** The start of a document's text, left out beside pictures when it only repeats the title. */
function RowSnippet({ doc }) {
  const pictures = useImageUnderstanding();
  if (!doc.contentPreview) return null;
  if (pictures && repeatsTitle(doc.contentPreview, doc.title, doc.documentType || "")) return null;
  return html`<span class="source-recent-item-preview">${doc.contentPreview}</span>`;
}

/** The most tiles a row has. When there are more files, the last one leads to the others. */
const ROW_TILES = 6;

/** Opens a page of the portal from inside a row that is itself pressed to open another. */
function opensInside(href) {
  return (e) => {
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    navigate(href);
  };
}

/** How many letters of a long file name stay at its end, for its extension and number. */
const NAME_END = 8;

/** A file's name, cut in the middle when it is too long. */
function FileName({ name }) {
  const letters = [...name];
  const cut = Math.max(0, letters.length - NAME_END);
  return html`<span class="source-recent-file-name">
    <span class="source-recent-file-name-start">${letters.slice(0, cut).join("")}</span>
    <span class="source-recent-file-name-end">${letters.slice(cut).join("")}</span>
  </span>`;
}

/** Brings a file reached with the keyboard wholly into a line that scrolls. */
function showWhole(e) {
  e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The files attached to a document, inside its row: each one's picture or type, and its name. */
function RowFiles({ doc }) {
  const files = doc.attachments ?? [];
  if (files.length === 0) return null;
  const count = Math.max(doc.attachmentCount ?? 0, files.length);
  const shown = files.slice(0, count > ROW_TILES ? ROW_TILES - 1 : ROW_TILES);
  const others = count - shown.length;
  const docHref = documentPageHref(doc.id);
  return html`
    <ul class="source-recent-files" aria-label=${t("sources.recent.files")}>
      ${shown.map((file) => {
        const name = file.title || t("content.attachments.untitled");
        const href = documentPageHref(file.id);
        return html`<li key=${file.id} class="source-recent-file">
          <a class="source-recent-file-open" href=${href} title=${name} aria-label=${name} onClick=${opensInside(href)} onFocus=${showWhole}>
            <span class="source-recent-file-thumb">
              <${PreviewThumbnail}
                preview=${file.preview}
                className="source-recent-file-image"
                fallback=${html`<${FileTypeIcon} mimeType=${file.mimeType} filename=${name} size=${24} />`}
              />
            </span>
            <${FileName} name=${name} />
          </a>
        </li>`;
      })}
      ${others > 0 && html`<li class="source-recent-file">
        <a class="source-recent-file-open" href=${docHref} aria-label=${t("sources.recent.moreFiles", { count: others })} onClick=${opensInside(docHref)} onFocus=${showWhole}>
          <span class="source-recent-file-thumb source-recent-file-more">+${formatNumber(others)}</span>
        </a>
      </li>`}
    </ul>
  `;
}

export function DocumentList({ documents, peopleByDoc, onRequestDelete, manageDayForDoc }) {
  if (!documents || documents.length === 0) {
    return html`<div class="empty-state"><p class="muted">${t("sources.recent.noDocs")}</p></div>`;
  }
  // When some rows have a thumbnail, the others keep an empty slot of its
  // size, so every title starts at the same edge.
  const thumbSlot = documents.some((doc) => previewSrc(doc.preview) !== null)
    ? html`<span class="source-recent-item-thumb source-recent-item-thumb-empty" aria-hidden="true"></span>`
    : null;
  return html`
    <ul class="source-recent-list">
      ${documents.map((doc) => {
        const summary = peopleByDoc?.[doc.id];
        // Generated Notes day documents are read-only: a Manage-notes
        // link to that day instead of a delete button. A null day on a
        // Notes row renders no action (never a dead delete button whose
        // handler is absent); other sources keep the delete affordance.
        const manageDay = typeof manageDayForDoc === "function" ? manageDayForDoc(doc) : null;
        const manageHref = manageDay ? manageNotesHref(manageDay) : null;
        const href = documentPageHref(doc.id);
        return html`
          <li
            key=${doc.id}
            class="source-recent-item"
            onClick=${() => navigate(href)}
          >
            <${PreviewThumbnail} preview=${doc.preview} documentType=${doc.documentType} className="source-recent-item-thumb" fallback=${thumbSlot} />
            <div class="source-recent-item-main">
              <a class="source-recent-item-title" href=${href} onClick=${opensInside(href)}>${doc.title || t("sources.recent.untitled")}</a>
              <${RowSnippet} doc=${doc} />
            </div>
            <div class="source-recent-item-meta">
              ${summary && summary.people?.length > 0 && html`
                <${PeopleBubbles}
                  people=${summary.people}
                  totalCount=${summary.total}
                  maxVisible=${4}
                  parentBg="var(--bg-primary)"
                />
              `}
              ${doc.documentType && html`<span class="source-recent-item-type">${docTypeLabel(doc.documentType)}</span>`}
              ${doc.deviceId && html`
                <span class="source-recent-item-device" title=${doc.deviceId}>${doc.deviceName || doc.deviceId}</span>
              `}
              <span class="source-recent-item-time">${timeAgo(doc.latestAt ?? doc.sourceCreatedAt)}</span>
              ${manageHref
                ? html`<a
                    class="source-recent-item-manage"
                    href=${manageHref}
                    title=${t("sources.recent.manageNotesTitle")}
                    onClick=${(e) => { e.stopPropagation(); e.preventDefault(); navigate(manageHref); }}
                  >${t("sources.recent.manageNotes")}</a>`
                : (typeof manageDayForDoc !== "function"
                  ? html`<button
                class="source-recent-item-delete"
                title=${t("sources.recent.deleteDocTitle")}
                aria-label=${t("sources.recent.deleteDocLabel")}
                onClick=${(e) => { e.stopPropagation(); e.preventDefault(); onRequestDelete?.(doc); }}
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M2.5 4h11"/>
                  <path d="M5.5 4V2.5A1 1 0 0 1 6.5 1.5h3a1 1 0 0 1 1 1V4"/>
                  <path d="M4 4l.7 9a1.5 1.5 0 0 0 1.5-1.4h3.6a1.5 1.5 0 0 0 1.5-1.4L13 4"/>
                  <path d="M6.5 7v4.5M9.5 7v4.5"/>
                </svg>
              </button>`
                  : null)}
            </div>
            <${RowFiles} doc=${doc} />
          </li>
        `;
      })}
    </ul>
  `;
}
