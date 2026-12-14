// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Settings → Omnesis account: the account link and remote access through the Omnesis relay.
//
// The page leads with one state headline and at most one primary action, then
// three short sections: the account, remote access and new devices. Anything
// wrong is said in one box with details to copy; the machine detail (tunnel,
// certificates, monitoring) is what `omnesis cloud status` prints.

import {
  keepsAccountLinked,
  managedReason,
  useManagedInstallation,
} from "../lib/managed-installation.js";
import { html } from "htm/preact";
import { CopyIconButton } from "../components/copy-button.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { RelayProblems, relayProblems, relayDiagnostics } from "../components/relay-problems.js";
import {
  accountConfirmation,
  CONFIRM_ON_LOAD,
  FinishSetup,
  openOnGateway,
  SETUP_COPY,
  SetupReminder,
  usePasskeyConfirmation,
} from "../components/gateway-passkey-confirm.js";
import { gatewayPasskeyProof, onGatewayOrigin, passkeysSupported } from "../lib/gateway-passkey.js";
import {
  inConnectWindow,
  OPENED_BY_PORTAL,
  openConnectWindow,
  useConnectWindow,
} from "../lib/connect-window.js";
import { navigate } from "../lib/router.js";
import { useAccountRefresh, useRelayManagement } from "../lib/use-relay-management.js";
import {
  relayError,
  dnsVerificationUrl,
  relayClock,
  relayCreateRefused,
  relayDate,
  relayHttpsUrl,
  relayManagement,
} from "../lib/cloud-relay-api.js";
import { AccountConnect, ExistingAccountNotice } from "./remote-access/account-step.js";
import { ACCOUNT_PAGE } from "./remote-access/manage.js";
import { t, tRich } from "../lib/i18n.js";

/**
 * The one state the page is in, from the gateway's status. Order matters: an
 * active connect outranks everything; then a refused invite or closed sign-up,
 * which brings back the choice of account; then a connection that never finished; then any other
 * failure, then the connection.
 */
export function relayPhase(status) {
  if (!status) return "loading";
  const connect = status.connect?.state;
  if (connect === "waiting" || connect === "registering" || connect === "linking") return connect;
  if (connect === "failed" && relayCreateRefused(status.connect?.error)) return "failed";
  if (status.unfinished) return "unfinished";
  if (connect === "failed") return "failed";
  const enrolled = status.enrollment?.state === "enrolled";
  if (!enrolled && !status.enabled) {
    if (status.serviceConfigured !== true) return "unavailable";
    if (status.enrollment?.state === "failed") return "failed";
    return "not-connected";
  }
  if (!status.enabled) return "off";
  if (!enrolled) return "registering";
  if (status.tunnel?.state === "online") return "connected";
  if (status.tunnel?.state === "offline") return "disconnected";
  return "reconnecting";
}

const TONES = {
  off: "idle",
  connected: "ok",
  reconnecting: "warning",
  disconnected: "warning",
};

function Dot({ tone }) {
  return html`<span class=${`relay-dot relay-dot-${tone}`} aria-hidden="true"></span>`;
}

/** Strip the scheme from an already checked HTTPS address so it reads like something to type. */
function displayUrl(safe) {
  const url = new URL(safe);
  return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
}

const TURN_OFF_TIP = () => t("access.relay.turnOffTip");
const TURN_ON_TIP = () => t("access.relay.turnOnTip");

/**
 * A button with a tooltip: `title` for a pointer, and the same text as the
 * button's description, shown beside it while it has keyboard focus.
 */
function TipButton({ id, tip, children, ...button }) {
  return html`<span class="relay-tip-anchor">
    <button type="button" title=${tip} aria-describedby=${id} ...${button}>${children}</button>
    <span class="relay-tip" id=${id} role="tooltip">${tip}</span>
  </span>`;
}

/** The relay page's headline once the gateway is registered: connected, reconnecting, dropped or off. */
function Hero({ status, phase, busy, run }) {
  const disabled = Boolean(busy) && busy !== "refresh";
  const hostname = status?.hostname;
  const remoteReady =
    status?.publicMcp?.ready === true &&
    ["valid", "expiring"].includes(status?.certificate?.state);
  const copy = {
    connected: remoteReady
      ? {
          title: tRich("access.relay.connectedAs", { hostname: html`<span class="relay-hostname">${hostname ?? t("access.relay.yourGateway")}</span>` }),
          lede: t("access.relay.connectedLede"),
        }
      : {
          title: t("access.relay.notReadyTitle"),
          lede: t("access.relay.notReadyLede"),
        },
    reconnecting: {
      title: t("access.relay.reconnectingTitle"),
      lede: t("access.relay.reconnectingLede"),
    },
    disconnected: {
      title: t("access.relay.disconnectedTitle"),
      lede: status?.tunnel?.lastError
        ? relayError(status.tunnel.lastError)
        : t("access.relay.disconnectedLede"),
      action: html`<button
        type="button"
        class="btn-primary"
        disabled=${disabled || !status?.can?.reconnect}
        onClick=${() => run("reconnect")}
      >
        ${busy === "reconnect" ? t("access.relay.reconnectingBtn") : t("access.relay.reconnectBtn")}
      </button>`,
    },
    off: {
      title: t("access.relay.offTitle"),
      lede: t("access.relay.offLede"),
      action: html`<${TipButton}
        id="relay-turn-on-tip"
        tip=${TURN_ON_TIP()}
        class="btn-primary"
        disabled=${disabled || !status?.can?.enable}
        onClick=${() => run("enable", {})}
      >
        ${busy === "enable" ? t("access.relay.turningOnBtn") : t("access.relay.turnOnBtn")}
      <//>`,
    },
  }[phase];
  return html`<section class="relay-hero" aria-live="polite">
    <${Dot} tone=${phase === "connected" && !remoteReady ? "warning" : TONES[phase]} />
    <div class="relay-hero-text">
      <h2 class="relay-headline">${copy.title}</h2>
      <p class="relay-lede">${copy.lede}</p>
      ${copy.action && html`<div class="relay-actions relay-hero-action">${copy.action}</div>`}
    </div>
  </section>`;
}

/**
 * A link of the connection that opens in the connect window, which the portal keeps in step
 * (see connect-window.js). A click with a modifier or another button, or a browser that refuses
 * that window, leaves the link to open its own page as any link does.
 */
function openInConnectWindow(event, url) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (openConnectWindow(url)) event.preventDefault();
}

/** Waiting for sign-in: open the relay's sign-in page, or enter the code on another device. */
export function Waiting({ connect, busy, run }) {
  if (connect.verification) {
    const url = dnsVerificationUrl(connect.verification.url);
    return html`<div class="relay-waiting">
      <div class="relay-actions relay-hero-action">
        ${url &&
        html`<a
          class="btn-primary relay-button-link"
          href=${url}
          target="_blank"
          rel="noopener noreferrer"
          onClick=${(event) => openInConnectWindow(event, `${url}${OPENED_BY_PORTAL}`)}
          >${t("access.relay.openSecurityCheck")}</a
        >`}
        <button type="button" class="relay-quiet" disabled=${Boolean(busy) && busy !== "refresh"} onClick=${() => run("connect/cancel", {})}>
          ${busy === "connect/cancel" ? t("access.relay.cancellingBtn") : t("access.relay.cancelBtn")}
        </button>
      </div>
      <p class="relay-hint">${url ? t("access.relay.securityCheckAt", { host: new URL(url).host }) : t("access.relay.securityCheckUnavailable")}</p>
      ${relayClock(connect.verification.expiresAt) && html`<p class="relay-hint">${t("access.relay.completeBy", { time: relayClock(connect.verification.expiresAt) })}</p>`}
    </div>`;
  }
  const authorizeUrl = relayHttpsUrl(connect.authorizeUrl);
  // Named for what the person chose: the relay's page opens on that choice.
  const signInLabel =
    connect.intent === "create" ? t("access.relay.createAccount") : t("access.relay.signInAccount");
  const connectUrl = relayHttpsUrl(connect.connectUrl);
  // The relay's short address is only shown; the link itself stays on the relay's own page.
  const shownUrl = relayHttpsUrl(connect.connectShortUrl) ?? connectUrl;
  const code =
    typeof connect.code === "string" && /^[A-Z0-9-]{4,16}$/.test(connect.code)
      ? connect.code
      : null;
  const expires = relayClock(connect.expiresAt);
  const disabled = Boolean(busy) && busy !== "refresh";
  return html`<div class="relay-waiting">
    <div class="relay-actions relay-hero-action">
      ${
        authorizeUrl &&
        html`<a
          class="btn-primary relay-button-link"
          href=${authorizeUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick=${(event) => openInConnectWindow(event, inConnectWindow(authorizeUrl))}
        >
          ${signInLabel}
        </a>`
      }
      <button
        type="button"
        class="relay-quiet"
        disabled=${disabled}
        onClick=${() => run("connect/cancel", {})}
      >
        ${busy === "connect/cancel" ? t("access.relay.cancellingBtn") : t("access.relay.cancelBtn")}
      </button>
    </div>
    ${
      connectUrl &&
      code &&
      html`<div class="relay-elsewhere">
        <p>
          ${t("access.relay.elsewherePrefix")}${" "}
          <a href=${connectUrl} target="_blank" rel="noopener noreferrer"
            >${displayUrl(shownUrl)}</a
          >${t("access.relay.elsewhereAndEnter")}
        </p>
        <p class="relay-code-line">
          <code class="relay-code">${code}</code>
          <${CopyIconButton} text=${code} class="relay-copy" title=${t("access.relay.copyCodeTitle")} />
        </p>
        ${expires && html`<p class="relay-hint">${t("access.relay.codeWorksUntil", { time: expires })}</p>`}
      </div>`
    }
  </div>`;
}

function Row({ label, children, action }) {
  return html`<div class="relay-row">
    <div class="relay-row-label">${label}</div>
    <div class="relay-row-body">${children}</div>
    <div class="relay-row-action">${action}</div>
  </div>`;
}

/** The relay's own account page, where sign-in methods are added and removed. */
function ManageAccountLink({ serviceUrl }) {
  const service = relayHttpsUrl(serviceUrl);
  if (!service) return null;
  return html`<a
    class="btn-secondary relay-secondary-link"
    href=${new URL("/_relay/account", service).href}
    target="_blank"
    rel="noopener noreferrer"
  >
    ${t("access.relay.manageAccount")}
  </a>`;
}

/**
 * Leaving the account is asked twice, in the page. The text follows what the
 * gateway does: it drops the account link and its sign-ins on record, and leaves
 * remote access and paired devices alone.
 */
/** Unlinking is confirmed first, in these words, wherever it is offered. */
export const UNLINK_CONFIRM = {
  get title() { return t("access.relay.unlinkTitle"); },
  get body() { return t("access.relay.unlinkBody"); },
};

function Unlink({ operation, disabled, busy, run }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return html`<button
      type="button"
      class="relay-quiet"
      disabled=${disabled}
      onClick=${() => setAsking(true)}
    >
      ${t("access.relay.unlinkTrigger")}
    </button>`;
  return html`<div class="relay-confirm" role="group" aria-labelledby="relay-unlink-title">
    <p class="relay-row-value" id="relay-unlink-title">${UNLINK_CONFIRM.title}</p>
    <p class="relay-hint">${UNLINK_CONFIRM.body}</p>
    <div class="relay-actions">
      <button
        type="button"
        class="btn-secondary relay-danger"
        disabled=${disabled}
        onClick=${async () => {
          await run(operation);
          setAsking(false);
        }}
      >
        ${busy === operation ? t("access.relay.unlinkingBtn") : t("access.relay.unlinkBtn")}
      </button>
      <button type="button" class="relay-quiet" disabled=${disabled} onClick=${() => setAsking(false)}>
        ${t("access.relay.cancelBtn")}
      </button>
    </div>
  </div>`;
}

function AccountRow({ status, busy, run }) {
  const account = status.account;
  const disabled = Boolean(busy) && busy !== "refresh";
  // A program that manages this gateway depends on the link; it says so where Unlink would be.
  const managed = useManagedInstallation();
  const keepLinked = keepsAccountLinked(managed);
  if (account?.activated || account?.configured || account?.linked || account?.pendingUnlink) {
    return html`<${Row} label=${t("access.relay.thisGatewayRow")}>
      <p class="relay-row-value">
        ${
          account.linked
            ? t("access.relay.accountLinked")
            : t("access.relay.accountNotLinked")
        }
      </p>
      ${
        !account.linked &&
        html`<p class="relay-hint">
          ${
            account.pendingUnlink
              ? t("access.relay.pendingUnlinkHint")
              : t("access.relay.linkHint")
          }
        </p>`
      }
      <div class="relay-actions relay-row-actions">
        ${account.linked && html`<${ManageAccountLink} serviceUrl=${status.config?.relayUrl} />`}
        ${
          !account.linked &&
          account.canLink &&
          html`<button
            type="button"
            class="btn-secondary"
            disabled=${disabled}
            onClick=${() => run("account/link")}
          >
            ${t("access.relay.connectAccountBtn")}
          </button>`
        }
        ${
          account.linked &&
          account.canUnlink &&
          !keepLinked &&
          html`<${Unlink}
            operation="account/unlink"
            disabled=${disabled}
            busy=${busy}
            run=${run}
          />`
        }
      </div>
      ${account.linked && keepLinked && html`<p class="relay-hint relay-managed">${managedReason(managed)}</p>`}
    <//>`;
  }
  // `accountShown` already established that Google is configured or linked here.
  const google = status.google;
  const linkOrigin = relayHttpsUrl(google.linkOrigin);
  const linkHere = !linkOrigin || new URL(linkOrigin).origin === window.location?.origin;
  return html`<${Row} label=${t("access.relay.thisGatewayRow")}>
    <p class="relay-row-value">
      ${google.linked ? t("access.relay.googleLinked") : t("access.relay.googleNotLinked")}
    </p>
    ${
      !google.linked &&
      html`<p class="relay-hint">
        ${t("access.relay.googleHint")}
      </p>`
    }
    <div class="relay-actions relay-row-actions">
      ${google.linked && html`<${ManageAccountLink} serviceUrl=${status.config?.relayUrl} />`}
      ${
        !google.linked &&
        google.canLink &&
        (linkHere
          ? html`<button
              type="button"
              class="btn-secondary google-sign-in-button"
              disabled=${disabled}
              onClick=${() => run("google/link")}
            >
              <img
                src="/portal/img/google-sign-in-mark.png"
                width="20"
                height="20"
                alt=""
                aria-hidden="true"
              />${t("access.relay.connectWithGoogle")}
            </button>`
          : html`<a class="relay-link" href=${new URL("/portal/settings/account", linkOrigin).href}
              >${t("access.relay.connectGoogleOnGateway")}</a
            >`)
      }
      ${
        google.linked &&
        google.canUnlink &&
        html`<${Unlink}
          operation="google/unlink"
          disabled=${disabled}
          busy=${busy}
          run=${run}
        />`
      }
    </div>
  <//>`;
}

/** Whether this gateway has an account row to show: an Omnesis account, or the older Google-only link. */
function accountShown(status) {
  const { account, google } = status;
  return Boolean(
    account?.activated ||
      account?.configured ||
      account?.linked ||
      account?.pendingUnlink ||
      google?.configured ||
      google?.linked,
  );
}

function AccountSection({ status, busy, run }) {
  if (!accountShown(status)) return null;
  return html`<section class="relay-section" aria-labelledby="relay-account-title">
    <h3 class="relay-section-title" id="relay-account-title">${t("access.relay.sectionAccount")}</h3>
    <div class="relay-rows">
      <${AccountRow} status=${status} busy=${busy} run=${run} />
    </div>
  </section>`;
}

/** One line on why the address cannot be used right now, or null once it is ready. */
function addressState(status) {
  if (!status.enabled) return t("access.relay.addrOff");
  if (status.publicMcp.ready) return null;
  if (status.tunnel?.state !== "online")
    return t("access.relay.addrDisconnected");
  if (status.publicMcp.lastError) return t("access.relay.addrNoAnswer");
  return t("access.relay.addrChecking");
}

const PORTAL_HINT = () => t("access.relay.portalHint");

/** This gateway's portal at its public address, which works away from home too. */
function portalUrl(status) {
  const origin = relayHttpsUrl(status.publicOrigin);
  return origin ? new URL("/portal/", origin).href : null;
}

function RemoteAccess({ status, busy, run }) {
  // A program that manages this gateway reaches it through the relay, which stays on.
  const managed = useManagedInstallation();
  const keepOn = keepsAccountLinked(managed);
  const address = status.publicMcp?.url;
  const addressHint = addressState(status);
  // Shown alongside the address, once the gateway has one to offer.
  const portal = address ? portalUrl(status) : null;
  const disabled = Boolean(busy) && busy !== "refresh";
  return html`<section class="relay-section" aria-labelledby="relay-remote-access-title">
    <h3 class="relay-section-title" id="relay-remote-access-title">${t("access.relay.sectionRemoteAccess")}</h3>
    <div class="relay-rows">
      ${
        portal &&
        html`<${Row}
          label=${t("access.relay.rowPortal")}
          action=${html`<${CopyIconButton} text=${portal} class="relay-copy" title=${t("access.relay.copyPortalTitle")} />`}
        >
          <p class="relay-row-value relay-portal">
            <a href=${portal} target="_blank" rel="noopener noreferrer">${displayUrl(portal)}</a>
          </p>
          ${
            // Until the address answers, the line under the address says why.
            !addressHint &&
            html`<p class="relay-hint">${PORTAL_HINT()}</p>`
          }
        <//>`
      }
      ${
        address &&
        html`<${Row}
          label=${t("access.relay.rowAddress")}
          action=${html`<${CopyIconButton} text=${address} class="relay-copy" title=${t("access.relay.copyAddressTitle")} />`}
        >
          <p class="relay-row-value relay-mono relay-address">${address}</p>
          ${addressHint && html`<p class="relay-hint">${addressHint}</p>`}
        <//>`
      }
      <${Row}
        label=${t("access.relay.rowStatus")}
        action=${
          // While it is off, the headline's own button turns it on.
          status.enabled &&
          html`<${TipButton}
            id="relay-turn-off-tip"
            tip=${TURN_OFF_TIP()}
            class="relay-quiet"
            disabled=${disabled || !status.can?.disable || keepOn}
            onClick=${() => run("disable")}
          >
            ${busy === "disable" ? t("access.relay.turningOffBtn") : t("access.relay.turnOffBtn")}
          <//>`
        }
      >
        <p class="relay-row-value">${status.enabled ? t("access.relay.statusOn") : t("access.relay.statusOff")}</p>
        ${status.enabled && keepOn && html`<p class="relay-hint relay-managed">${managedReason(managed)}</p>`}
      <//>
    </div>
  </section>`;
}

/** Where a trusted sign-in came from, in the words `omnesis cloud trusted-sign-ins` uses. */
function signInSources() {
  return {
    "link-page": t("access.relay.signInSource.linkPage"),
    approval: t("access.relay.signInSource.approval"),
    "native-app": t("access.relay.signInSource.nativeApp"),
    endorsed: t("access.relay.signInSource.endorsed"),
    countersigned: t("access.relay.signInSource.countersigned"),
  };
}
function confirmedVia() {
  return {
    "gateway-origin": t("access.relay.confirmedVia.gatewayOrigin"),
    "android-app": t("access.relay.confirmedVia.androidApp"),
    "native-apple-approval": t("access.relay.confirmedVia.nativeGoogleApproval"),
    "native-google-approval": t("access.relay.confirmedVia.nativeGoogleApproval"),
    "admin-app-google": t("access.relay.confirmedVia.adminAppGoogle"),
  };
}

/**
 * What a sign-in on record means for a new device here: confirmed (and how), a passkey the owner
 * can still use once on this gateway (`waiting`), or one whose devices wait.
 */
function signInState(signIn, waiting) {
  if (signIn.via) return confirmedVia()[signIn.via] ?? t("access.relay.confirmed");
  if (waiting) return t("access.relay.signInWaiting");
  return t("access.relay.signInNotConfirmed");
}

/** The labels the Omnesis account page gives a passkey it adds, which already read as a name. */
const DEFAULT_PASSKEY_LABEL = /^Passkey(?: on (?:iPhone|iPad|Android|Mac|Windows))?$/;

/**
 * What a row calls a sign-in. A passkey goes by the label its account gave it: one of the account
 * page's own ("Passkey on Mac") as it is, any other quoted after the word, so a label can't pass
 * for the row's own words. The relay chooses labels, so one is only ever text on the page and
 * decides nothing.
 */
function signInName(signIn) {
  if (signIn.type === "apple") return t("access.enrollment.appleAccount");
  if (signIn.type !== "passkey") return t("access.relay.googleAccount");
  const label = typeof signIn.label === "string" ? signIn.label.trim() : "";
  if (!label) return t("access.relay.passkey");
  return DEFAULT_PASSKEY_LABEL.test(label) ? label : t("access.relay.passkeyNamed", { label });
}

/** A day to show, or nothing for a time from before 2001, which is no real time. */
function day(at) {
  return at > 1e9 ? relayDate(at) : "";
}

/**
 * The sign-ins on the account that this gateway has on record: what each is called, when it was
 * added, whether it's confirmed here, and where it came from, its state first. A passkey that can
 * still be confirmed here offers "Use it now" (`confirmable`), which runs the same passkey step as
 * setup for that passkey, on the gateway's own page or by opening it. While the setup checklist
 * shows, it offers that step instead (`actions` is false). A sign-in's id, and the day this
 * gateway put it on record, are kept for a hover, and two of a kind are told apart by the id's
 * last characters.
 */
function SignInList({ enrollment, confirmable, actions, ready, busy, run, request, prove, open, location, supported }) {
  const passkey = usePasskeyConfirmation({
    origin: enrollment.confirmOrigin,
    run,
    request,
    prove,
    open,
    location,
    supported,
    autoStart: actions && confirmable,
  });
  const pinned = enrollment.trustedSignIns ?? [];
  const confirmed = enrollment.confirmedSignIns ?? [];
  const rows = [
    ...pinned.map((signIn) => ({
      ...signIn,
      via: confirmed.find((value) => value.type === signIn.type && value.id === signIn.id)?.via,
    })),
    ...confirmed
      .filter((value) => !pinned.some((signIn) => signIn.type === value.type && signIn.id === value.id))
      .map((value) => ({ ...value, addedAt: value.at, confirmed: true })),
  ];
  if (rows.length === 0) return null;
  const held = Boolean(passkey.working) || (Boolean(busy) && busy !== "refresh");
  // Not while the setup checklist above offers the same step, and from another address only once
  // the gateway's own page has its certificate.
  const offer = actions && confirmable && supported && (passkey.here || ready);
  return html`<div class="relay-sign-ins">
    <ul class="relay-sign-in-list">
      ${rows.map((signIn, index) => {
        const name = signInName(signIn);
        // Added to the account, where the listing says when; otherwise to this gateway.
        const added = day(signIn.createdAt ?? signIn.addedAt);
        // Two of a kind this gateway added the same day are told apart by the end of their ids,
        // whatever the relay calls them or dates them.
        const twin = rows.some(
          (other, at) =>
            at !== index &&
            other.type === signIn.type &&
            (day(other.addedAt) === day(signIn.addedAt) ||
              day(other.createdAt ?? other.addedAt) === added),
        );
        const detail = [added && t("access.relay.addedDate", { date: added }), twin && t("access.relay.endingId", { suffix: String(signIn.id).slice(-4) })]
          .filter(Boolean)
          .join(" · ");
        const source = signIn.source
          ? (signInSources()[signIn.source] ?? t("access.relay.sourceNotRecorded"))
          : undefined;
        const waiting = confirmable && signIn.type === "passkey" && !signIn.via;
        return html`<li class="relay-sign-in" key=${`${signIn.type}:${signIn.id}`}>
          <span
            class="relay-row-value"
            title=${`${signIn.type === "passkey" ? t("access.relay.passkey") : signInName(signIn)} ${signIn.id}${day(signIn.addedAt) ? t("access.relay.onGatewaySince", { date: day(signIn.addedAt) }) : ""}`}
          >
            ${name}${detail && html`<span class="relay-hint">${` · ${detail}`}</span>`}
          </span>
          <span class="relay-hint">${[signInState(signIn, waiting), source].filter(Boolean).join(" · ")}</span>
          ${
            waiting &&
            offer &&
            html`<button
              type="button"
              class="relay-quiet relay-sign-in-action"
              disabled=${held}
              onClick=${() => (passkey.here ? passkey.confirm(false, signIn.id) : passkey.openThere())}
            >
              ${
                passkey.confirming === signIn.id
                  ? SETUP_COPY.passkeyWorking
                  : passkey.working === "open"
                    ? SETUP_COPY.opening
                    : SETUP_COPY.useNow
              }
            </button>`
          }
        </li>`;
      })}
    </ul>
    ${passkey.error && html`<p role="alert" class="relay-notice">${passkey.error}</p>`}
  </div>`;
}

/**
 * The sign-ins on the account that this gateway has on record, with the setup reminder above
 * them. Not every one is trusted here, which each row says. What new devices may do is one answer
 * for every way in, set in Settings → Connectivity, so this page does not repeat it.
 */
function SignIns({ enrollment, reminder, onFinish, held, ...list }) {
  const showReminder = !held && reminder;
  const hasSignIns = (enrollment.trustedSignIns ?? []).length + (enrollment.confirmedSignIns ?? []).length > 0;
  if (!showReminder && !hasSignIns) return null;
  return html`<section class="relay-section" aria-labelledby="relay-sign-ins-title">
    <h3 class="relay-section-title" id="relay-sign-ins-title">${t("access.relay.sectionSignIns")}</h3>
    ${showReminder && html`<${SetupReminder} onFinish=${onFinish} />`}
    <${SignInList}
      enrollment=${enrollment}
      confirmable=${!held && Boolean(enrollment.confirmOrigin)}
      ...${list}
    />
  </section>`;
}

function Skeleton() {
  return html`<section
    class="relay-hero relay-hero-plain relay-skeleton"
    aria-busy="true"
    aria-label=${t("access.relay.loadingAria")}
  >
    <div class="relay-hero-text">
      <span class="relay-skeleton-line relay-skeleton-title"></span>
      <span class="relay-skeleton-line"></span>
      <span class="relay-skeleton-line relay-skeleton-short"></span>
    </div>
  </section>`;
}

/** Where "Not now" on the setup checklist is remembered, per gateway, in this browser only. */
const SETUP_LATER_KEY = "omnesis.relay.setup-later";
/** The phases in which this gateway is enrolled with the relay, whether or not it is on. */
const ESTABLISHED = ["connected", "reconnecting", "disconnected", "off"];
function setupLater(gatewayId) {
  try {
    return globalThis.localStorage?.getItem(SETUP_LATER_KEY) === String(gatewayId);
  } catch {
    return false;
  }
}
function rememberSetupLater(gatewayId, later) {
  try {
    if (later) globalThis.localStorage?.setItem(SETUP_LATER_KEY, String(gatewayId));
    else globalThis.localStorage?.removeItem(SETUP_LATER_KEY);
  } catch {
    // Without storage, "Not now" lasts until the page is reloaded.
  }
}

const CONNECTING = ["waiting", "registering", "linking"];

/** Whether the relay has enrolled this gateway, in the phase `relayPhase` gave. */
export function relayEstablished(phase) {
  return ESTABLISHED.includes(phase);
}

/**
 * What the account still needs once it is connected: `enrollment` is the gateway's device
 * enrollment while it is linked to an account, `setup` the last step "Finish setting up" asks for
 * (see `accountConfirmation`), and `ready` whether the secure address has its certificate.
 */
export function relayAccountSetup(status, phase) {
  const enrollment =
    status?.account?.linked && relayEstablished(phase) ? status.deviceEnrollment : undefined;
  const setup = enrollment && !status.incidentHold ? accountConfirmation(enrollment) : null;
  return { enrollment, setup, ready: status?.certificate?.state === "valid" };
}

/** "Not now" on the setup checklist, remembered per gateway in this browser: `[later, chooseLater]`. */
export function useSetupLater(gatewayId) {
  const [choice, setChoice] = useState(null);
  const later = choice ?? setupLater(gatewayId);
  const chooseLater = (value) => {
    rememberSetupLater(gatewayId, value);
    setChoice(value);
  };
  return [later, chooseLater];
}

/**
 * Connecting from a page ends on the gateway's own address once its certificate is ready, so a
 * passkey account's last step runs there straight away: once a connect this page followed
 * reaches `connected`, the gateway's own page opens with the passkey prompt.
 */
export function usePasskeyHandoff({ phase, enrollment, setup, ready, later, open, location }) {
  const connecting = useRef(false);
  useEffect(() => {
    if (CONNECTING.includes(phase)) connecting.current = true;
    else if (phase !== "connected") connecting.current = false;
    else if (connecting.current && setup === "passkey" && ready && !later) {
      connecting.current = false;
      if (!onGatewayOrigin(enrollment.confirmOrigin, location))
        open(enrollment.confirmOrigin, { next: CONFIRM_ON_LOAD, location }).catch(() => {});
    }
  }, [phase, setup, ready, later]);
}

/**
 * One of the two pages behind Settings → Connectivity that the relay's status
 * feeds. `part` "account" is the Omnesis account — connecting and signing in,
 * the link, finishing setup and the sign-ins on the account: how devices find and
 * join this gateway. `part` "relay" is the Omnesis relay — its connection,
 * problems, the addresses it serves and turning it off and on: how devices
 * reach this gateway from anywhere.
 */
export function RelayView({
  part = "account",
  open = openOnGateway,
  location = globalThis.location,
  request = relayManagement,
  prove = gatewayPasskeyProof,
  supported = passkeysSupported(),
} = {}) {
  const { status, error, errorCode, clearError, busy, run, version } = useRelayManagement();
  // A sign-in added on the account page shows here within seconds, not at the hourly check-in.
  useAccountRefresh(() => void run());
  const [later, chooseLater] = useSetupLater(status?.gatewayId);
  const phase = status ? relayPhase(status) : "loading";
  const { enrollment, setup, ready } = relayAccountSetup(status, phase);
  usePasskeyHandoff({ phase, enrollment, setup, ready, later, open, location });
  useConnectWindow(status?.connect);
  if (!status) {
    if (busy) return html`<div class="relay-view"><${Skeleton} /></div>`;
    return html`<div class="relay-view">
      <section class="relay-hero">
        <${Dot} tone="danger" />
        <div class="relay-hero-text">
          <h2 class="relay-headline">${t("access.relay.loadErrorTitle")}</h2>
          <p class="relay-lede" role="alert">${error || t("access.relay.loadErrorDefault")}</p>
          <div class="relay-actions relay-hero-action">
            <button type="button" class="btn-secondary" onClick=${() => run()}>${t("access.relay.tryAgain")}</button>
          </div>
        </div>
      </section>
    </div>`;
  }
  const established = relayEstablished(phase);
  // The checklist stands in for the headline while it's the one thing left to do.
  const checklist = setup && !later && phase === "connected";
  const problems = relayProblems(status, phase);
  // A failed connect or a dropped connection is said in the headline; the details still help.
  // A connection that was only interrupted has nothing to report beyond its headline, and a
  // refused invite or closed sign-up is said with the choice of account it brings back.
  const createRefused = relayCreateRefused(status.connect?.error);
  const troubled =
    problems.length > 0 ||
    (phase === "failed" && !createRefused) ||
    (phase === "unfinished" && Boolean(status.unfinished?.error)) ||
    phase === "disconnected";
  const problemBox =
    troubled &&
    html`<${RelayProblems} messages=${problems} details=${relayDiagnostics(status, { phase, version })} />`;
  if (part === "relay") {
    if (!established)
      return html`<div class="relay-view">
        <section class="relay-hero relay-hero-plain">
          <div class="relay-hero-text">
            ${phase === "unavailable"
              ? html`<h2 class="relay-headline">${t("access.relay.unavailableTitle")}</h2>
                  <p class="relay-lede">
                    ${status.serviceError
                      ? relayError(status.serviceError)
                      : t("access.relay.unavailableLede")}
                  </p>`
              : html`<h2 class="relay-headline">${t("access.relay.needsAccountTitle")}</h2>
                  <p class="relay-lede">
                    ${t("access.relay.needsAccountLede")}
                  </p>
                  <div class="relay-actions relay-hero-action">
                    <button type="button" class="btn-secondary" onClick=${() => navigate(ACCOUNT_PAGE)}>${t("access.relay.setupAccountBtn")}</button>
                  </div>`}
          </div>
        </section>
      </div>`;
    return html`<div class="relay-view">
      <${Hero} status=${status} phase=${phase} busy=${busy} run=${run} />
      ${error && html`<p role="alert" class="relay-notice">${error}</p>`}
      ${problemBox}
      <${RemoteAccess} status=${status} busy=${busy} run=${run} />
    </div>`;
  }
  // The account choice says its own error, so the page says it only beside anything else.
  const pageError = error && (checklist || established);
  return html`<div class="relay-view">
    ${
      checklist
        ? html`<${FinishSetup}
            enrollment=${enrollment}
            ready=${ready}
            serviceUrl=${status.config?.relayUrl}
            busy=${busy}
            run=${run}
            request=${request}
            prove=${prove}
            open=${open}
            location=${location}
            supported=${supported}
            onDismiss=${() => chooseLater(true)}
          />`
        : !established &&
          html`<${AccountConnect} relay=${{ status, busy, run, error, errorCode, clearError }} />`
    }
    ${pageError && html`<p role="alert" class="relay-notice">${error}</p>`}
    <${ExistingAccountNotice} status=${status} />
    ${
      status.notice === "account-deleted" &&
      html`<p role="status" class="relay-notice">
        ${t("access.relay.accountDeletedNotice")}
      </p>`
    }
    ${
      status.notice === "gateway-removed" &&
      html`<p role="status" class="relay-notice">
        ${t("access.relay.gatewayRemovedNotice")}
      </p>`
    }
    ${!established && problemBox}
    ${established && html`<${AccountSection} status=${status} busy=${busy} run=${run} />`}
    ${
      enrollment &&
      html`<${SignIns}
        enrollment=${enrollment}
        reminder=${Boolean(setup) && later}
        onFinish=${() => chooseLater(false)}
        held=${Boolean(status.incidentHold)}
        actions=${!checklist}
        ready=${ready}
        busy=${busy}
        run=${run}
        request=${request}
        prove=${prove}
        open=${open}
        location=${location}
        supported=${supported}
      />`
    }
  </div>`;
}
