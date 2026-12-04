// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A connection's watch hook: the address where its host receives the watch
// firings of its agents that registered no webhook of their own.
//
// The owner types the address, so it may be a private or Tailscale one. Omnesis
// makes the signing secret and shows it exactly once — when the hook is set and
// when the secret is replaced — so the host can check each firing's Standard
// Webhooks signature. A replaced secret keeps signing beside the new one for a
// day. Send test posts one signed test firing at once and says whether the host
// accepted it; a hook suspended after a day of failed deliveries resumes when
// it is saved again.
//
// The section is offered while the Watches Lab feature is on. With it off, a
// hook set before still shows, read-only, so the owner can see it and remove
// it; the gateway sends nothing to it then, and without one the gateway
// answers 404 and the section renders nothing.

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  getConnectionHook,
  removeConnectionHook,
  rotateConnectionHookSecret,
  setConnectionHook,
  testConnectionHook,
} from "../../api.js";
import { CopyBlock } from "../../components/copy-button.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { errorMessage, timestamp } from "./shared.js";

/** What the hook's status line says: its state, and its last delivery or error. */
export function connectionHookFacts(hook) {
  if (!hook) return [];
  const facts = [];
  if (hook.suspended) facts.push(t("access.hook.suspendedFact"));
  facts.push(hook.lastDeliveryAt ? t("access.hook.lastDelivery", { time: timestamp(hook.lastDeliveryAt) }) : t("access.hook.nothingDelivered"));
  if (hook.lastError) facts.push(t("access.hook.lastError", { error: hook.lastError }));
  if (hook.previousSecretSigning) facts.push(t("access.hook.previousSecretFact"));
  return facts;
}

/** What one test firing's result says. */
export function connectionHookTestMessage(result) {
  if (!result) return "";
  if (result.delivered) return t("access.hook.testAccepted", { host: result.host });
  const why = result.status ? t("access.hook.testStatusWhy", { status: result.status }) : (result.failure ?? t("access.hook.testUnreachableWhy")).replaceAll("_", " ");
  return t("access.hook.testRejected", { host: result.host, why });
}

/** The connection's watch hook, under its agent host binding. */
export function ConnectionHook({ connectionId, offered = false, disabled = false }) {
  const [state, setState] = useState({ loaded: false, available: false, hook: null });
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inFlightRef = useRef(false);

  async function load() {
    try {
      const payload = await getConnectionHook(connectionId);
      setState({ loaded: true, available: true, hook: payload?.hook ?? null });
    } catch (thrown) {
      setState({ loaded: true, available: thrown?.status !== 404, hook: null });
      if (thrown?.status !== 404) setError(errorMessage(thrown, t("access.hook.loadError")));
    }
  }

  useEffect(() => {
    load();
  }, [connectionId, offered]);

  /** Runs one change, says what it did, and reloads the hook either way. */
  async function run(action, failure) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    try {
      const said = await action();
      setError("");
      setNotice(said);
    } catch (thrown) {
      setNotice("");
      setError(errorMessage(thrown, failure));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      await load();
    }
  }

  const save = () =>
    run(async () => {
      const saved = await setConnectionHook(connectionId, url.trim());
      setEditing(false);
      if (saved?.secret) {
        setSecret(saved.secret);
        return t("access.hook.savedSecretNotice", { host: saved.hook.host });
      }
      return t("access.hook.savedNotice", { host: saved?.hook?.host ?? t("access.hook.newAddressFallback") });
    }, t("access.hook.saveError"));

  const rotate = () =>
    run(async () => {
      const rotated = await rotateConnectionHookSecret(connectionId);
      setSecret(rotated?.secret ?? "");
      return t("access.hook.rotatedNotice");
    }, t("access.hook.rotateError"));

  const sendTest = () =>
    run(async () => connectionHookTestMessage((await testConnectionHook(connectionId))?.result), t("access.hook.testError"));

  const remove = () =>
    run(async () => {
      setConfirmRemove(false);
      setSecret("");
      await removeConnectionHook(connectionId);
      return t("access.hook.removedNotice");
    }, t("access.hook.removeError"));

  if (!state.loaded || !state.available) return null;
  const { hook } = state;
  if (!offered && !hook) return null;
  const inputId = `access-hook-url-${connectionId}`;
  const locked = busy || disabled;
  const form = html`<form
    class="access-hook-form"
    onSubmit=${(event) => {
      event.preventDefault();
      if (url.trim()) save();
    }}
  >
    <input
      id=${inputId}
      type="url"
      inputmode="url"
      autocomplete="off"
      spellcheck=${false}
      aria-label=${t("access.hook.addressAria")}
      placeholder="https://agents.example.com/omnesis"
      value=${url}
      disabled=${locked}
      onInput=${(event) => setUrl(event.currentTarget.value)}
    />
    <button type="submit" class="btn-secondary" disabled=${locked || !url.trim()}>${hook ? t("access.hook.save") : t("access.hook.setHook")}</button>
    ${hook
      ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setEditing(false)}>${t("access.hook.cancel")}</button>`
      : null}
  </form>`;

  return html`<div class="access-hook" aria-label=${t("access.hook.title")}>
    <div class="access-hook-head">
      <span class="access-host-new-label">${t("access.hook.title")}</span>
      ${hook
        ? html`<code class="access-hook-url">${hook.url}</code>
            ${hook.suspended ? html`<span class="access-revoked">${t("access.hook.suspended")}</span>` : null}`
        : html`<span class="access-hook-note">${t("access.hook.emptyNote")}</span>`}
    </div>
    ${hook && !offered
      ? html`<p class="access-hook-facts">${t("access.hook.labOffNote")}</p>
          <div class="access-hook-actions">
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmRemove(true)}>${t("access.hook.remove")}</button>
          </div>`
      : hook && !editing
      ? html`<p class="access-hook-facts">${connectionHookFacts(hook).join(" · ")}</p>
          <div class="access-hook-actions">
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${sendTest}>${t("access.hook.sendTest")}</button>
            <button
              type="button"
              class="btn-secondary"
              disabled=${locked}
              onClick=${() => {
                setUrl(hook.url);
                setEditing(true);
              }}
            >
              ${hook.suspended ? t("access.hook.resumeOrChange") : t("access.hook.changeAddress")}
            </button>
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${rotate}>${t("access.hook.newSecret")}</button>
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${() => setConfirmRemove(true)}>${t("access.hook.remove")}</button>
          </div>`
      : form}
    ${secret
      ? html`<div class="access-hook-secret" role="status">
          <p><strong>${t("access.hook.secretBold")}</strong>${t("access.hook.secretBody")}</p>
          <${CopyBlock} text=${secret} title=${t("access.hook.copySecretTitle")} />
          <button type="button" class="btn-secondary" onClick=${() => setSecret("")}>${t("access.hook.done")}</button>
        </div>`
      : null}
    ${notice && html`<p class="access-notice" role="status">${notice}</p>`}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
    <${ConfirmModal}
      open=${confirmRemove}
      title=${t("access.hook.removeTitle")}
      body=${html`<p>${t("access.hook.removeBody")}</p>`}
      confirmLabel=${t("access.hook.removeConfirm")}
      destructive
      onConfirm=${remove}
      onCancel=${() => setConfirmRemove(false)}
    />
  </div>`;
}
