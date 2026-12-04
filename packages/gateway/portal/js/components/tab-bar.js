// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { isPlainNavigation } from "../lib/navigation.js";

// Route destinations are links; local view switches retain the button API.
export function TabBar({ tabs, active, onSelect, style, className, label = "Sections", revealActive = false }) {
  const containerRef = useRef(null);
  const activeRef = useRef(null);
  const tabKeys = tabs.map((tab) => tab.key).join("\0");
  useLayoutEffect(() => {
    if (!revealActive) return;
    const container = containerRef.current;
    const selected = activeRef.current;
    if (!container || !selected) return;
    let disposed = false;
    const reveal = () => {
      if (disposed || container.scrollWidth <= container.clientWidth) return;
      const bounds = container.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      const left = bounds.left + container.clientLeft;
      const right = left + container.clientWidth;
      // Move only this horizontal strip; focus and the page's scroll stay put.
      let offset = 0;
      if (item.width > container.clientWidth || item.left < left) offset = item.left - left;
      else if (item.right > right) offset = item.right - right;
      if (offset) container.scrollLeft += offset;
    };
    reveal();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reveal);
    observer?.observe(container);
    observer?.observe(selected);
    return () => { disposed = true; observer?.disconnect(); };
  }, [active, revealActive, tabKeys]);
  const links = tabs.every((tab) => tab.href);
  const Tag = links ? "nav" : "div";
  return html`
    <${Tag} ref=${containerRef} class=${`config-tabs ${className ?? ""}`.trim()} style=${style ?? ""} aria-label=${label}>
      ${tabs.map((tab) => {
        const selected = active === tab.key;
        const className = `config-tab ${selected ? "active" : ""}`.trim();
        return tab.href
          ? html`<a key=${tab.key} ref=${selected ? activeRef : undefined} class=${className} href=${tab.href}
              aria-current=${selected ? "page" : undefined}
              onClick=${(event) => {
                if (!onSelect || !isPlainNavigation(event)) return;
                event.preventDefault();
                onSelect(tab.key);
              }}>${tab.label}</a>`
          : html`<button key=${tab.key} ref=${selected ? activeRef : undefined} type="button" class=${className}
              aria-pressed=${selected} onClick=${() => onSelect?.(tab.key)}>${tab.label}</button>`;
      })}
    </${Tag}>
  `;
}
