// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Binds a connection to an agent host, changes the host it is bound to, or
// unbinds it.
//
// An agent host runs many agents and calls through one connection for all of
// them, signing each tool call with the agent that makes it. Binding tells the
// gateway which host signs for this connection: the host's issuer, whose
// published keys check each signature, and the gateway address the host saved,
// which each signature must name. Once bound, a tool call without a valid
// signature is refused, and each agent gets only the level given to it.
//
// "Check host" fetches the issuer's keys through the gateway before anything
// depends on them. Changing the issuer or the address, or unbinding, removes
// every agent level and default given under the old host, and the dialog says
// so before it happens.

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useState } from "preact/hooks";

import { bindHostIdentity, checkHostKeys, unbindHostIdentity } from "../../api.js";
import { Modal } from "../../components/modal.js";
import { errorMessage } from "./shared.js";

const ISSUER_FORM = () => t("access.hostBinding.issuerForm");

/**
 * The issuer as the gateway saves it: the URL's origin. A spelling of the same
 * origin, such as a trailing slash or capital letters, is the same host.
 */
export function issuerOrigin(value) {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return value.trim();
  }
}

/** What the gateway found at the issuer, in words. */
export function hostCheckMessage(result) {
  if (result?.ok) {
    return result.keys === 1
      ? t("access.hostBinding.checkOkOne")
      : t("access.hostBinding.checkOkMany", { count: result.keys });
  }
  switch (result?.reason) {
    case "invalid-issuer":
      return ISSUER_FORM();
    case "not-found":
      return t("access.hostBinding.checkNotFound");
    case "not-a-key-set":
      return t("access.hostBinding.checkNotKeySet");
    case "no-signing-keys":
      return t("access.hostBinding.checkNoSigningKeys");
    default:
      return t("access.hostBinding.checkUnreachable");
  }
}

function refusal(error) {
  switch (error?.serverMessage) {
    case "audience-not-served":
      return t("access.hostBinding.audienceNotServed");
    case "invalid-selection":
      return ISSUER_FORM();
    case "not-found":
      return t("access.hostBinding.notFound");
    default:
      return errorMessage(error, t("access.hostBinding.saveError"));
  }
}

/**
 * `binding` is the connection's current binding or null; `audiences` are the
 * gateway's MCP addresses a binding may name. `onDone(notice)` closes the
 * dialog after a change and says what happened.
 */
export function HostBindingDialog({ entry, binding, audiences, onDone, onClose }) {
  const [issuer, setIssuer] = useState(binding?.issuer ?? "");
  const choices = binding && !audiences.includes(binding.audience)
    ? [binding.audience, ...audiences]
    : audiences;
  const [audience, setAudience] = useState(binding?.audience ?? choices[0] ?? "");
  const [checked, setChecked] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmUnbind, setConfirmUnbind] = useState(false);

  const changesHost = Boolean(binding) && (issuerOrigin(issuer) !== binding.issuer || audience !== binding.audience);
  const ready = issuer.trim().length > 0 && audience.length > 0 && (!binding || changesHost);
  const idPrefix = `access-host-binding-${entry.id}`;

  async function run(action) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (thrown) {
      setError(refusal(thrown));
    } finally {
      setBusy(false);
    }
  }

  const check = () => run(async () => {
    setChecked(null);
    setChecked(await checkHostKeys(issuer.trim()));
  });

  const save = (event) => {
    event.preventDefault();
    if (!ready || busy) return;
    void run(async () => {
      const saved = await bindHostIdentity(entry.id, issuer.trim(), audience);
      const boundTo = saved?.binding?.issuer ?? issuerOrigin(issuer);
      onDone(binding
        ? t("access.hostBinding.boundUpdatedNotice", { name: entry.name, boundTo })
        : t("access.hostBinding.boundNewNotice", { name: entry.name, boundTo }));
    });
  };

  const unbind = () => run(async () => {
    await unbindHostIdentity(entry.id);
    onDone(t("access.hostBinding.unboundNotice", { name: entry.name }));
  });

  return html`<${Modal} open title=${t("access.hostBinding.title")} subtitle=${entry.name} onClose=${busy ? () => {} : onClose}>
    <form class="access-dialog-form access-host-binding" onSubmit=${save}>
      <p class="access-dialog-note">
        ${t("access.hostBinding.intro")}
      </p>
      <label class="access-host-field" for=${`${idPrefix}-issuer`}>
        <span>${t("access.hostBinding.issuerLabel")}</span>
        <input
          id=${`${idPrefix}-issuer`}
          type="url"
          inputmode="url"
          autocomplete="off"
          spellcheck=${false}
          placeholder="https://agents.example.com"
          value=${issuer}
          disabled=${busy}
          onInput=${(event) => {
            setIssuer(event.currentTarget.value);
            setChecked(null);
          }}
        />
        <small>${t("access.hostBinding.issuerHint")}</small>
      </label>
      <div class="access-host-check">
        <button type="button" class="btn-secondary" disabled=${busy || issuer.trim().length === 0} onClick=${check}>${t("access.hostBinding.checkHostBtn")}</button>
        ${checked
          ? html`<span class=${checked.ok ? "access-host-check-ok" : "access-host-check-failed"} role="status">${hostCheckMessage(checked)}</span>`
          : null}
      </div>
      <label class="access-host-field" for=${`${idPrefix}-audience`}>
        <span>${t("access.hostBinding.audienceLabel")}</span>
        <select
          id=${`${idPrefix}-audience`}
          value=${audience}
          disabled=${busy || choices.length === 0}
          onChange=${(event) => setAudience(event.currentTarget.value)}
        >
          ${choices.map((value) => html`<option key=${value} value=${value}>${value}</option>`)}
        </select>
        <small>${choices.length > 0
          ? t("access.hostBinding.audienceHint")
          : t("access.hostBinding.noAudienceHint")}</small>
      </label>
      ${changesHost
        ? html`<p class="access-host-warning">${t("access.hostBinding.changeWarning")}</p>`
        : null}
      ${error ? html`<p class="access-error" role="alert">${error}</p>` : null}
      ${confirmUnbind
        ? html`<div class="access-host-unbind-confirm" role="group" aria-label=${t("access.hostBinding.unbindConfirmAria")}>
            <p>${t("access.hostBinding.unbindConfirmBody", { name: entry.name })}</p>
            <div class="access-dialog-actions">
              <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmUnbind(false)}>${t("access.hostBinding.keepIt")}</button>
              <button type="button" class="btn-primary danger" disabled=${busy} onClick=${unbind}>${t("access.hostBinding.unbindBtn")}</button>
            </div>
          </div>`
        : html`<div class="access-dialog-actions">
            ${binding
              ? html`<button type="button" class="btn-secondary access-host-unbind" disabled=${busy} onClick=${() => setConfirmUnbind(true)}>${t("access.hostBinding.unbindDotsBtn")}</button>`
              : null}
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${onClose}>${t("access.hostBinding.cancel")}</button>
            <button type="submit" class="btn-primary" disabled=${busy || !ready}>
              ${busy ? t("access.hostBinding.saving") : binding ? t("access.hostBinding.save") : t("access.hostBinding.bind")}
            </button>
          </div>`}
    </form>
  </${Modal}>`;
}
