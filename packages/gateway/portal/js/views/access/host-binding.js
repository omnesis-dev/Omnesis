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
import { useState } from "preact/hooks";

import { bindHostIdentity, checkHostKeys, unbindHostIdentity } from "../../api.js";
import { Modal } from "../../components/modal.js";
import { errorMessage } from "./shared.js";

const ISSUER_FORM =
  "Enter the host's address as https://…, or as http://localhost, 127.0.0.1 or [::1] for a host on this machine, with no path.";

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
      ? "The host answers and publishes 1 signing key."
      : `The host answers and publishes ${result.keys} signing keys.`;
  }
  switch (result?.reason) {
    case "invalid-issuer":
      return ISSUER_FORM;
    case "not-found":
      return "The host answers but publishes no keys at /.well-known/jwks.json.";
    case "not-a-key-set":
      return "The host's /.well-known/jwks.json is not a key set.";
    case "no-signing-keys":
      return "The host publishes keys, but none it could sign calls with (P-256 keys with an id).";
    default:
      return "The gateway could not reach the host.";
  }
}

function refusal(error) {
  switch (error?.serverMessage) {
    case "audience-not-served":
      return "That address is not one of this gateway's MCP addresses.";
    case "invalid-selection":
      return ISSUER_FORM;
    case "not-found":
      return "This connection no longer exists, or its access has expired.";
    default:
      return errorMessage(error, "The binding could not be saved.");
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
        ? `“${entry.name}” is now bound to ${boundTo}. Its earlier agent levels and defaults were removed.`
        : `“${entry.name}” is bound to ${boundTo}. Each tool call now needs the host's signature.`);
    });
  };

  const unbind = () => run(async () => {
    await unbindHostIdentity(entry.id);
    onDone(`“${entry.name}” is no longer bound to an agent host. Its agent levels and defaults were removed.`);
  });

  return html`<${Modal} open title="Agent host" subtitle=${entry.name} onClose=${busy ? () => {} : onClose}>
    <form class="access-dialog-form access-host-binding" onSubmit=${save}>
      <p class="access-dialog-note">
        Bind this connection to the agent host that calls through it, so each of the host's agents gets its own access level.
        Every tool call must then carry the host's signature naming the agent and the person it acts for; a call without one is refused.
        The connection's own level stays the most any agent can read.
      </p>
      <label class="access-host-field" for=${`${idPrefix}-issuer`}>
        <span>Host address (issuer)</span>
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
        <small>The gateway reads the host's public keys from this address's /.well-known/jwks.json.</small>
      </label>
      <div class="access-host-check">
        <button type="button" class="btn-secondary" disabled=${busy || issuer.trim().length === 0} onClick=${check}>Check host</button>
        ${checked
          ? html`<span class=${checked.ok ? "access-host-check-ok" : "access-host-check-failed"} role="status">${hostCheckMessage(checked)}</span>`
          : null}
      </div>
      <label class="access-host-field" for=${`${idPrefix}-audience`}>
        <span>This gateway's address, as the host saved it</span>
        <select
          id=${`${idPrefix}-audience`}
          value=${audience}
          disabled=${busy || choices.length === 0}
          onChange=${(event) => setAudience(event.currentTarget.value)}
        >
          ${choices.map((value) => html`<option key=${value} value=${value}>${value}</option>`)}
        </select>
        <small>${choices.length > 0
          ? "Each signature must name exactly this address."
          : "This gateway lists no MCP address to bind to. Set one up in Settings, Connectivity first."}</small>
      </label>
      ${changesHost
        ? html`<p class="access-host-warning">Changing the host or the address removes every agent level and default given on this connection.</p>`
        : null}
      ${error ? html`<p class="access-error" role="alert">${error}</p>` : null}
      ${confirmUnbind
        ? html`<div class="access-host-unbind-confirm" role="group" aria-label="Confirm unbinding">
            <p>Unbind “${entry.name}”? Its agent levels and defaults are removed, and every agent of the host gets the connection's own level again.</p>
            <div class="access-dialog-actions">
              <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setConfirmUnbind(false)}>Keep it</button>
              <button type="button" class="btn-primary danger" disabled=${busy} onClick=${unbind}>Unbind</button>
            </div>
          </div>`
        : html`<div class="access-dialog-actions">
            ${binding
              ? html`<button type="button" class="btn-secondary access-host-unbind" disabled=${busy} onClick=${() => setConfirmUnbind(true)}>Unbind…</button>`
              : null}
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${onClose}>Cancel</button>
            <button type="submit" class="btn-primary" disabled=${busy || !ready}>
              ${busy ? "Saving…" : binding ? "Save" : "Bind"}
            </button>
          </div>`}
    </form>
  </${Modal}>`;
}
