// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { sourceIcon } from "../lib/format.js";
import { t } from "../lib/i18n.js";
import { findSourceTokens, removeSourceFilter, toggleSourceFilter } from "../lib/search-source-filter.js";

/** Only the popover and its local filter are transient. The query owns every selection. */
export function SearchSourcePicker({ chips, query, onEdit }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const root = useRef(null);
  const trigger = useRef(null);
  const input = useRef(null);
  const popupId = useId();
  const tokens = new Set(findSourceTokens(query).map(({ value }) => value.toLowerCase()));
  const active = (chip) => tokens.has(chip.type.toLowerCase());
  const selected = chips.filter(active);
  const term = filter.trim().toLowerCase();
  const visible = chips.filter(({ label, type }) => label.toLowerCase().includes(term) || type.toLowerCase().includes(term));

  useLayoutEffect(() => {
    if (!open) return;
    input.current?.focus();
    const outside = (event) => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function onKeyDown(event) {
    if (!open || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    } else if (event.target === input.current && event.key === "Enter") {
      event.preventDefault();
      if (visible.length) onEdit(toggleSourceFilter(query, visible[0].type));
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = [input.current, ...root.current.querySelectorAll(".search-source-option")];
      const index = items.indexOf(event.target);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  }

  function remove(chipsToRemove) {
    // Preserve exact-account filters, quoted text and any terms outside this picker.
    onEdit(chipsToRemove.reduce((text, chip) => removeSourceFilter(text, chip.type), query));
    trigger.current?.focus();
  }

  return html`
    <div class="search-source-chips" role="group" aria-label=${t("content.search.filterBySourceAria")}>
      <div class="search-source-picker" ref=${root}>
        <button ref=${trigger} onKeyDown=${onKeyDown} type="button" class="search-source-trigger" aria-expanded=${open}
          aria-haspopup="dialog" aria-controls=${open ? popupId : undefined}
          onClick=${() => { setFilter(""); setOpen(!open); }}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>
          </svg>
          ${t("content.search.sources")}
        </button>
        ${open && html`
          <div class="search-source-popup" id=${popupId} role="dialog" aria-label=${t("content.search.filterBySourceAria")}>
            <input type="search" ref=${input} onKeyDown=${onKeyDown} class="search-source-find" value=${filter}
              placeholder=${t("content.search.searchSources")} aria-label=${t("content.search.searchSources")}
              onInput=${(event) => setFilter(event.currentTarget.value)} />
            <div class="search-source-options">
              ${visible.map((chip) => html`
                <button key=${chip.type} type="button" class="search-source-option" onKeyDown=${onKeyDown} role="checkbox" aria-checked=${active(chip)}
                  title=${t(active(chip) ? "content.search.removeSourceFilter" : "content.search.addSourceFilter", { type: chip.type })}
                  onClick=${() => onEdit(toggleSourceFilter(query, chip.type))}>
                  <span aria-hidden="true" class="source-icon-wrap">${sourceIcon(chip.type)}</span>
                  <span class="search-source-label">${chip.label}</span>
                  ${active(chip) && html`<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m4 12 5 5L20 6"/></svg>`}
                </button>
              `)}
              ${!visible.length && html`<div class="search-source-empty" role="status">${t("content.search.noMatchingSources")}</div>`}
            </div>
          </div>
        `}
      </div>
      ${selected.map((chip) => html`
        <button key=${chip.type} type="button" class="search-source-chip" onClick=${() => remove([chip])}
          aria-label=${t("content.search.removeSourceFilter", { type: chip.label })}>
          <span aria-hidden="true">${sourceIcon(chip.type, { size: 14 })}</span>
          <span class="search-source-label">${chip.label}</span>
          <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" stroke="currentColor" stroke-width="1.6"><path d="m3 3 10 10M13 3 3 13"/></svg>
        </button>
      `)}
      ${selected.length > 1 && html`<button type="button" class="search-source-clear" onClick=${() => remove(selected)}>${t("content.search.clearSources")}</button>`}
    </div>
  `;
}
