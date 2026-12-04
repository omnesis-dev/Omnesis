// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getApprovalHook } from "../../api.js";
import { isPlainNavigation } from "../../lib/navigation.js";
import { lazy } from "../../lib/lazy.js";
import { navigate, replaceRoute } from "../../lib/router.js";

const HOOK_PATH = "/portal/settings/access/approval-hook";
const ApprovalHookView = lazy(() => import("../approval-hook.js").then((module) => module.ApprovalHookView));

/** The service's authority is global, separate from the agent-level access list. */
export function ApprovalHookEntry() {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const request = useRef(0);

  async function load() {
    const version = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await getApprovalHook();
      if (mounted.current && version === request.current) setSettings(next);
    } catch {
      if (mounted.current && version === request.current) setError("Approval hook settings could not be loaded.");
    } finally {
      if (mounted.current && version === request.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, []);

  return html`<section class="access-approval-hook" aria-labelledby="access-hook-title">
    <div class="access-approval-hook-copy">
      <div class="access-approval-hook-heading"><h3 id="access-hook-title">Approval hook</h3>
        <span class=${`portal-pill ${settings?.enabled ? "portal-pill-accent" : "portal-pill-muted"}`}>
          ${loading ? "Loading…" : error ? "Unavailable" : settings?.enabled ? "Enabled" : "Off"}
        </span>
      </div>
      <p>Let a service you trust receive proposed disclosures before approval and decide privacy approvals for all agents and workflows.</p>
      ${settings?.enabled && !error && html`<p class="access-approval-hook-saved"><code>${settings.url}</code> · ${settings.publicKey ? "Bearer + signing key" : "Bearer only"}</p>`}
      ${error && html`<p class="access-error" role="alert">${error} <button type="button" class="btn-secondary" onClick=${load}>Retry</button></p>`}
    </div>
    <a class="btn-secondary access-approval-hook-link" href=${HOOK_PATH} onClick=${(event) => {
      if (!isPlainNavigation(event)) return;
      event.preventDefault();
      navigate(HOOK_PATH);
    }}>${settings?.enabled ? "Manage hook" : "Configure hook"}</a>
  </section>`;
}

export function AccessApprovalHookPage() {
  return html`<div class="access-approval-hook-page">
    <button type="button" class="doc-back access-page-back" onClick=${() => replaceRoute("/portal/settings/access")}>← Back to Access</button>
    <${ApprovalHookView} />
  </div>`;
}
