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
  if (hook.suspended) facts.push("Suspended after a day of failed deliveries. Save it again to resume.");
  facts.push(hook.lastDeliveryAt ? `Last delivery ${timestamp(hook.lastDeliveryAt)}` : "Nothing delivered yet");
  if (hook.lastError) facts.push(`Last error: ${hook.lastError}`);
  if (hook.previousSecretSigning) facts.push("The previous secret also signs until a day after it was replaced.");
  return facts;
}

/** What one test firing's result says. */
export function connectionHookTestMessage(result) {
  if (!result) return "";
  if (result.delivered) return `${result.host} accepted the test firing.`;
  const why = result.status ? `it answered HTTP ${result.status}` : (result.failure ?? "it could not be reached").replaceAll("_", " ");
  return `${result.host} did not accept the test firing: ${why}.`;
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
      if (thrown?.status !== 404) setError(errorMessage(thrown, "The watch hook could not be loaded."));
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
        return `Firings now go to ${saved.hook.host}.`;
      }
      return `The hook now sends to ${saved?.hook?.host ?? "the new address"}.`;
    }, "The hook could not be saved.");

  const rotate = () =>
    run(async () => {
      const rotated = await rotateConnectionHookSecret(connectionId);
      setSecret(rotated?.secret ?? "");
      return "The hook has a new signing secret. The previous one keeps signing for a day.";
    }, "The secret could not be replaced.");

  const sendTest = () =>
    run(async () => connectionHookTestMessage((await testConnectionHook(connectionId))?.result), "The test firing could not be sent.");

  const remove = () =>
    run(async () => {
      setConfirmRemove(false);
      setSecret("");
      await removeConnectionHook(connectionId);
      return "The hook is removed. Firings no agent webhook takes now reach you instead.";
    }, "The hook could not be removed.");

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
      aria-label="Hook address"
      placeholder="https://agents.example.com/omnesis"
      value=${url}
      disabled=${locked}
      onInput=${(event) => setUrl(event.currentTarget.value)}
    />
    <button type="submit" class="btn-secondary" disabled=${locked || !url.trim()}>${hook ? "Save" : "Set hook"}</button>
    ${hook
      ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setEditing(false)}>Cancel</button>`
      : null}
  </form>`;

  return html`<div class="access-hook" aria-label="Watch hook">
    <div class="access-hook-head">
      <span class="access-host-new-label">Watch hook</span>
      ${hook
        ? html`<code class="access-hook-url">${hook.url}</code>
            ${hook.suspended ? html`<span class="access-revoked">Suspended</span>` : null}`
        : html`<span class="access-hook-note">Where the host receives the watch firings of agents that registered no webhook of their own. Without a hook, those firings come to you.</span>`}
    </div>
    ${hook && !offered
      ? html`<p class="access-hook-facts">Watches is off in Omnesis Lab, so nothing is sent to this hook.</p>
          <div class="access-hook-actions">
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmRemove(true)}>Remove</button>
          </div>`
      : hook && !editing
      ? html`<p class="access-hook-facts">${connectionHookFacts(hook).join(" · ")}</p>
          <div class="access-hook-actions">
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${sendTest}>Send test</button>
            <button
              type="button"
              class="btn-secondary"
              disabled=${locked}
              onClick=${() => {
                setUrl(hook.url);
                setEditing(true);
              }}
            >
              ${hook.suspended ? "Resume or change…" : "Change address…"}
            </button>
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${rotate}>New secret</button>
            <button type="button" class="btn-secondary" disabled=${locked} onClick=${() => setConfirmRemove(true)}>Remove</button>
          </div>`
      : form}
    ${secret
      ? html`<div class="access-hook-secret" role="status">
          <p><strong>Signing secret.</strong> Give it to the host now: it is not shown again. The host checks each firing’s Standard Webhooks signature with it.</p>
          <${CopyBlock} text=${secret} title="Copy the signing secret" />
          <button type="button" class="btn-secondary" onClick=${() => setSecret("")}>Done</button>
        </div>`
      : null}
    ${notice && html`<p class="access-notice" role="status">${notice}</p>`}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
    <${ConfirmModal}
      open=${confirmRemove}
      title="Remove the watch hook?"
      body=${html`<p>Firings that no agent's own webhook takes will come to you instead, and the host's signing secret stops working.</p>`}
      confirmLabel="Remove hook"
      destructive
      onConfirm=${remove}
      onCancel=${() => setConfirmRemove(false)}
    />
  </div>`;
}
