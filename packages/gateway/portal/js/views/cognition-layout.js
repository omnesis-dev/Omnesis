// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";
import { Segmented } from "../components/segmented.js";
import { navigate } from "../lib/router.js";

/** Shared catalogue/inspector geometry for Brain records. */
export function BrainSplitView({ selected, className = "", frameRef, children }) {
  return html`<div ref=${frameRef} class=${`brain-split-view${selected ? " has-selection" : ""} ${className}`.trim()}>${children}</div>`;
}

/** A routed close preserves modified clicks and restores the full catalogue. */
export function InspectorClose({ href, label = t("brain.library.closeDetails") }) {
  return html`<a class="brain-inspector-close" href=${href} aria-label=${label} title=${label} onClick=${(event) => {
    if ((event.button != null && event.button !== 0) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }}><span>${t("brain.library.close")}</span><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" /></svg></a>`;
}

export function InspectorSections({ options, value, onChange }) {
  return html`<${Segmented} className="brain-inspector-sections" options=${options} value=${value} onChange=${onChange} />`;
}
