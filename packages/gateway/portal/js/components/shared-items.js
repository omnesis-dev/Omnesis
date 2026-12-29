// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getSharedItems, enrichSharedItem } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatBytes } from "../lib/model-format.js";
import { FileTypeIcon, fileTypeLabel } from "../lib/file-type-icons.js";
import { PreviewThumbnail } from "./document-preview.js";
import { RowActionMenu } from "./row-action-menu.js";

function LinkIcon() {
  return html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.8M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.8-1.8"/>
  </svg>`;
}

function siteName(url) {
  try { return new URL(url).hostname; } catch { return ""; }
}

function Attachment({ id, item, index, working, enrich, submitting }) {
  const link = item.kind === "url";
  const pending = working || item.status === "pending";
  const file = { filename: item.name, mimeType: item.mimeType };
  const name = item.title || item.name;
  const host = link ? siteName(item.url) : "";
  const detail = link ? (host === name ? "" : host) :
    [fileTypeLabel(file), item.size && formatBytes(item.size)].filter(Boolean).join(" · ");
  const status = pending ? (link ? t("content.capture.shared.fetching") : t("content.capture.shared.pending"))
    : item.refreshState === "failed" ? t("content.capture.shared.kept")
    : item.status !== "ready" ? t("content.capture.shared." + item.status)
    : item.refreshState === "updated" ? t("content.capture.shared.updated")
    : item.refreshState === "unchanged" ? t("content.capture.shared.unchanged") : "";
  const action = item.enrich === "off" ? t("content.capture.shared.enrich")
    : item.enrich === "metadata" ? t("content.capture.shared.full")
    : item.status === "failed" || item.status === "unavailable" || item.refreshState === "failed"
      ? t("content.capture.retry") : t("content.capture.shared.refresh");
  const Tag = item.documentId ? "a" : "div";
  return html`<div class="shared-item">
    <${Tag} class="shared-item-main" href=${item.documentId ? "/portal/doc/" + encodeURIComponent(item.documentId) : undefined} title=${name}>
      <span class="shared-item-icon">${link ? html`<${LinkIcon} />` : html`<${PreviewThumbnail}
        preview=${item.preview}
        className="shared-item-picture"
        fallback=${html`<${FileTypeIcon} ...${file} size=${26} />`}
      />`}</span>
      <span class="shared-item-copy">
        <strong>${name}</strong>
        <span aria-live="polite" class="shared-item-detail">
          ${detail && html`<span>${detail}</span>`}
          ${status && html`<span class=${pending ? "shared-item-busy" : ""}>${status}</span>`}
        </span>
      </span>
    <//>
    ${item.hasOriginal && html`<a class="shared-download" download=${item.name} title=${t("content.capture.shared.download")} aria-label=${t("content.capture.shared.download")} href=${"/notes/share/" + encodeURIComponent(id) + "/original/" + index}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg></a>`}
    ${link && item.status !== "blocked" && !pending && !submitting && html`<${RowActionMenu}
      triggerContent=${html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14-4M4 13a8 8 0 0 0 14 4"/></svg>`}
      label=${action} triggerTitle=${t("content.capture.shared.hint")} items=${[{ label: action, hint: t("content.capture.shared.hint"), onSelect: () => enrich(index) }]} />`}
  </div>`;
}

export function SharedItems({ id }) {
  const [items, setItems] = useState([]);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState(false);
  const [working, setWorking] = useState(null);
  const generation = useRef(0);
  useEffect(() => {
    const token = ++generation.current;
    let timer;
    async function load() {
      if (token !== generation.current) return;
      try {
        const response = await getSharedItems(id);
        if (token !== generation.current) return;
        setItems(response.items);
        setError(false);
        setWorking(null);
        if (response.status === "pending") timer = setTimeout(load, 3000);
      } catch {
        if (token === generation.current) {
          setError(true);
          setWorking(null);
        }
      }
    }
    void load();
    return () => { generation.current++; clearTimeout(timer); };
  }, [id, revision]);
  async function enrich(index) {
    if (working !== null) return;
    generation.current++;
    setWorking(index);
    try {
      await enrichSharedItem(id, index);
      refresh((v) => v + 1);
    } catch {
      setWorking(null);
      setError(true);
    }
  }
  return html`<div class="shared-items">
    ${error && html`<button type="button" class="btn-secondary" onClick=${() => refresh((v) => v + 1)}>${t("content.capture.retry")}</button>`}
    ${!items.length && !error && t("content.capture.shared.pending")}
    ${items.map((item, index) => html`<${Attachment} key=${index} id=${id} item=${item} index=${index} submitting=${working !== null} working=${working === index} enrich=${enrich} />`)}
  </div>`;
}
