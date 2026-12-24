// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useState } from "preact/hooks";
import { getSharedItems, enrichSharedItem } from "../api.js";
import { t } from "../lib/i18n.js";
import { formatDate } from "../lib/locale-format.js";

function ItemList({ id }) {
  const [items, setItems] = useState([]);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState(false);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let live = true;
    let timer;
    async function load() {
      try {
        const response = await getSharedItems(id);
        if (!live) return;
        setItems(response.items);
        setError(false);
        if (response.status === "pending") timer = setTimeout(load, 3000);
      } catch {
        if (live) setError(true);
      }
    }
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [id, revision]);
  async function enrich(index) {
    setWorking(true);
    try {
      await enrichSharedItem(id, index);
      refresh((v) => v + 1);
    } catch {
      setError(true);
    } finally {
      setWorking(false);
    }
  }
  return html`
    ${error && html`<button type="button" class="btn-secondary" onClick=${() => refresh((v) => v + 1)}>${t("content.capture.retry")}</button>`}
    ${!items.length && !error && t("content.capture.shared.pending")}
    ${items.map((item, index) => html`
      <div class="shared-item" key=${index}>
        <strong>${item.name}</strong>
        <span class="note-item-meta">${t("content.capture.shared." + item.status)}
          ${item.fetchedAt && formatDate(item.fetchedAt)}
        </span>
        ${item.url && /^https?:\/\//i.test(item.url) && html`
          <a rel="noreferrer noopener" target="_blank" href=${item.url}>${item.url}</a>
        `}
        ${item.text && html`<div class="shared-item-body">${item.text.split("\n").filter(line => !item.url || (line !== item.url && line !== item.name)).join("\n").trim()}</div>`}
        ${item.hasOriginal && html`<a download=${item.name} href=${"/notes/share/" + encodeURIComponent(id) + "/original/" + index}>${t("content.capture.shared.download")}</a>`}
        ${item.kind === "url" && item.status !== "blocked" && html`
          <button class="btn-secondary" type="button" disabled=${working || item.status === "pending"} onClick=${() => enrich(index)}>${t("content.capture.shared.enrich")}</button>
        `}
      </div>
    `)}
  `;
}

export function SharedItems({ id }) {
  const [open, setOpen] = useState(false);
  return html`
    <div class="shared-items">
      <button class="btn-secondary" type="button" aria-expanded=${open} onClick=${() => setOpen(!open)}>
        ${t("content.capture.shared.title")} ${open ? "▴" : "▾"}
      </button>
      ${open && html`<${ItemList} id=${id} />`}
    </div>
  `;
}
