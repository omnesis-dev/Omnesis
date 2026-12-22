// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Settings → Tailscale: the gateway's own device on the owner's Tailscale
// network. Only rendered when the gateway has the device (its installation
// includes the helper program), which `/status` advertises as
// `tailscaleEmbed: true`.
//
// The page is written for an owner who is not a networking expert. A pill
// says what state the device is in and one panel says what to do about it,
// with the device's name, signing out and turning off at its foot. Below it
// come the public address for cloud agents (chosen on the MCP server page with
// every other address, and shown here with what Tailscale needs to open it)
// and what happens when one of the
// owner's own devices asks to join; a request that waits for the owner is
// decided on Settings → Devices, with every other device waiting for an OK.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { ConfirmModal } from "../components/confirm-modal.js";
import { QrCanvas } from "../components/qr-canvas.js";
import {
  TAILSCALE_ADMIN,
  setTailscaleEnabled,
  tailscaleHttpsUrl,
  tailscaleSignIn,
  tailscaleSignOut,
  updateTailscaleSettings,
} from "../lib/tailscale-api.js";
import { useTailscaleAdmin } from "../lib/use-tailscale-admin.js";
import { MCP_PAGE, PageLink } from "./remote-access/manage.js";
import { t, tRich } from "../lib/i18n.js";

/** The one state the device is in, from the gateway's report. */
export function tailscalePhase(state) {
  if (!state) return "loading";
  if (!state.enabled) return "off";
  if (state.helper?.state === "unavailable") return "unavailable";
  if (state.helper?.state === "restarting") return "restarting";
  switch (state.connection) {
    case "needs-sign-in":
    case "needs-approval":
    case "connected":
    case "stopped":
      return state.connection;
    default:
      return "starting";
  }
}

const PILLS = {
  off: { get label() { return t("access.tailscale.pill.off"); }, tone: "muted" },
  starting: { get label() { return t("access.tailscale.pill.starting"); }, tone: "progress" },
  "needs-sign-in": { get label() { return t("access.tailscale.pill.needsSignIn"); }, tone: "warning" },
  "needs-approval": { get label() { return t("access.tailscale.pill.needsApproval"); }, tone: "warning" },
  connected: { get label() { return t("access.tailscale.pill.connected"); }, tone: "ok" },
  unavailable: { get label() { return t("access.tailscale.pill.problem"); }, tone: "danger" },
  restarting: { get label() { return t("access.tailscale.pill.problem"); }, tone: "danger" },
  stopped: { get label() { return t("access.tailscale.pill.problem"); }, tone: "danger" },
};

function StatusPill({ phase }) {
  const pill = PILLS[phase];
  if (!pill) return null;
  return html`<span class=${`tailscale-pill tailscale-pill-${pill.tone}`}>
    <span class="tailscale-pill-dot" aria-hidden="true"></span>${pill.label}
  </span>`;
}

/** A link styled as a button that opens outside the portal. */
function OutLink({ href, primary = false, children }) {
  return html`<a
    class=${`${primary ? "btn-primary" : "btn-secondary"} tailscale-button-link`}
    href=${href}
    target="_blank"
    rel="noopener noreferrer"
    >${children}</a
  >`;
}

/** A value to copy, in a read-only field so it can be selected when the clipboard is refused. */
function CopyField({ id, value, label }) {
  const input = useRef(null);
  const timer = useRef(null);
  const [copied, setCopied] = useState("");
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setCopied("yes");
      timer.current = setTimeout(() => setCopied(""), 1500);
    } catch {
      input.current?.focus();
      input.current?.select();
      setCopied("manual");
    }
  };
  return html`<div class="tailscale-copy">
      <input
        ref=${input}
        id=${id}
        class="tailscale-copy-input"
        type="text"
        readonly
        value=${value}
        aria-label=${label}
        onFocus=${(event) => event.currentTarget.select()}
      />
      <button type="button" class="btn-secondary tailscale-copy-button" onClick=${copy}>
        ${copied === "yes" ? t("access.tailscale.copied") : t("access.tailscale.copy")}
      </button>
    </div>
    ${copied === "manual" &&
    html`<p class="tailscale-hint" role="status">${t("access.tailscale.copyManual")}</p>`}`;
}

function Row({ label, children }) {
  return html`<div class="tailscale-row">
    <div class="tailscale-row-label">${label}</div>
    <div class="tailscale-row-body">${children}</div>
  </div>`;
}

function Details({ summary = t("access.tailscale.details"), text }) {
  if (!text) return null;
  return html`<details class="tailscale-details">
    <summary>${summary}</summary>
    <pre>${text}</pre>
  </details>`;
}

const CERTIFICATE_HTTPS_OFF = () => t("access.tailscale.certHttpsOff");
const CERTIFICATE_NAMES_OFF = () => t("access.tailscale.certNamesOff");

/** Something the gateway is waiting on outside this page, with a spinner so it reads as moving. */
function Waiting({ hint = false, children }) {
  return html`<p class=${`tailscale-waiting ${hint ? "tailscale-hint" : "tailscale-value"}`} role="status">
    <span class="spinner tailscale-spinner" aria-hidden="true"></span>${children}
  </p>`;
}

function Certificate({ certificate }) {
  if (!certificate) return null;
  if (certificate.source === "tailscale")
    return html`<p class="tailscale-value">
      ${t("access.tailscale.certTrusted")}
    </p>`;
  switch (certificate.reason) {
    case "pending":
      return html`<${Waiting}>${t("access.tailscale.certPending")}<//>`;
    case "https-disabled":
    case "magicdns-disabled":
      return html`<p class="tailscale-value">
          ${certificate.reason === "https-disabled" ? CERTIFICATE_HTTPS_OFF() : CERTIFICATE_NAMES_OFF()}
        </p>
        <p class="tailscale-row-action">
          <a href=${TAILSCALE_ADMIN.dns} target="_blank" rel="noopener noreferrer"
            >${t("access.tailscale.turnOnHttps")}</a
          >
        </p>`;
    default:
      return html`<p class="tailscale-value">
          ${t("access.tailscale.certError")}
        </p>
        <${Details} text=${certificate.error} />`;
  }
}

function Connected({ state }) {
  const owner = state.owner;
  return html`<div class="tailscale-rows">
    ${state.url &&
    html`<${Row} label=${t("access.tailscale.rowAddress")}>
      <${CopyField} id="tailscale-address" value=${state.url} label=${t("access.tailscale.gatewayAddressLabel")} />
      <p class="tailscale-hint">${t("access.tailscale.addressHint")}</p>
      <p class="tailscale-row-action">
        <a href=${`${state.url.replace(/\/+$/u, "")}/portal/`} target="_blank" rel="noopener noreferrer"
          >${t("access.tailscale.openPortalAtAddress")}</a
        >
      </p>
      <p class="tailscale-hint">
        ${t("access.tailscale.addressSignInHint")}
      </p>
    <//>`}
    ${owner &&
    html`<${Row} label=${t("access.tailscale.rowAccount")}>
      <p class="tailscale-value">
        ${owner.displayName ?? owner.login}
        ${owner.displayName && html` <span class="tailscale-muted">${owner.login}</span>`}
      </p>
    <//>`}
    <${Row} label=${t("access.tailscale.rowCertificate")}><${Certificate} certificate=${state.certificate} /><//>
  </div>`;
}

function SignIn({ state, busy, run }) {
  const url = tailscaleHttpsUrl(state.signInUrl);
  const disabled = Boolean(busy) && busy !== "refresh";
  const newLink = html`<button
    type="button"
    class="tailscale-quiet"
    disabled=${disabled}
    onClick=${() => run("sign-in", tailscaleSignIn)}
  >
    ${busy === "sign-in" ? t("access.tailscale.gettingNewLink") : t("access.tailscale.getNewLink")}
  </button>`;
  return html`<p class="tailscale-lede">${t("access.tailscale.signInLede")}</p>
    ${url
      ? html`<div class="tailscale-sign-in">
          <div class="tailscale-sign-in-main">
            <div class="tailscale-actions">
              <${OutLink} href=${url} primary>${t("access.tailscale.openSignInPage")}<//>
              ${newLink}
            </div>
            <p class="tailscale-hint">
              ${t("access.tailscale.signInUpdates")}
            </p>
          </div>
          <figure class="tailscale-qr">
            <${QrCanvas} payload=${url} width=${148} class="tailscale-qr-canvas" />
            <figcaption>${t("access.tailscale.scanWithPhone")}</figcaption>
          </figure>
        </div>`
      : html`<${Waiting} hint>${t("access.tailscale.gettingSignInLink")}<//>
          <div class="tailscale-actions">${newLink}</div>`}`;
}

/** What to do about the device's state: turn it on, sign in, wait, or its address once connected. */
export function StatusPanel({ state, phase, busy, run }) {
  const disabled = Boolean(busy) && busy !== "refresh";
  switch (phase) {
    case "off":
      return html`<p class="tailscale-lede">
          ${t("access.tailscale.offLede")}
        </p>
        <div class="tailscale-actions">
          <button
            type="button"
            class="btn-primary"
            disabled=${disabled}
            onClick=${() => run("enable", (signal) => setTailscaleEnabled(true, signal))}
          >
            ${busy === "enable" ? t("access.tailscale.turningOn") : t("access.tailscale.turnOn")}
          </button>
        </div>`;
    case "unavailable":
      return html`<p class="tailscale-notice" role="status">
        ${state.helper.reason ?? t("access.tailscale.cantStart")}
      </p>`;
    case "restarting":
      return html`<p class="tailscale-lede">
          ${t("access.tailscale.restartingLede")}
        </p>
        <${Details} text=${state.helper.reason} />`;
    case "starting":
      return html`<p class="tailscale-lede">
        ${t("access.tailscale.startingLede")}
      </p>`;
    case "needs-sign-in":
      return html`<${SignIn} state=${state} busy=${busy} run=${run} />`;
    case "needs-approval":
      return html`<p class="tailscale-lede">
          ${t("access.tailscale.needsApprovalLede", { deviceName: state.deviceName })}
        </p>
        <div class="tailscale-actions">
          <${OutLink} href=${TAILSCALE_ADMIN.machines}>${t("access.tailscale.openAdminConsole")}<//>
        </div>
        <p class="tailscale-hint">${t("access.tailscale.approvalUpdates")}</p>`;
    case "stopped":
      return html`<p class="tailscale-lede">
          ${t("access.tailscale.stoppedLede")}
        </p>
        <div class="tailscale-actions">
          <button
            type="button"
            class="btn-primary"
            disabled=${disabled}
            onClick=${() => run("sign-in", tailscaleSignIn)}
          >
            ${busy === "sign-in" ? t("access.tailscale.signingIn") : t("access.tailscale.signInAgain")}
          </button>
        </div>`;
    case "connected":
      return html`<${Connected} state=${state} />`;
    default:
      return null;
  }
}

const HTTPS_FOR_PUBLIC = () => t("access.tailscale.httpsForPublic");

function PublicState({ state }) {
  const pub = state.public;
  if (!pub.wanted) return null;
  switch (pub.state) {
    case "on": {
      const base = tailscaleHttpsUrl(pub.url) ?? tailscaleHttpsUrl(state.url);
      if (!base) return null;
      const mcp = `${base.replace(/\/+$/u, "")}/mcp`;
      return html`<div class="tailscale-field">
        <label class="tailscale-field-label" for="tailscale-public-mcp">${t("access.tailscale.publicMcpLabel")}</label>
        <${CopyField} id="tailscale-public-mcp" value=${mcp} label=${t("access.tailscale.publicMcpLabel")} />
        <p class="tailscale-hint">
          ${t("access.tailscale.publicMcpHint")}
        </p>
      </div>`;
    }
    case "needs-enable": {
      const enable = tailscaleHttpsUrl(pub.enableUrl);
      return html`<p class="tailscale-value">${t("access.tailscale.allowPublicFirst")}</p>
        <div class="tailscale-actions">
          ${enable && html`<${OutLink} href=${enable}>${t("access.tailscale.allowInTailscale")}<//>`}
        </div>
        <p class="tailscale-hint">${t("access.tailscale.publicUpdates")}</p>`;
    }
    case "unavailable":
      if (pub.reason === "https-disabled")
        return html`<p class="tailscale-value">${HTTPS_FOR_PUBLIC()}</p>
          <p class="tailscale-row-action">
            <a href=${TAILSCALE_ADMIN.dns} target="_blank" rel="noopener noreferrer"
              >${t("access.tailscale.turnOnHttps")}</a
            >
          </p>`;
      if (pub.reason === "not-signed-in") return html`<p class="tailscale-value">${t("access.tailscale.signInFirst")}</p>`;
      return html`<p class="tailscale-value">
          ${t("access.tailscale.cantOpenPublic")}
        </p>
        <${Details} text=${pub.reason} />`;
    default:
      return html`<${Waiting} hint>${t("access.tailscale.opening")}<//>`;
  }
}

/**
 * The device's public address, which carries the MCP server alone. Where MCP answers is
 * chosen on the MCP server page, with every other address; this shows what Tailscale
 * needs to open it, and the address once it is open.
 */
function PublicSection({ state }) {
  return html`<section class="tailscale-section" aria-labelledby="tailscale-public-title">
    <div class="tailscale-section-head">
      <div>
        <h3 class="tailscale-section-title" id="tailscale-public-title">
          ${t("access.tailscale.publicTitle")}
        </h3>
        <p class="tailscale-section-text">
          ${tRich("access.tailscale.chooseWhereMcp", {
            status: state.public.wanted ? t("access.tailscale.publicOnDesc") : t("access.tailscale.publicOffDesc"),
            link: html`<${PageLink} href=${MCP_PAGE}>${t("access.tailscale.mcpServerPage")}<//>`,
          })}
        </p>
      </div>
    </div>
    <${PublicState} state=${state} />
  </section>`;
}

/** Client-side checks that only save a round trip; the gateway's rule is the authority. */
function nameProblem(name) {
  if (!name) return t("access.tailscale.nameEmpty");
  if (name.length > 63) return t("access.tailscale.nameTooLong");
  return "";
}

/** Whether this page was opened at the device's own Tailscale address, which signing out or turning off removes. */
export function viewedThroughDevice(state, location = globalThis.location) {
  const name = (state?.node?.dnsName ?? "").replace(/\.$/u, "").toLowerCase();
  return Boolean(name) && location?.hostname?.toLowerCase() === name;
}

/** Said before a change that removes the address this page is open at. */
const LEAVES_THIS_PAGE = () => t("access.tailscale.leavesThisPage");

/** Turning the device off is confirmed first, in these words, wherever it is offered. */
export function turnOffConfirm(state) {
  return {
    title: t("access.tailscale.turnOffTitle"),
    body: t("access.tailscale.turnOffBody", { extra: viewedThroughDevice(state) ? LEAVES_THIS_PAGE() : "" }),
    confirmLabel: t("access.tailscale.turnOffConfirm"),
  };
}

/**
 * The device's name as Tailscale shows it once connected, and otherwise the
 * name it will ask for. Saving a name asks Tailscale for it, so the field holds
 * the name a rename starts from.
 */
function shownDeviceName(state, phase) {
  return (phase === "connected" && state.node?.name) || state.deviceName;
}

function AdminConsoleLink() {
  return html`<a href=${TAILSCALE_ADMIN.machines} target="_blank" rel="noopener noreferrer"
    >${t("access.tailscale.adminConsoleLink")}</a
  >`;
}

/** Why the connected device carries another name than the one chosen for it, while it does. */
function NameNote({ state }) {
  const name = state.node?.name;
  const chosen = state.deviceName;
  switch (state.node?.naming) {
    case "taken":
      return html`<p class="tailscale-name-note" role="status">
        ${tRich("access.tailscale.nameTaken", {
          name: html`<strong>${name}</strong>`,
          chosen: html`<strong>${chosen}</strong>`,
          chosenText: chosen,
          adminLink: html`<${AdminConsoleLink} />`,
        })}
      </p>`;
    case "renamed":
      return html`<p class="tailscale-name-note" role="status">
        ${tRich("access.tailscale.nameRenamed", { adminLink: html`<${AdminConsoleLink} />` })}
      </p>`;
    case "pending":
      return html`<${Waiting} hint>${tRich("access.tailscale.namePending", { chosen: html`<strong>${chosen}</strong>` })}<//>`;
    default:
      return null;
  }
}

/**
 * The device's own settings at the foot of the main card: its name on the
 * tailnet, and signing it out or turning it off, each confirmed first.
 */
function DeviceSettings({ state, phase, busy, run }) {
  const current = shownDeviceName(state, phase);
  const [draft, setDraft] = useState(current);
  const [nameError, setNameError] = useState("");
  const [confirming, setConfirming] = useState("");
  useEffect(() => setDraft(current), [current]);
  const disabled = Boolean(busy) && busy !== "refresh";
  const trimmed = draft.trim();
  // A name given in the admin console is one Tailscale keeps; only a rename there changes it.
  const renamedInTailscale = phase === "connected" && state.node?.naming === "renamed";
  const save = async (event) => {
    event.preventDefault();
    const problem = nameProblem(trimmed);
    setNameError(problem);
    if (problem) return;
    await run("device-name", (signal) => updateTailscaleSettings({ deviceName: trimmed }, signal), {
      onError: (error) => {
        if (error?.status !== 400 && error?.status !== 422) return false;
        setNameError(error.serverMessage || error.message);
        return true;
      },
    });
  };
  const signedIn = phase === "connected" || phase === "needs-approval";
  const confirm = async () => {
    const which = confirming;
    setConfirming("");
    if (which === "sign-out") await run("sign-out", tailscaleSignOut);
    if (which === "disable") await run("disable", (signal) => setTailscaleEnabled(false, signal));
  };
  return html`<div class="tailscale-device">
    ${renamedInTailscale
      ? html`<div class="tailscale-row tailscale-device-name">
          <div class="tailscale-row-label">${t("access.tailscale.deviceNameLabel")}</div>
          <div class="tailscale-row-body">
            <p class="tailscale-value">${current}</p>
            <${NameNote} state=${state} />
          </div>
        </div>`
      : html`<form class="tailscale-row tailscale-device-name" onSubmit=${save}>
      <label class="tailscale-row-label" for="tailscale-device-name">${t("access.tailscale.deviceNameLabel")}</label>
      <div class="tailscale-row-body">
      <div class="tailscale-name-row">
        <input
          id="tailscale-device-name"
          class="tailscale-input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          maxlength="63"
          value=${draft}
          aria-invalid=${nameError ? "true" : "false"}
          aria-describedby="tailscale-device-name-hint"
          onInput=${(event) => {
            setDraft(event.currentTarget.value);
            setNameError("");
          }}
        />
        <button
          type="submit"
          class="btn-secondary"
          disabled=${disabled || trimmed === current}
        >
          ${busy === "device-name" ? t("access.tailscale.saving") : t("access.tailscale.save")}
        </button>
      </div>
      ${nameError && html`<p class="tailscale-field-error" role="alert">${nameError}</p>`}
      ${phase === "connected" && html`<${NameNote} state=${state} />`}
      <p class="tailscale-hint" id="tailscale-device-name-hint">
        ${t("access.tailscale.deviceNameHint")}
      </p>
      </div>
    </form>`}
    ${(signedIn || state.enabled) &&
    html`<div class="tailscale-actions tailscale-device-actions">
      ${signedIn &&
      html`<button
        type="button"
        class="btn-secondary tailscale-danger"
        disabled=${disabled}
        onClick=${() => setConfirming("sign-out")}
      >
        ${busy === "sign-out" ? t("access.tailscale.signingOut") : t("access.tailscale.signOut")}
      </button>`}
      ${state.enabled &&
      html`<button
        type="button"
        class="btn-secondary tailscale-danger"
        disabled=${disabled}
        onClick=${() => setConfirming("disable")}
      >
        ${busy === "disable" ? t("access.tailscale.turningOff") : t("access.tailscale.turnOffConfirm")}
      </button>`}
    </div>`}
    <${ConfirmModal}
      open=${confirming === "sign-out"}
      title=${t("access.tailscale.signOutTitle")}
      body=${t("access.tailscale.signOutBody", { extra: viewedThroughDevice(state) ? LEAVES_THIS_PAGE() : "" })}
      confirmLabel=${t("access.tailscale.signOutConfirm")}
      destructive
      onConfirm=${confirm}
      onCancel=${() => setConfirming("")}
    />
    <${ConfirmModal}
      open=${confirming === "disable"}
      ...${turnOffConfirm(state)}
      destructive
      onConfirm=${confirm}
      onCancel=${() => setConfirming("")}
    />
  </div>`;
}

function ErrorLine({ error }) {
  if (!error) return null;
  return html`<div class="tailscale-error" role="alert">
    <span>${error.message}</span>
    <button type="button" class="btn-secondary" onClick=${() => error.retry()}>${t("access.tailscale.tryAgain")}</button>
  </div>`;
}

export function TailscaleView() {
  const { state, error, busy, run } = useTailscaleAdmin();
  const phase = tailscalePhase(state);
  // The public address and joining devices only mean something once the device is on the network.
  const connected = phase === "connected";
  return html`<section class="tailscale-view" aria-labelledby="tailscale-heading">
    <header class="tailscale-header">
      <div class="tailscale-title-row">
        <h2 id="tailscale-heading">${t("access.tailscale.heading")}</h2>
        <${StatusPill} phase=${phase} />
      </div>
      <p>
        ${t("access.tailscale.headerDesc")}
      </p>
    </header>
    <${ErrorLine} error=${error} />
    ${!state && !error && html`<${Loading} variant="cards" label=${t("access.tailscale.loading")} />`}
    ${state &&
    html`<div class="tailscale-panel">
        <div aria-live="polite">
          <${StatusPanel} state=${state} phase=${phase} busy=${busy} run=${run} />
        </div>
        <${DeviceSettings} state=${state} phase=${phase} busy=${busy} run=${run} />
      </div>
      ${connected && html`<${PublicSection} state=${state} />`}
      `}
  </section>`;
}
