// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { configureApprovalHook, getApprovalHook, revokeApprovalHook, rotateApprovalHook } from "../api.js";
import { ConfirmModal } from "../components/confirm-modal.js";

const FAILURE = "The approval hook could not be updated. Try again.";

export function ApprovalHookView() {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [url, setUrl] = useState("");
  const [mode, setMode] = useState("signed");
  const [publicKey, setPublicKey] = useState("");
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(null);
  // The credential exists only in this mounted page, never in persistent browser storage.
  const [credential, setCredential] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const secretInput = useRef(null);
  const errorRef = useRef(null);
  const urlInput = useRef(null);
  const editButton = useRef(null);
  const focusAfterRender = useRef(null);
  const mounted = useRef(false);
  const locked = useRef(false);

  function install(next) {
    // Keep the one-time bearer separate from the settings projection.
    setSettings({ enabled: next.enabled, url: next.url, publicKey: next.publicKey });
    setUrl(next.url ?? "");
    setPublicKey(next.publicKey ?? "");
    setMode(next.enabled && !next.publicKey ? "bearer" : "signed");
    setTrusted(false);
    setEditing(!next.enabled);
  }

  async function load() {
    setLoading(true);
    setError("");
    try {
      const next = await getApprovalHook();
      if (mounted.current) install(next);
    } catch (failure) {
      if (mounted.current) setError(failure.serverMessage || "The approval hook settings could not be loaded.");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (credential) secretInput.current?.focus();
  }, [credential]);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);
  useEffect(() => {
    const target = focusAfterRender.current;
    focusAfterRender.current = null;
    if (target === "url") urlInput.current?.focus();
    if (target === "edit") editButton.current?.focus();
  }, [editing, credential]);

  const changed = settings && (url.trim() !== (settings.url ?? "")
    || (mode === "signed" ? publicKey.trim() : "") !== (settings.publicKey ?? "").trim());
  const blocked = busy || Boolean(credential);

  async function mutate(action) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (action === "revoke") {
        await revokeApprovalHook();
        if (!mounted.current) return;
        install({ enabled: false, url: null, publicKey: null });
        setCredential("");
        setNotice("Hook disabled. Its credential can no longer submit decisions.");
      } else {
        const next = action === "rotate" ? await rotateApprovalHook() : await configureApprovalHook({
          url: url.trim(),
          ...(mode === "signed" ? { publicKey: publicKey.trim() } : {}),
        });
        if (!mounted.current) return;
        install(next);
        setCredential(next.bearerToken);
        setCopyStatus("");
        setNotice(action === "rotate" ? "Credential rotated. The previous credential is revoked." : "Approval hook enabled.");
      }
    } catch (failure) {
      if (mounted.current) setError(failure.serverMessage || failure.stepUp && failure.message || FAILURE);
    } finally {
      locked.current = false;
      if (mounted.current) { setBusy(false); setConfirm(null); }
    }
  }

  function submit(event) {
    event.preventDefault();
    if (blocked || !trusted || !url.trim() || mode === "signed" && !publicKey.trim()) return;
    if (settings.enabled) setConfirm("replace");
    else mutate("save");
  }

  async function copyCredential() {
    try {
      await navigator.clipboard.writeText(credential);
      if (mounted.current) setCopyStatus("Credential copied. Store it securely in your service.");
    } catch {
      secretInput.current?.focus();
      secretInput.current?.select();
      if (mounted.current) setCopyStatus("Select and copy the credential manually. Store it securely in your service.");
    }
  }

  const confirmation = {
    replace: { title: "Replace approval hook?", label: "Replace hook", body: "This immediately revokes the current credential and outstanding event receipts. Pending approvals will be sent to the saved service with a new credential. Update your service before it can submit decisions again." },
    rotate: { title: "Rotate the decision credential?", label: "Rotate credential", body: "The previous credential and outstanding event receipts stop working immediately. You will receive a new credential once; install it in your service. Pending approvals will be delivered again." },
    revoke: { title: "Disable approval hook?", label: "Disable hook", body: "This stops deliveries and revokes the service’s permission to submit decisions. Details already sent cannot be recalled, and completed decisions remain in effect. Pending approvals stay available in the app." },
  }[confirm];

  const errorPanel = error && html`<p id="hook-error" ref=${errorRef} tabindex="-1" class="approval-hook-error" role="alert">${error}</p>`;
  const docsUrl = "https://omnesis.dev/docs/connect#approval-hook";

  return html`<section class="approval-hook-view" aria-labelledby="approval-hook-title" aria-busy=${loading || busy}>
    <div class="approval-hook-heading">
      <div><h2 id="approval-hook-title">Approval hook</h2>
        <p class="approval-hook-hint">Review approvals in a service you run, such as a bot in your agent’s conversation.</p></div>
      ${settings && html`<span class=${`portal-pill ${settings.enabled ? "portal-pill-accent" : "portal-pill-muted"}`}>${settings.enabled ? "Enabled" : "Off"}</span>`}
    </div>
    ${notice && html`<p class="approval-hook-notice" role="status">${notice}</p>`}
    ${loading ? html`<p role="status">Loading approval hook…</p>` : !settings ? html`
      ${errorPanel}<button class="btn-secondary" onClick=${load}>Retry</button>
    ` : html`
      <p class="approval-hook-warning">The service receives proposed disclosures <strong>before you approve them</strong> and can decide every pending privacy approval.</p>
      <div class="approval-hook-layout">
        <div class="approval-hook-main">
          ${credential ? html`<div class="approval-hook-secret" aria-labelledby="hook-credential-title">
            <h3 id="hook-credential-title">Save your decision credential</h3>
            <p>This credential is shown only now. Store it securely in your service; it authorizes decisions on every pending approval handled by this hook. It will disappear when you leave this page or choose “I’ve saved the credential”.</p>
            <label for="hook-credential">Bearer credential</label>
            <div class="approval-hook-copy"><input id="hook-credential" ref=${secretInput} type="text" readonly value=${credential} autocomplete="off" spellcheck="false" />
              <button type="button" class="btn-secondary" onClick=${copyCredential}>Copy credential</button></div>
            ${copyStatus && html`<p role="status">${copyStatus}</p>`}
            <button type="button" class="btn-primary" onClick=${() => { focusAfterRender.current = "edit"; setCredential(""); setCopyStatus(""); setNotice(""); }}>I’ve saved the credential</button>
          </div>` : editing ? html`
            <form class="approval-hook-form" onSubmit=${submit} aria-describedby=${error ? "hook-error" : undefined}>
              <fieldset disabled=${busy}>
                <legend>${settings.enabled ? "Edit configuration" : "Service configuration"}</legend>
                <p class="approval-hook-preparation">Have your HTTPS service ready. <a href=${docsUrl} target="_blank" rel="noopener noreferrer">Prepare your service ↗</a></p>
                <div class="approval-hook-field">
                  <label for="hook-url">Webhook URL</label>
                  <input id="hook-url" ref=${urlInput} type="url" required pattern="https://.+" title="Use an HTTPS URL." maxlength="4096" placeholder="https://approvals.example.org/omnesis" value=${url}
                    aria-describedby="hook-url-help" onInput=${(event) => { setUrl(event.currentTarget.value); setTrusted(false); }} />
                  <p id="hook-url-help" class="approval-hook-hint">An HTTPS endpoint that receives approval events and acknowledges delivery.</p>
                </div>
                <div class="approval-hook-field">
                  <label for="hook-auth">Authentication</label>
                  <select id="hook-auth" value=${mode} aria-describedby="hook-auth-help" onChange=${(event) => { setMode(event.currentTarget.value); setTrusted(false); }}>
                    <option value="signed" selected=${mode === "signed"}>Bearer + signing key (recommended)</option>
                    <option value="bearer" selected=${mode === "bearer"}>Bearer only</option>
                  </select>
                  <p id="hook-auth-help" class="approval-hook-hint">${mode === "signed"
                    ? "Omnesis verifies key possession before sending private details and requires a signature on every decision. The service keeps its private key."
                    : "HTTPS and your chosen URL establish who receives the details. Anyone holding the bearer credential can submit decisions; no signing key is checked."}</p>
                </div>
                ${mode === "signed" && html`<div class="approval-hook-field">
                  <label for="hook-public-key">Ed25519 public signing key</label>
                  <textarea id="hook-public-key" required maxlength="4096" rows="3" spellcheck="false" placeholder="-----BEGIN PUBLIC KEY-----" value=${publicKey}
                    aria-describedby="hook-key-help" onInput=${(event) => { setPublicKey(event.currentTarget.value); setTrusted(false); }} />
                  <p id="hook-key-help" class="approval-hook-hint">Paste the service’s PEM public key. Never paste a private key.</p>
                </div>`}
                <label class="approval-hook-consent"><input type="checkbox" checked=${trusted} onChange=${(event) => setTrusted(event.currentTarget.checked)} />
                  <span>I trust this service to receive proposed disclosures and decide every pending approval handled by this hook.</span></label>
                ${errorPanel}
                <div class="approval-hook-actions">
                  <button type="submit" class="btn-primary" disabled=${busy || !trusted || !url.trim() || mode === "signed" && !publicKey.trim() || settings.enabled && !changed}>
                    ${busy ? "Saving…" : settings.enabled ? "Save replacement" : "Enable hook"}
                  </button>
                  ${settings.enabled && html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => { focusAfterRender.current = "edit"; install(settings); setError(""); }}>Cancel</button>`}
                </div>
                ${settings.enabled && html`<p class="approval-hook-hint">Saving replaces the hook and generates a new credential. The current configuration stays active until you save.</p>`}
              </fieldset>
            </form>
          ` : html`<section class="approval-hook-summary" aria-labelledby="hook-saved-title">
            <div class="approval-hook-section-heading"><h3 id="hook-saved-title">Saved configuration</h3>
              <button ref=${editButton} type="button" class="btn-secondary" disabled=${busy} onClick=${() => { focusAfterRender.current = "url"; setEditing(true); setNotice(""); setError(""); }}>Edit configuration</button></div>
            <dl class="approval-hook-saved-values">
              <div><dt>Webhook URL</dt><dd><code>${settings.url}</code></dd></div>
              <div><dt>Authentication</dt><dd>${settings.publicKey ? "Bearer + signing key" : "Bearer only"}</dd></div>
            </dl>
            ${settings.publicKey && html`<details class="approval-hook-key"><summary>View public signing key</summary><pre>${settings.publicKey}</pre></details>`}
          </section>`}
          ${settings.enabled && !editing && html`<section class="approval-hook-management" aria-label="Manage service access">
            <div class="approval-hook-actions">
              ${!credential && html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirm("rotate")}>Rotate credential</button>`}
              <button type="button" class="btn-secondary approval-hook-disable" disabled=${busy} onClick=${() => setConfirm("revoke")}>Disable hook</button>
            </div>
            <p>${credential ? "Stop sharing approvals with this service by disabling the hook." : "Rotate a lost or exposed credential, or stop sharing approvals with this service."}</p>
            ${errorPanel}
          </section>`}
        </div>
        <aside class="approval-hook-context" aria-label="Trust and integration guidance">
          <h3>Trust and scope</h3>
          <p>The service can approve or decline every pending privacy approval, across all agents and workflows. This includes held answers, Watch privacy approvals and Watch instruction changes.</p>
          <p>Authentication identifies the service. It must show the complete review and verify who is deciding. Device enrollment and agent access are outside this hook.</p>
          <p>If delivery fails, approvals remain available in the app. The first valid decision in either place wins.</p>
          <details class="approval-hook-integration"><summary>Service integration</summary>
            <p>The service displays Omnesis’s complete review text with Approve and Decline, authenticates the person, and submits their decision separately from acknowledging delivery. It can handle future approval types without a new interface.</p>
            <p>Decision endpoint: <code>/privacy/approval-hook/decisions</code> on this gateway’s HTTPS address.</p>
            <p><a href=${docsUrl} target="_blank" rel="noopener noreferrer">Configuration and integration documentation ↗</a></p>
          </details>
        </aside>
      </div>
    `}
    <${ConfirmModal} open=${Boolean(confirmation)} title=${confirmation?.title} body=${confirmation?.body}
      confirmLabel=${busy ? "Working…" : confirmation?.label} destructive confirmDisabled=${busy} cancelDisabled=${busy}
      onCancel=${() => setConfirm(null)} onConfirm=${() => mutate(confirm === "replace" ? "save" : confirm)} />
  </section>`;
}
