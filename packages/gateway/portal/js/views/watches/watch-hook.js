// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Where a connected app's watch sends its firings, and the chooser that
// changes it: the app that asked for the watch (the default), a Claude
// scheduled task, or a signed webhook. A firing takes exactly one route, and
// the watch's own hook comes before the app's, so choosing an address means
// the app is no longer woken by the watch; it can still ask about firings.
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
import { t } from "../../lib/i18n.js";
import { errorMessage, timestamp } from "../access/shared.js";

/** The address a Claude task is fired at, as a placeholder. */
const CLAUDE_TASK_PLACEHOLDER = "https://api.anthropic.com/v1/claude_code/routines/trig_…/fire";

/** What the hook's status line says: its state, and its last delivery or error. */
export function watchHookFacts(hook) {
  if (!hook) return [];
  const facts = [];
  if (hook.awaitingOwner) {
    facts.push(t("content.watches.hook.awaitingOwnerFact"));
  } else if (hook.suspended) {
    facts.push(t("content.watches.hook.suspendedFact"));
  }
  if (!hook.awaitingOwner) {
    facts.push(hook.lastDeliveryAt ? t("content.watches.hook.lastDeliveryFact", { date: timestamp(hook.lastDeliveryAt) }) : t("content.watches.hook.nothingDeliveredFact"));
  }
  if (hook.lastError) facts.push(t("content.watches.hook.lastErrorFact", { error: hook.lastError }));
  if (hook.previousSecretSigning) facts.push(t("content.watches.hook.prevSecretFact"));
  return facts;
}

/** The hook's name in a sentence: the task's trigger id, or the webhook's host. */
export function watchHookName(hook) {
  return hook?.format === "claude_task" ? t("content.watches.hook.nameClaudeTask", { id: hook.triggerId }) : t("content.watches.hook.nameWebhook", { host: hook?.host });
}

/** What one test's result says. */
export function watchHookTestMessage(hook, result) {
  if (!result) return "";
  const name = watchHookName(hook);
  if (result.delivered) return t("content.watches.hook.testAccepted", { name });
  const why = result.status ? t("content.watches.hook.testHttpStatus", { status: result.status }) : (result.failure ? result.failure.replaceAll("_", " ") : t("content.watches.hook.testUnreachable"));
  return t("content.watches.hook.testRejected", { name, why });
}

/** The name of the connection allowed to ask, or of the watch's own when the hook names none. */
export function askConnectionName(hook, choices) {
  if (!hook?.askGrantId) return t("content.watches.hook.thisWatchConnectionLower");
  return choices.find((choice) => choice.grantId === hook.askGrantId)?.name ?? t("content.watches.hook.disconnectedConnection");
}

function AskConnectionSelect({ id, choices, value, onChange, disabled }) {
  return html`<label class="watch-hook-field" for=${id}>
    <span>${t("content.watches.approval.askConnectionLabel")}</span>
    <select id=${id} value=${value} disabled=${disabled} onChange=${(event) => onChange(event.currentTarget.value)}>
      <option value="">${t("content.watches.approval.thisWatchConnection")}</option>
      ${choices.map((choice) => html`<option key=${choice.grantId} value=${choice.grantId}>${choice.name}</option>`)}
    </select>
  </label>`;
}

/** The chooser's three destinations, in the order it lists them. */
export const WATCH_DESTINATIONS = ["app", "claude_task", "signed"];

/**
 * The destination a watch's hook stands for in the chooser: the app that
 * asked when there is no hook, else the hook's format.
 */
export function watchDestinationOf(hook) {
  return hook?.format === "claude_task" || hook?.format === "signed" ? hook.format : "app";
}

/**
 * The route chooser on a connected app's watch: the watch's own hook, if it
 * has one, and "Change…" to send firings to the app, a Claude task or a
 * signed webhook. `app` names the app that asked.
 */
export function WatchHookPanel({ watchId, app = null, onChanged = () => {} }) {
  const [state, setState] = useState({ loaded: false, available: false, hook: null, askConnections: [] });
  const [editing, setEditing] = useState(false);
  const [format, setFormat] = useState("app");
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

  /**
   * Runs one change and reloads the hook either way. A change says nothing
   * of its own when the Delivery summary above already shows its result.
   */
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
      return "";
    }, t("content.watches.hook.saveError"));

  const rotate = () =>
    run(async () => {
      const rotated = await rotateWatchHookSecret(watchId);
      setSecret(rotated?.secret ?? "");
      return t("content.watches.hook.rotatedNotice");
    }, t("content.watches.hook.rotateError"));

  const confirm = () =>
    run(async () => {
      await confirmWatchHook(watchId, askGrantId);
      return "";
    }, t("content.watches.hook.confirmError"));

  const sendTest = (hook) =>
    run(async () => watchHookTestMessage(hook, (await testWatchHook(watchId))?.result), t("content.watches.hook.sendTestError"));

  const remove = () =>
    run(async () => {
      setConfirmRemove(false);
      setEditing(false);
      setSecret("");
      await removeWatchHook(watchId);
      return t("content.watches.hook.removedNotice");
    }, t("content.watches.hook.removeError"));

  if (!state.loaded || !state.available) return null;
  const { hook, askConnections } = state;

  const appName = app ?? t("content.watches.delivery.theApp");

  const startEditing = (next) => {
    setFormat(watchDestinationOf(next));
    setUrl(next?.url ?? "");
    setToken("");
    setAskGrantId(next?.askGrantId ?? "");
    setEditing(true);
  };

  // Choosing the app again removes the hook, which asks first: a signed
  // hook's receiver loses its secret.
  const toApp = format === "app";
  const ready = toApp
    ? Boolean(hook)
    : url.trim() && (format === "signed" || token.trim());
  const destinationLabel = (destination) => destination === "app"
    ? t("content.watches.hook.destinationApp", { app: appName })
    : destination === "claude_task"
      ? t("content.watches.hook.formatClaudeTask")
      : t("content.watches.hook.formatSigned");
  const form = html`<form
    class="watch-hook-form"
    onSubmit=${(event) => {
      event.preventDefault();
      if (!ready) return;
      if (toApp) setConfirmRemove(true);
      else save();
    }}
  >
    <fieldset class="watch-hook-formats" disabled=${busy}>
      <legend>${t("content.watches.hook.destinationLegend")}</legend>
      ${WATCH_DESTINATIONS.map((destination) => html`<label key=${destination}>
        <input type="radio" name=${`watch-hook-format-${watchId}`} value=${destination}
          checked=${format === destination} onChange=${() => setFormat(destination)} />
        ${destinationLabel(destination)}
      </label>`)}
    </fieldset>
    ${toApp
      ? html`<p class="watch-hook-note">${t("content.watches.hook.appNote", { app: appName })}</p>`
      : html`<p class="watch-hook-warning" role="note">${t("content.watches.hook.addressWarning", { app: appName })}</p>
        <label class="watch-hook-field">
          <span>${format === "signed" ? t("content.watches.hook.addressLabel") : t("content.watches.hook.triggerAddressLabel")}</span>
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
                <span>${t("content.watches.hook.apiTokenLabel")}</span>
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
                ${t("content.watches.hook.claudeTaskNote")}
              </p>`
          : html`<p class="watch-hook-note">
              ${t("content.watches.hook.signedNote")}
            </p>`}`}
    <div class="watch-hook-actions">
      <button type="submit" class="btn-secondary" disabled=${busy || !ready}>${t("content.watches.hook.save")}</button>
      <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setEditing(false)}>${t("content.watches.hook.cancel")}</button>
    </div>
  </form>`;

  let body;
  if (editing) {
    body = form;
  } else if (!hook) {
    body = html`<div class="watch-hook-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => startEditing(null)}>${t("content.watches.hook.change")}</button>
      </div>`;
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
        <button type="button" class="btn-primary" disabled=${busy} onClick=${confirm}>${t("content.watches.hook.confirmTask")}</button>
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmRemove(true)}>${t("content.watches.hook.remove")}</button>
      </div>`;
  } else {
    body = html`<p class="watch-hook-facts">${watchHookFacts(hook).join(" · ")}</p>
      ${hook.format === "claude_task"
        ? html`<p class="watch-hook-facts">${t("content.watches.hook.asksThrough", { name: askConnectionName(hook, askConnections) })}</p>`
        : null}
      <div class="watch-hook-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => sendTest(hook)}>${t("content.watches.delivery.sendTest")}</button>
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => startEditing(hook)}>
          ${hook.suspended ? t("content.watches.hook.resumeOrChange") : t("content.watches.hook.change")}
        </button>
        ${hook.format === "signed"
          ? html`<button type="button" class="btn-secondary" disabled=${busy} onClick=${rotate}>${t("content.watches.hook.newSecret")}</button>`
          : null}
      </div>`;
  }

  return html`<div class="watch-hook" aria-label=${t("content.watches.hook.chooserAria")}>
    ${hook && !editing
      ? html`<div class="watch-hook-head">
          <code class="watch-hook-url">${hook.format === "claude_task" ? hook.triggerId : hook.url}</code>
          <span class="watch-hook-kind">${hook.format === "claude_task" ? t("content.watches.hook.kindClaudeTask") : t("content.watches.hook.kindSigned")}</span>
          ${hook.suspended ? html`<span class="access-revoked">${t("content.watches.hook.suspendedTag")}</span>` : null}
          ${hook.awaitingOwner ? html`<span class="privacy-item-status warning">${t("content.watches.hook.waitingTag")}</span>` : null}
        </div>`
      : null}
    ${body}
    ${secret
      ? html`<div class="watch-hook-secret" role="status">
          <p><strong>${t("content.watches.hook.secretTitle")}</strong>${t("content.watches.hook.secretBody")}</p>
          <${CopyBlock} text=${secret} title=${t("content.watches.hook.copySecretTitle")} />
          <button type="button" class="btn-secondary" onClick=${() => setSecret("")}>${t("content.watches.hook.done")}</button>
        </div>`
      : null}
    ${notice && html`<p class="access-notice" role="status">${notice}</p>`}
    ${error && html`<p class="access-error" role="alert">${error}</p>`}
    <${ConfirmModal}
      open=${confirmRemove}
      title=${t("content.watches.hook.removeModalTitle")}
      body=${html`<p>${t("content.watches.hook.removeModalPrefix")}${hook?.format === "signed" ? t("content.watches.hook.removeModalSignedSuffix") : ""}.</p>`}
      confirmLabel=${t("content.watches.hook.removeModalBtn")}
      destructive
      onConfirm=${remove}
      onCancel=${() => setConfirmRemove(false)}
    />
  </div>`;
}
