// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { isPlainNavigation } from "../../lib/navigation.js";
import { lazy } from "../../lib/lazy.js";
import { navigate, replaceRoute } from "../../lib/router.js";

const HOOK_PATH = "/portal/settings/access/approval-hook";
const ApprovalHookView = lazy(() => import("../approval-hook.js").then((module) => module.ApprovalHookView));

/** Opens the gateway-wide hook configuration without fetching its settings here. */
export function ApprovalHookEntry() {
  return html`<a class="btn-secondary access-approval-hook-link" href=${HOOK_PATH} onClick=${(event) => {
    if (!isPlainNavigation(event)) return;
    event.preventDefault();
    navigate(HOOK_PATH);
  }}>Configure hook</a>`;
}

export function AccessApprovalHookPage() {
  return html`<div class="access-approval-hook-page">
    <button type="button" class="doc-back access-page-back" onClick=${() => replaceRoute("/portal/settings/access")}>← Back to Access</button>
    <${ApprovalHookView} />
  </div>`;
}
