// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A watch's own hook: "Deliver to a URL" on a connected app's watch. Its
// firings go there before any other route, in one of two formats:
//
// - a signed webhook at an address the owner types, which may be a private or
//   Tailscale one. Omnesis makes the signing secret and shows it exactly once,
//   when the hook is made and when the secret is replaced; a replaced secret
//   keeps signing beside the new one for a day.
// - a Claude scheduled task, fired at its API trigger address with its token.
//   The token is never shown again once saved. The task is told the watch and
//   firing ids only, and asks Omnesis about the firing through the connection
//   the owner allows.
//
// A task an agent supplied with the watch is listed as waiting until the owner
// confirms it here or on the watch's approval; until then it receives nothing.

import { html } from "htm/preact";
import { useEffect, useRef, useState } from "preact/hooks";

import {
  confirmWatchHook,
  getWatchHook,
  removeWatchHook,
  rotateWatchHookSecret,
  setWatchHook,
  testWatchHook,
} from "../../api.js";
import { CopyBlock } from "../../components/copy-button.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { errorMessage, timestamp } from "../access/shared.js";

/** The address a Claude task is fired at, as a placeholder. */
const CLAUDE_TASK_PLACEHOLDER = "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire";

/** What the hook's status line says: its state, and its last delivery or error. */
export function watchHookFacts(hook) {
  if (!hook) return [];
  const facts = [];
  if (hook.awaitingOwner) {
    facts.push("Supplied by the agent; it receives nothing until you confirm it.");
  } else if (hook.suspended) {
    facts.push("Suspended after a day of failed deliveries. Save it again to resume.");
  }
  if (!hook.awaitingOwner) {
    facts.push(hook.lastDeliveryAt ? `Last delivery ${timestamp(hook.lastDeliveryAt)}` : "Nothing delivered yet");
  }
  if (hook.lastError) facts.push(`Last error: ${hook.lastError}`);
  if (hook.previousSecretSigning) facts.push("The previous secret also signs until a day after it was replaced.");
  return facts;
}

/** The hook's name in a sentence: the task's trigger id, or the webhook's host. */
export function watchHookName(hook) {
  return hook?.format === "claude_task" ? `the Claude task ${hook.triggerId}` : `the webhook at ${hook?.host}`;
}

/** What one test's result says. */
export function watchHookTestMessage(hook, result) {
  if (!result) return "";
  const name = watchHookName(hook);
  if (result.delivered) return `${name[0].toUpperCase()}${name.slice(1)} accepted the test.`;
  const why = result.status ? `it answered HTTP ${result.status}` : (result.failure ?? "it could not be reached").replaceAll("_", " ");
  return `${name[0].toUpperCase()}${name.slice(1)} did not accept the test: ${why}.`;
}

/** The name of the connection allowed to ask, or of the watch's own when the hook names none. */
export function askConnectionName(hook, choices) {
  if (!hook?.askGrantId) return "this watch's connection";
  return choices.find((choice) => choice.grantId === hook.askGrantId)?.name ?? "a connection that is no longer connected";
}

function AskConnectionSelect({ id, choices, value, onChange, disabled }) {
  return html`<label class="watch-hook-field" for=${id}>
    <span>Connection that may ask Omnesis about each firing</span>
    <select id=${id} value=${value} disabled=${disabled} onChange=${(event) => onChange(event.currentTarget.value)}>
      <option value="">This watch's connection</option>
      ${choices.map((choice) => html`<option key=${choice.grantId} value=${choice.grantId}>${choice.name}</option>`)}
    </select>
  </label>`;
}

/** "Deliver to a URL" on a connected app's watch. */
export function WatchHookPanel({ watchId, onChanged = () => {} }) {
  const [state, setState] = useState({ loaded: false, available: false, hook: null, askConnections: [] });
  const [editing, setEditing] = useState(false);
  const [format, setFormat] = useState("signed");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [askGrantId, setAskGrantId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const inFlightRef = useRef(false);

  async function load() {
    try {
      const payload = await getWatchHook(watchId);
      setState({
        loaded: true,
        available: true,
        hook: payload?.hook ?? null,
        askConnections: payload?.askConnections ?? [],
      });
    } catch (thrown) {
      setState({ loaded: true, available: thrown?.status !== 404, hook: null, askConnections: [] });
      if (thrown?.status !== 404) setError(errorMessage(thrown, "The watch's hook could not be loaded."));
    }
  }

  useEffect(() => {
    load();
  }, [watchId]);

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
      onChanged();
    }
  }

  const save = () =>
    run(async () => {
      const body =
        format === "signed"
          ? { format, url: url.trim() }
          : { format, url: url.trim(), token: token.trim(), ...(askGrantId ? { askGrantId } : {}) };
      const saved = await setWatchHook(watchId, body);
      setEditing(false);
      setToken("");
      if (saved?.secret) setSecret(saved.secret);
      return `Firings now go to ${watchHookName(saved?.hook)}.`;
    }, "The hook could not be saved.");

  const rotate = () =>
    run(async () => {
      const rotated = await rotateWatchHookSecret(watchId);
      setSecret(rotated?.secret ?? "");
      return "The hook has a new signing secret. The previous one keeps signing for a day.";
    }, "The secret could not be replaced.");

  const confirm = () =>
    run(async () => {
      const confirmed = await confirmWatchHook(watchId, askGrantId);
      return `Firings now go to ${watchHookName(confirmed?.hook)}.`;
    }, "The task could not be confirmed.");

  const sendTest = (hook) =>
    run(async () => watchHookTestMessage(hook, (await testWatchHook(watchId))?.result), "The test could not be sent.");

  const remove = () =>
    run(async () => {
      setConfirmRemove(false);
      setSecret("");
      await removeWatchHook(watchId);
      return "The hook is removed. Firings take the watch's other routes again.";
    }, "The hook could not be removed.");

  if (!state.loaded || !state.available) return null;
  const { hook, askConnections } = state;

  const startEditing = (next) => {
    setFormat(next?.format ?? "signed");
    setUrl(next?.url ?? "");
    setToken("");
    setAskGrantId(next?.askGrantId ?? "");
    setEditing(true);
  };

  const ready =
    url.trim() && (format === "signed" || token.trim());
  const form = html`<form
    class="watch-hook-form"
    onSubmit=${(event) => {
      event.preventDefault();
      if (ready) save();
    }}
  >
    <fieldset class="watch-hook-formats" disabled=${busy}>
      <legend>Format</legend>
      <label>
        <input type="radio" name=${`watch-hook-format-${watchId}`} checked=${format === "signed"} onChange=${() => setFormat("signed")} />
        Signed webhook
      </label>
      <label>
        <input type="radio" name=${`watch-hook-format-${watchId}`} checked=${format === "claude_task"} onChange=${() => setFormat("claude_task")} />
        Claude scheduled task
      </label>
    </fieldset>
    <label class="watch-hook-field">
      <span>${format === "signed" ? "Address" : "API trigger address"}</span>
      <input
        type="url"
        inputmode="url"
        autocomplete="off"
        spellcheck=${false}
        placeholder=${format === "signed" ? "https://hooks.example.com/omnesis" : CLAUDE_TASK_PLACEHOLDER}
        value=${url}
        disabled=${busy}
        onInput=${(event) => setUrl(event.currentTarget.value)}
      />
    </label>
    ${format === "claude_task"
      ? html`<label class="watch-hook-field">
            <span>API token</span>
            <input
              type="password"
              autocomplete="off"
              spellcheck=${false}
              value=${token}
              disabled=${busy}
              onInput=${(event) => setToken(event.currentTarget.value)}
            />
          </label>
          <${AskConnectionSelect}
            id=${`watch-hook-ask-${watchId}`}
            choices=${askConnections}
            value=${askGrantId}
            onChange=${setAskGrantId}
            disabled=${busy}
          />
          <p class="watch-hook-note">
            The task is told the watch and firing ids only. To learn what the watch saw, it calls
            ask_omnesis with the firing id through the connection chosen here.
          </p>`
      : html`<p class="watch-hook-note">
          Each firing is a Standard Webhooks POST signed with a secret shown once after saving. A
          private or Tailscale address may use plain http.
        </p>`}
    <div class="watch-hook-actions">
      <button type="submit" class="btn-secondary" disabled=${busy || !ready}>${hook ? "Save" : "Deliver here"}</button>
      ${hook || editing
        ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setEditing(false)}>Cancel</button>`
        : null}
    </div>
  </form>`;

  let body;
  if (!hook && !editing) {
    body = html`<p class="watch-hook-note">
        Send this watch's firings to an address of your own: a signed webhook, or a Claude scheduled task.
      </p>
      <div class="watch-hook-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => startEditing(null)}>Deliver to a URL…</button>
      </div>`;
  } else if (editing) {
    body = form;
  } else if (hook.awaitingOwner) {
    body = html`<p class="watch-hook-facts">${watchHookFacts(hook).join(" · ")}</p>
      <${AskConnectionSelect}
        id=${`watch-hook-confirm-ask-${watchId}`}
        choices=${askConnections}
        value=${askGrantId}
        onChange=${setAskGrantId}
        disabled=${busy}
      />
      <div class="watch-hook-actions">
        <button type="button" class="btn-primary" disabled=${busy} onClick=${confirm}>Confirm task</button>
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmRemove(true)}>Remove</button>
      </div>`;
  } else {
    body = html`<p class="watch-hook-facts">${watchHookFacts(hook).join(" · ")}</p>
      ${hook.format === "claude_task"
        ? html`<p class="watch-hook-facts">${`Asks Omnesis through ${askConnectionName(hook, askConnections)}.`}</p>`
        : null}
      <div class="watch-hook-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => sendTest(hook)}>Send test</button>
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => startEditing(hook)}>
          ${hook.suspended ? "Resume or change…" : "Change…"}
        </button>
        ${hook.format === "signed"
          ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${rotate}>New secret</button>`
          : null}
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmRemove(true)}>Remove</button>
      </div>`;
  }

  return html`<div class="watch-hook" aria-label="Deliver to a URL">
    <div class="watch-hook-head">
      <h3>Deliver to a URL</h3>
      ${hook && !editing
        ? html`<span class="watch-hook-kind">${hook.format === "claude_task" ? "Claude task" : "Signed webhook"}</span>
            <code class="watch-hook-url">${hook.format === "claude_task" ? hook.triggerId : hook.url}</code>
            ${hook.suspended ? html`<span class="access-revoked">Suspended</span>` : null}
            ${hook.awaitingOwner ? html`<span class="privacy-item-status warning">Waiting for you</span>` : null}`
        : null}
    </div>
    ${body}
    ${secret
      ? html`<div class="watch-hook-secret" role="status">
          <p><strong>Signing secret.</strong> Give it to the receiver now: it is not shown again. The receiver checks each firing's Standard Webhooks signature with it.</p>
          <${CopyBlock} text=${secret} title="Copy the signing secret" />
          <button type="button" class="btn-secondary" onClick=${() => setSecret("")}>Done</button>
        </div>`
      : null}
    ${notice && html`<p class="access-notice" role="status">${notice}</p>`}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
    <${ConfirmModal}
      open=${confirmRemove}
      title="Remove this watch's hook?"
      body=${html`<p>Its firings take the watch's other routes again${hook?.format === "signed" ? ", and the receiver's signing secret stops working" : ""}.</p>`}
      confirmLabel="Remove hook"
      destructive
      onConfirm=${remove}
      onCancel=${() => setConfirmRemove(false)}
    />
  </div>`;
}
