// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { navigate } from "../lib/router.js";
import { ConfidentialShield } from "./confidential-shield.js";
import { t, tRich } from "../lib/i18n.js";
import { formatDate, formatTime } from "../lib/locale-format.js";

/** Shared navigation marker; diagnostic details belong on Models. */
export function WarningTriangle({ label }) {
  return html`<span class="warning-triangle" role="img" aria-label=${label} title=${label}>
    <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
      <path d="M10 2 19 18H1Z"/><path d="M10 7v5"/><circle cx="10" cy="15" r=".8" fill="currentColor" stroke="none"/>
    </svg>
  </span>`;
}

export function ModelHealthWarnings({ overview, role = null }) {
  const capabilities = overview.capabilities ?? [];
  const warnings = (overview.inference?.health?.warnings ?? [])
    .filter((warning) => (!role || warning.role === role)
      && capabilities.some((capability) => capability.role === warning.role));
  if (!warnings.length) return null;

  return html`<section class="model-health-warnings" aria-label=${t("settings.modelHealth.regionLabel")}>
    ${warnings.map((warning) => {
      const capability = capabilities.find((cap) => cap.role === warning.role);
      const display = overview.assignmentDisplays?.[warning.role];
      return html`<article key=${warning.role} class="model-health-warning" role="status">
        <${WarningTriangle} label=${t("settings.modelHealth.triangleLabel")} />
        <div class="model-health-warning-content">
          <h3>${t("settings.modelHealth.heading", { title: capability.title })}</h3>
          <p>${display?.modelName ? [display.providerLabel, display.modelName].filter(Boolean).join(" · ") : warning.assignment}${display?.confidential ? html` <${ConfidentialShield} focusable />` : null}</p>
          <p>${warning.message}</p>
          <p class="model-health-warning-meta">${tRich("settings.modelHealth.meta", {
            count: warning.consecutiveFailures,
            time: html`<time datetime=${new Date(warning.lastFailedAt).toISOString()}>${formatDate(warning.lastFailedAt)} ${formatTime(warning.lastFailedAt)}</time>`,
          })}</p>
          ${!role && html`<a href=${`/portal/settings/models/${warning.role}`}
            onClick=${(event) => { event.preventDefault(); navigate(`/portal/settings/models/${warning.role}`); }}
          >${t("settings.modelHealth.reviewLink", { title: capability.title })}</a>`}
        </div>
      </article>`;
    })}
  </section>`;
}
