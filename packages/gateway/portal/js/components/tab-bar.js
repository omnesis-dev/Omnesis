// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { isPlainNavigation } from "../lib/navigation.js";

// Route destinations are links; local view switches retain the button API.
export function TabBar({ tabs, active, onSelect, style, className, label = "Sections" }) {
  const links = tabs.every((tab) => tab.href);
  const Tag = links ? "nav" : "div";
  return html`
    <${Tag} class=${`config-tabs ${className ?? ""}`.trim()} style=${style ?? ""} aria-label=${label}>
      ${tabs.map((tab) => {
        const selected = active === tab.key;
        const className = `config-tab ${selected ? "active" : ""}`.trim();
        return tab.href
          ? html`<a key=${tab.key} class=${className} href=${tab.href}
              aria-current=${selected ? "page" : undefined}
              onClick=${(event) => {
                if (!onSelect || !isPlainNavigation(event)) return;
                event.preventDefault();
                onSelect(tab.key);
              }}>${tab.label}</a>`
          : html`<button key=${tab.key} type="button" class=${className}
              aria-pressed=${selected} onClick=${() => onSelect?.(tab.key)}>${tab.label}</button>`;
      })}
    </${Tag}>
  `;
}
