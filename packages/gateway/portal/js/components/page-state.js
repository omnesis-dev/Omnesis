// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "./loading.js";

/** A route-level read boundary; domain copy and recovery stay with its caller. */
export function PageState({ loading = false, title, message, error, onRetry, action, children }) {
  if (loading) return html`<${Loading} label=${message || "Loading…"} />`;
  return html`<section class=${`portal-page-state${error ? " error" : ""}`} role=${error ? "alert" : undefined}>
    <h2>${title || (error ? "Couldn't load this page" : "Nothing here yet")}</h2>
    ${message && html`<p>${message}</p>`}
    ${onRetry && html`<button type="button" class="btn-secondary" onClick=${onRetry}>Try again</button>`}
    ${action}
    ${error && html`<details><summary>Technical details</summary><pre>${error.message || String(error)}</pre></details>`}
    ${children}
  </section>`;
}
