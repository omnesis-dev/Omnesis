// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Devices view — the Devices tab of the Settings page: manage everything
// connected to the gateway (collectors, CLI, portal, iOS, Android, agents).
// Pair new devices, revoke devices and their credentials.

import { DeviceConnectionPill } from "../components/device-connection-pill.js";
import { t, tRich } from "../lib/i18n.js";
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import QRCode from "qrcode";
import {
  listDevices,
  pairDevice,
  revokeDevice,
  listTokens,
  revokeTokenById,
  getPairAddresses,
  buildPairQrPayload,
  fleetUpdateTarget,
  getFleetDoctor,
  requestFleetDoctor,
  requestFleetUpdate,
  withdrawRelayPushConsent,
  whoami,
  getAccessOverview,
  setDeviceAccessLevel,
} from "../api.js";
import { DeviceForgetDialog } from "./device-forget.js";
import {
  keepsDevicePaired,
  managedReason,
  useManagedInstallation,
} from "../lib/managed-installation.js";
import { RowActionMenu } from "../components/row-action-menu.js";
import { ConfirmModal } from "../components/confirm-modal.js";
import { CopyBlock, CopyValue } from "../components/copy-button.js";
import { navigate, replaceRoute } from "../lib/router.js";
import { accessLevels, accessRules, errorMessage, overviewPolicies } from "./access/shared.js";
import { answerPrivacySummary, reachSummary } from "./access/terms.js";
import { APP_STORE_URL, TESTFLIGHT_URL } from "../lib/ios-links.js";
import { ANDROID_OPT_IN_URL, ANDROID_PLAY_URL, ANDROID_TESTER_GROUP_URL } from "../lib/android-links.js";
import { KindIcon, PairKindIcon } from "../lib/device-kind-icon.js";
import { useVisiblePoll } from "../lib/use-visible-poll.js";
import { formatDate } from "../lib/locale-format.js";
import { WaitingDevices } from "../components/waiting-devices.js";
import {
  deviceJoinedLabel,
  deviceSignIn,
  DeviceSignIn,
  StopTrustingSignIn,
} from "../components/relay-device-enrollment.js";
import { stopTrustingSignIn } from "../lib/cloud-relay-api.js";
import { DoctorReportView } from "./doctor.js";
import {
  currentDeviceIdForKind,
  groupDevices,
  liveConnectionCount,
  needsPairingCount,
  relativeTime,
  revokedCount,
  statusLine,
} from "../lib/device-grouping.js";

/**
 * Pairable device kinds, in the order the picker offers them. `agent` is an
 * external harness (OpenClaw, Hermes) provisioned by `omnesis connect`;
 * `integration` is third-party code that asks questions under the access level
 * it is put on.
 */
const DEVICE_KINDS = ["collector", "cli", "portal", "ios", "android", "agent", "integration", "browser"];

export function deviceKinds() {
  return DEVICE_KINDS;
}

/** Colour class for a scope pill: read-ish blue, admin-ish purple, write green. */
function scopeColorClass(scope) {
  if (scope === "admin") return "scope-admin";
  if (scope === "read") return "scope-read";
  return "scope-write";
}

/** A single scope rendered as a coloured monospace pill. */
function ScopeChip({ scope }) {
  return html`<span class=${`devices-scope ${scopeColorClass(scope)}`}>${scope}</span>`;
}

/**
 * The flag that makes a command check it reached this gateway, at an address
 * where the gateway serves a certificate of its own; empty elsewhere.
 */
function trustFlag(pin) {
  return pin ? ` --trust-fingerprint ${pin.fingerprint}` : "";
}

export function agentConnectCommands(gatewayUrl, code, pin = undefined) {
  return [
    {
      label: "OpenClaw",
      command: `omnesis connect openclaw --gateway-url ${gatewayUrl} --code ${code}${trustFlag(pin)}`,
    },
    {
      label: "Hermes",
      command: `omnesis connect hermes --gateway-url ${gatewayUrl} --code ${code}${trustFlag(pin)}`,
    },
  ];
}

/**
 * The request that redeems a code without the CLI. Where the gateway serves a
 * certificate of its own, curl is held to its public key instead of an
 * authority; without knowing that key there is no safe command, so null.
 */
function redeemByCurl(gatewayUrl, body, pin) {
  if (pin && !pin.publicKey) return null;
  const trust = pin ? ` --insecure --pinnedpubkey '${pin.publicKey}'` : "";
  return `curl${trust} -X POST ${gatewayUrl}/devices/pair \\
  -H 'Content-Type: application/json' \\
  -d '${JSON.stringify(body)}'`;
}

/** Explain the exact authority a device revoke removes without exposing ids. */
export function deviceCorpusCredentialImpact(device) {
  if (device.kind !== "agent") return { credentials: [], complete: true };
  const impact = device.revocationImpact;
  const currentFingerprint = impact?.fingerprint;
  const currentCredentials = impact?.corpusCredentials;
  const complete =
    Array.isArray(currentCredentials) &&
    typeof currentFingerprint === "string" &&
    /^[a-f0-9]{64}$/u.test(currentFingerprint);
  return {
    credentials: Array.isArray(currentCredentials) ? currentCredentials : impact?.corpusAccess ?? [],
    complete,
    ...(complete ? { fingerprint: currentFingerprint } : {}),
  };
}

export function DeviceRevocationImpact({ device }) {
  const impact = deviceCorpusCredentialImpact(device);
  const corpusCredentials = impact.credentials;

  return html`
    <div class="devices-revocation-impact">
      <p>
        ${t("access.devices.revokeImpactDesc")}
      </p>
      ${corpusCredentials.length > 0 && html`
        <p>${t(corpusCredentials.length === 1 ? "access.devices.revokeStopsConnOne" : "access.devices.revokeStopsConnMany")}</p>
        <ul>
          ${corpusCredentials.map((credential) => html`
            <li class="devices-revocation-grant">
              <strong>${credential.principalName}</strong>
              ${credential.credentialLabel && credential.credentialLabel !== credential.principalName
                ? html`<span>${credential.credentialLabel}</span>`
                : null}
            </li>
          `)}
        </ul>
        <p>${t("access.devices.revokeOtherInstalls")}</p>
      `}
      ${!impact.complete && html`
        <p role="alert">
          ${t("access.devices.revokeIncomplete")}
        </p>
      `}
    </div>
  `;
}

const KIND_LABELS = {
  get collector() { return t("access.devices.kind.collector"); },
  get cli() { return t("access.devices.kind.cli"); },
  get portal() { return t("access.devices.kind.portal"); },
  get ios() { return t("access.devices.kind.ios"); },
  get android() { return t("access.devices.kind.android"); },
  get agent() { return t("access.devices.kind.agent"); },
  get integration() { return t("access.devices.kind.integration"); },
  get browser() { return t("access.devices.kind.browser"); },
};


function DeviceActionMenu({ onRepair, repairDisabled, onRevoke, onForget, onUpdate, revoked, managedReason }) {
  // A device a managing program depends on stays paired: its revoke is greyed out with the
  // reason, and every other action stays available. Once revoked it no longer serves that
  // program, so the gateway lets it be forgotten like any other revoked device.
  const managed = managedReason ? { disabled: true, hint: managedReason } : {};
  const items = [
    ...(onUpdate ? [{ label: t("access.devices.menu.update"), onSelect: onUpdate }] : []),
    ...(onRepair ? [{ label: t("access.devices.menu.repair"), onSelect: onRepair, disabled: repairDisabled, title: repairDisabled ? t("access.devices.menu.repairDisabledTitle") : undefined }] : []),
    revoked ? { label: t("access.devices.menu.forget"), danger: true, onSelect: onForget } : { label: t("access.devices.menu.revoke"), danger: true, onSelect: onRevoke, ...managed },
  ];
  return html`<${RowActionMenu} label=${t("access.devices.menu.actionsAria")}
    className="source-action-menu" triggerClass="source-action-trigger"
    popoverClass="source-action-popover" itemClass="source-action-item" items=${items} />`;
}

/** Whether an origin names the computer it is opened on, so it means nothing on another one. */
function isLoopbackOrigin(origin) {
  const { hostname } = new URL(origin);
  return hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "[::1]" || hostname.startsWith("127.");
}

const NO_OFFER = Object.freeze({ ready: true, usable: [], refused: [], recommendedUrl: null });

/**
 * The addresses the gateway offers the device behind a code, for a code that
 * is typed or pasted rather than scanned: `{ ready, usable, refused,
 * recommendedUrl }`. Not `ready` until the gateway answers; an answer that
 * fails is ready with no address at all, and the caller falls back to the
 * portal's own.
 */
function useOfferedAddresses(pairingCode, wanted) {
  const [offered, setOffered] = useState({ ...NO_OFFER, ready: !wanted });
  useEffect(() => {
    if (!wanted) return undefined;
    let cancelled = false;
    setOffered({ ...NO_OFFER, ready: false });
    getPairAddresses({ pairingCode })
      .then((plan) => {
        if (cancelled) return;
        setOffered({
          ready: true,
          usable: plan.addresses.filter((a) => a.usable),
          refused: plan.addresses.filter((a) => !a.usable),
          recommendedUrl: plan.recommendedUrl,
        });
      })
      .catch(() => {
        if (!cancelled) setOffered(NO_OFFER);
      });
    return () => {
      cancelled = true;
    };
  }, [pairingCode, wanted]);
  return offered;
}

/**
 * The public docs on setting up away-from-home access. The gateway does not
 * serve the docs, so this is the published site, not a portal-relative path.
 */
const AWAY_FROM_HOME_DOCS_URL = "https://omnesis.dev/docs/setup#away-from-home";

/** The public docs on getting the mobile apps, for the pairing page's install line. */
const MOBILE_APPS_DOCS_URL = "https://omnesis.dev/docs/apps#getting-the-apps";

const external = (href, text) => html`<a href=${href} target="_blank" rel="noopener noreferrer">${text}</a>`;

/**
 * How to get the app before pairing a phone: the same install links as the app cards on the
 * Sources page, and the docs. One short line above the pairing code.
 */
export function PhoneAppInstall({ kind }) {
  return html`<p class="devices-pair-ext-note devices-app-install">
    ${kind === "ios"
      ? tRich("access.devices.install.ios", {
          appStore: external(APP_STORE_URL, t("access.devices.install.appStore")),
          testFlight: external(TESTFLIGHT_URL, t("access.devices.install.testFlight")),
          docs: external(MOBILE_APPS_DOCS_URL, t("access.devices.install.docs")),
        })
      : tRich("access.devices.install.android", {
          play: external(ANDROID_PLAY_URL, t("access.devices.install.googlePlay")),
          group: external(ANDROID_TESTER_GROUP_URL, t("access.devices.install.testerGroup")),
          optIn: external(ANDROID_OPT_IN_URL, t("access.devices.install.optIn")),
          docs: external(MOBILE_APPS_DOCS_URL, t("access.devices.install.docs")),
        })}
  </p>`;
}

/** What the pairing screen calls each phone. */
const PHONE_NOUNS = { get ios() { return t("access.devices.phone.ios"); }, get android() { return t("access.devices.phone.android"); } };

/**
 * A phone pairs by scanning a QR code that carries the pairing code, so the
 * code is not shown above it for phones; the "Can't scan the code?" section
 * gives it to a phone that cannot scan.
 */
function isPhoneKind(kind) {
  return kind === "ios" || kind === "android";
}

/**
 * The pairing QR for a phone. The gateway judges every address it could put
 * in the code for the phone the code was minted for
 * (`POST /admin/devices/pair-addresses`) and encodes the chosen one
 * (`POST /admin/devices/pair-qr`), so this screen only ever shows a code that
 * phone can use. It opens on the gateway's recommendation, says where that
 * address works, and offers the other usable addresses; addresses that phone
 * refuses are named with the reason instead of being offered.
 */
function PhonePairQr({ pairingCode, kind }) {
  const canvasRef = useRef(null);
  const [plan, setPlan] = useState(null);
  const [planError, setPlanError] = useState(null);
  const [selectedUrl, setSelectedUrl] = useState(null);
  const [payload, setPayload] = useState(null);
  const [qrError, setQrError] = useState(null);
  const phone = PHONE_NOUNS[kind];

  useEffect(() => {
    let cancelled = false;
    setPlan(null);
    setPlanError(null);
    setSelectedUrl(null);
    getPairAddresses({ pairingCode })
      .then((res) => {
        if (cancelled) return;
        setPlan(res);
        setSelectedUrl(res.recommendedUrl);
      })
      .catch((err) => {
        if (!cancelled) setPlanError(errorMessage(err, "The gateway didn't answer. Try again."));
      });
    return () => {
      cancelled = true;
    };
  }, [pairingCode]);

  useEffect(() => {
    let cancelled = false;
    setPayload(null);
    setQrError(null);
    if (!selectedUrl) return undefined;
    buildPairQrPayload({ pairingCode, gatewayUrl: selectedUrl })
      .then((res) => {
        if (!cancelled) setPayload(res.qrPayload);
      })
      .catch((err) => {
        if (!cancelled) setQrError(errorMessage(err, "The gateway didn't answer. Try again."));
      });
    return () => {
      cancelled = true;
    };
  }, [pairingCode, selectedUrl]);

  useEffect(() => {
    if (!canvasRef.current || !payload) return undefined;
    // QR contrast must follow the page: dark modules on white in light mode,
    // an inverted light-on-dark code that sits on the dark page otherwise.
    // Redraw on a theme flip so an open pairing page stays scannable.
    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const isLight = document.documentElement.dataset.theme === "light";
      // Level L — Baileys-style payloads are a couple hundred bytes; more
      // error correction forces a larger QR than a phone screen needs.
      QRCode.toCanvas(canvas, payload, {
        width: 240,
        margin: 2,
        errorCorrectionLevel: "L",
        color: isLight
          ? { dark: "#1a1a1a", light: "#ffffff" }
          : { dark: "#f2f2f2", light: "#1a1a1a" },
      }).then(() => setQrError(null)).catch((err) => setQrError(String(err)));
    };
    draw();
    window.addEventListener("omnesis:themechange", draw);
    return () => window.removeEventListener("omnesis:themechange", draw);
  }, [payload]);

  if (planError) {
    return html`<p class="devices-phone-error" role="alert">${t("access.devices.qr.prepareError", { error: planError })}</p>`;
  }
  if (!plan) {
    return html`<p class="devices-muted" aria-live="polite">${t("access.devices.qr.findingAddresses", { phone })}</p>`;
  }

  const usable = plan.addresses.filter((a) => a.usable);
  const refused = plan.addresses.filter((a) => !a.usable);
  const selected = usable.find((a) => a.gatewayUrl === selectedUrl) ?? null;

  if (!selected) {
    return html`
      <div class="devices-phone-qr">
        <p class="devices-phone-error" role="alert">
          ${t("access.devices.qr.noUsableAddresses", { phone })}
        </p>
        <${RefusedAddresses} refused=${refused} title=${t("access.devices.qr.refusedTitle", { phone })} />
        ${plan.awayFromHome && html`<${AwayFromHomeHint} hint=${plan.awayFromHome} platform=${plan.platform} phone=${phone} />`}
      </div>
    `;
  }

  return html`
    <div class="devices-phone-qr">
      <p class="devices-pair-label">${t("access.devices.qr.scanWithApp", { phone })}</p>
      ${payload
        ? html`<canvas
            ref=${canvasRef}
            class="devices-phone-qr-canvas"
            role="img"
            aria-label=${t("access.devices.qr.ariaLabel", { host: selected.host })}
          ></canvas>`
        : !qrError && html`<p class="devices-muted" aria-live="polite">${t("access.devices.qr.making")}</p>`}
      ${qrError && html`<p class="devices-phone-error" role="alert">${t("access.devices.qr.makeError", { error: qrError })}</p>`}
      <div class="devices-phone-reach" data-reach=${selected.reach}>
        <span class="devices-phone-reach-dot" aria-hidden="true"></span>
        <div>
          <p class="devices-phone-reach-summary">${selected.summary}</p>
          <p class="devices-phone-reach-address">${selected.label} · <code>${selected.host}</code></p>
        </div>
      </div>
      ${plan.awayFromHome && html`<${AwayFromHomeHint} hint=${plan.awayFromHome} platform=${plan.platform} phone=${phone} />`}
      ${(usable.length > 1 || refused.length > 0) && html`
        <details class="devices-phone-alternatives">
          <summary>${usable.length > 1 ? t("access.devices.qr.useDifferent") : t("access.devices.qr.whyNotOffered")}</summary>
          ${usable.length > 1 && html`
            <fieldset class="devices-phone-choices">
              <legend class="sr-only">${t("access.devices.qr.addressLegend", { phone })}</legend>
              ${usable.map((option) => html`
                <label class="devices-phone-choice" key=${option.gatewayUrl}>
                  <input
                    type="radio"
                    name="pair-address"
                    value=${option.gatewayUrl}
                    checked=${option.gatewayUrl === selected.gatewayUrl}
                    onChange=${() => setSelectedUrl(option.gatewayUrl)}
                  />
                  <span>
                    <span class="devices-phone-choice-name">
                      ${option.label} · <code>${option.host}</code>${option.gatewayUrl === plan.recommendedUrl ? t("access.devices.qr.recommended") : ""}
                    </span>
                    <span class="devices-phone-choice-summary">${option.summary}</span>
                  </span>
                </label>
              `)}
            </fieldset>
          `}
          <${RefusedAddresses} refused=${refused} title=${t("access.devices.qr.refusedTitle", { phone })} />
        </details>
      `}
      ${payload && html`
        <details class="devices-phone-qr-raw">
          <summary>${t("access.devices.qr.cantScan")}</summary>
          <p>${tRich("access.devices.qr.pasteJson", { pasteJson: html`<strong>${t("access.devices.qr.pasteJsonBold")}</strong>` })}</p>
          <${CopyBlock} text=${payload} title=${t("access.devices.qr.copyJsonTitle")} />
          ${selected.systemTrust && html`
            <p>${tRich("access.devices.qr.manualEntry", {
              manual: html`<strong>${t("access.devices.qr.manualEntryBold")}</strong>`,
              url: html`<${CopyValue} text=${selected.gatewayUrl} title=${t("access.devices.qr.copyGatewayUrl")} />`,
              code: html`<${CopyValue} text=${pairingCode} title=${t("access.devices.qr.copyPairingCode")} />`,
            })}</p>
          `}
        </details>
      `}
    </div>
  `;
}

/** The addresses the gateway will not give this device, with why. */
function RefusedAddresses({ refused, title }) {
  if (refused.length === 0) return null;
  return html`
    <div class="devices-phone-refused">
      <p class="devices-phone-refused-title">${title}</p>
      <ul>
        ${refused.map((option) => html`
          <li key=${option.gatewayUrl}>
            <span class="devices-phone-choice-name">${option.label} · <code>${option.host}</code></span>
            <span class="devices-phone-choice-summary">${option.reason}</span>
          </li>
        `)}
      </ul>
    </div>
  `;
}

/**
 * Shown when no offered address reaches beyond the gateway's own network.
 * Both phones need the gateway host and the phone on one tailnet; an iPhone
 * also needs a Tailscale certificate, which needs the host's Tailscale name.
 */
function AwayFromHomeHint({ hint, platform, phone }) {
  const needsCertificate = platform === "ios";
  return html`
    <div class="devices-phone-away">
      <p class="devices-phone-away-title">${t("access.devices.away.title", { phone })}</p>
      <ol>
        ${!hint.onTailnet && html`
          <li>${t("access.devices.away.stepTailscale", { phone })}</li>
        `}
        ${needsCertificate && hint.onTailnet && !hint.tailscaleName && html`
          <li>${t("access.devices.away.stepMagicDns")}</li>
        `}
        ${needsCertificate && html`
          <li>
            ${tRich("access.devices.away.stepHttps", {
              cmd: html`<code>omnesis tls provision</code>`,
              forHost: hint.tailscaleName ? tRich("access.devices.away.forHost", { host: html`<code>${hint.tailscaleName}</code>` }) : "",
            })}
          </li>
        `}
        <li>${t("access.devices.away.stepScan")}</li>
      </ol>
      <a href=${AWAY_FROM_HOME_DOCS_URL} target="_blank" rel="noopener noreferrer">${t("access.devices.away.docsLink")}</a>
    </div>
  `;
}

/** One credential row inside an expanded device card. */
function TokenRow({ token, onRevoke, managedReason }) {
  return html`
    <div class="devices-token">
      <span class="devices-token-label">
        ${token.name ? token.name : html`<span class="devices-muted">${t("access.devices.token.unlabeled")}</span>`}
      </span>
      <span class="devices-token-scopes">
        ${token.scopes.map((s) => html`<${ScopeChip} key=${s} scope=${s} />`)}
      </span>
      <span class="devices-token-meta">
        ${t("access.devices.token.meta", { created: relativeTime(token.createdAt), used: token.lastUsedAt ? relativeTime(token.lastUsedAt) : t("access.devices.token.never") })}
      </span>
      <button class="btn-tiny danger devices-token-revoke" disabled=${Boolean(managedReason)} title=${managedReason || undefined} onClick=${() => onRevoke(token.id)}>${t("access.devices.token.revoke")}</button>
    </div>
  `;
}

/**
 * The version chip for one device row.
 *
 * The gateway does the judging — the row carries a `versionState` it
 * computed — so the portal only decides how loudly to say it. Only
 * `unsupported` is a warning: that device is below the floor its kind
 * declares, or was last seen on a wire protocol the gateway no longer
 * speaks, and cannot sync until it is updated. `behind` renders as the plain
 * version it reported, because an app build trailing the tag while a store
 * release is in flight is the normal state, not a defect. A device that has
 * never reported a version shows no chip at all rather than an alarming
 * placeholder.
 */
export function versionChip(device) {
  const state = device.versionState ?? "unknown";
  if (state === "unknown") return null;
  // The state, not the version string, decides whether there is anything to
  // say. A device stranded on a wire protocol the gateway no longer speaks is
  // unsupported whether or not it ever reported a version, and that is exactly
  // the row an operator must not have to hunt for.
  const label =
    state === "unsupported"
      ? `${device.version ? `${device.version} · ` : ""}unsupported`
      : device.version;
  if (!label) return null;
  return html`<span
    class=${`devices-card-version ${state}`}
    title=${state === "unsupported"
      ? t("access.devices.version.unsupported")
      : state === "behind"
        ? t("access.devices.version.behind")
        : t("access.devices.version.current")}
    >${label}</span
  >`;
}

/**
 * Which devices the update actions are offered for.
 *
 * The gateway's own disposition decides, never the page: the refusals behind
 * it — a phone whose build comes from a store, a device that has never
 * reported its version, one below the oldest build this gateway supports —
 * are safety rules, and a button whose only outcome is a refusal would be a
 * worse answer than no button. With no target version fetched there is
 * nothing to offer either, since the prompt could not name what it moves to.
 */
export function updatableDevices(devices, targetVersion) {
  if (!targetVersion) return [];
  return devices.filter((d) => d.updateDisposition?.kind === "update");
}

/**
 * What a commanded self-update is doing on this device, or null when nothing
 * is outstanding and nothing failed.
 *
 * `pending` and `dispatched` are the two live states, and a device only ever
 * sits in one of them briefly — but "briefly" is exactly when an operator who
 * just pressed the button is looking. `failed`, `restart-pending` and
 * `unsupported` persist, because each needs something from the operator: an
 * explanation, a restart they have to perform, or an update run by hand on
 * that machine.
 *
 * An `unsupported` chip's title is the gateway's own refusal, which names the
 * commands for this device's kind; the page does not restate them.
 */
export function updateChip(device) {
  const state = device.updateState;
  if (!state || state === "installed") return null;
  // Exact source refs are a CLI-only operational feature. Keep their opaque
  // persistence key out of the release-oriented portal UI.
  const target =
    typeof device.desiredVersion === "string" && !device.desiredVersion.startsWith("commit:")
      ? ` · ${device.desiredVersion}`
      : "";
  const label =
    state === "pending"
      ? `update pending${target}`
      : state === "dispatched"
        ? `updating${target}`
        : state === "restart-pending"
          ? "restart to finish updating"
          : state === "unsupported"
            ? "update on its machine"
            : "update failed";
  const refusal =
    device.updateDisposition?.kind === "refused" &&
    device.updateDisposition.code === "command-unsupported"
      ? device.updateDisposition.reason
      : null;
  const title =
    state === "pending"
      ? device.updateDetail ?? "The update is sent when this device reconnects."
      : state === "dispatched"
        ? device.updateDetail ?? "This device is running its own update."
        : state === "restart-pending"
          ? device.updateDetail ?? "The new build is installed but needs a restart you have to perform."
          : state === "unsupported"
            ? refusal ?? "This build cannot be updated remotely. Update it on its own machine."
            : device.updateDetail ?? "This device could not update itself.";
  return html`<span class=${`devices-card-update ${state}`} title=${title}>${label}</span>`;
}

/** Plain-language notification transport for one phone card. */
export function notificationTransportLabel(device) {
  switch (device.pushTransport) {
    case "direct-apns": return "Direct APNs";
    case "direct-fcm": return "Direct FCM";
    case "relay": return "Relay";
    case "socket": return "Live device connection";
    default: return "Not configured";
  }
}

function completedHealthTime(value) {
  if (!value) return null;
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(timestamp) ? relativeTime(timestamp) : null;
}

/** Keep fleet progress visible even when every device card is collapsed. */
function FleetHealthProgress({ healthByDevice, requesting }) {
  const states = [...healthByDevice.values()];
  const summary = [
    ["running", "running"],
    ["pending", "pending (waiting for collectors)"],
    ["complete", "completed"],
    ["failed", "failed"],
    ["not-run", "not checked"],
    ["not-applicable", "not applicable"],
  ].flatMap(([state, label]) => {
    const count = states.filter((health) => health.state === state).length;
    return count ? [`${count} ${label}`] : [];
  });
  return html`
    <div class="devices-banner devices-health-progress" role="status" aria-live="polite">
      ${requesting
        ? t("access.devices.health.requestingAll")
        : summary.length
          ? t("access.devices.health.summary", { summary: summary.join(", ") })
          : t("access.devices.health.noneAvailable")}
    </div>
  `;
}

/** Compact rendering of the authoritative health state for one device. */
export function DeviceHealth({ health, deviceName, requesting = false, onRun }) {
  const state = health?.state ?? "not-run";
  const completed = completedHealthTime(health?.completedAt);
  const action =
    state === "not-run" ? t("access.devices.health.run") : state === "complete" ? t("access.devices.health.runAgain") : t("access.devices.health.retry");
  const canRun = state === "not-run" || state === "complete" || state === "failed";

  return html`
    <section
      class=${`devices-card-health state-${state}`}
      aria-label=${t("access.devices.health.ariaLabel", { device: deviceName })}
      aria-live="polite"
    >
      <div class="devices-card-health-head">
        <div class="devices-card-creds-head">${t("access.devices.health.heading")}</div>
        ${canRun && html`
          <button
            class="btn-tiny"
            aria-label=${t("access.devices.health.actionAria", { action, device: deviceName })}
            disabled=${requesting}
            onClick=${onRun}
          >
            ${requesting ? t("access.devices.health.requesting") : action}
          </button>
        `}
      </div>
      ${state === "not-run" && html`<div class="devices-health-copy">${t("access.devices.health.notChecked")}</div>`}
      ${state === "pending" && html`
        <div class="devices-health-copy">
          ${health?.online
            ? t("access.devices.health.pendingOnline")
            : t("access.devices.health.pendingOffline")}
        </div>
      `}
      ${state === "running" && html`
        <div class="devices-health-copy">${t("access.devices.health.running")}</div>
      `}
      ${state === "failed" && html`
        <div class="devices-health-copy devices-health-failed">
          ${health?.detail || t("access.devices.health.failed")}
        </div>
      `}
      ${state === "not-applicable" && html`
        <div class="devices-health-copy devices-health-na">
          <strong>${t("access.devices.health.na")}</strong> — ${health?.detail || t("access.devices.health.naDefault")}
        </div>
      `}
      ${state === "complete" && health?.report && html`
        ${completed && html`<div class="devices-health-time">${t("access.devices.health.completed", { time: completed })}</div>`}
        <${DoctorReportView} report=${health.report} compact=${true} />
      `}
      ${state === "complete" && !health?.report && html`
        <div class="devices-health-copy devices-health-failed">
          ${t("access.devices.health.reportUnavailable")}
        </div>
      `}
    </section>
  `;
}

/** The access levels an integration can be put on: those that can answer. */
function answerLevelsOf(overview) {
  return accessLevels(overview).filter((level) => accessRules(level, overview).answer);
}

/**
 * What an integration's questions meet once it redeems its code. Questions are
 * refused on no level, and on one that is gone or cannot answer. Until the
 * levels are read, a level it holds has no name to give.
 */
function integrationLevelNote({ accessLevelId, repair }, overview) {
  if (!accessLevelId) return t("access.devices.pair.integrationNoLevel");
  if (!overview) return t("access.devices.pair.integrationKeepsLevel");
  const level = answerLevelsOf(overview).find((candidate) => candidate.id === accessLevelId);
  if (!level) return t("access.devices.pair.integrationNoLevel");
  return repair
    ? t("access.devices.pair.integrationRepairLevel", { name: level.name })
    : t("access.devices.pair.integrationNewLevel", { name: level.name });
}

const ACCESS_PATH = "/portal/settings/access";
const DEVICES_PATH = "/portal/settings/devices";

/** A gateway refusal ("name the integration …") as a sentence for the page. */
function sentence(text) {
  const trimmed = String(text).trim();
  if (!trimmed) return trimmed;
  const capitalized = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

const DEVICE_LEVEL_REFUSALS = {
  get "invalid-selection"() { return t("access.devices.level.refusal.invalidSelection"); },
  get "stale-revision"() { return t("access.devices.level.refusal.staleRevision"); },
  get "inactive-grant"() { return t("access.devices.level.refusal.inactiveGrant"); },
  get "device-not-integration"() { return t("access.devices.level.refusal.notIntegration"); },
};

/**
 * What one access level lets a device's answers use, in the Access page's own
 * words: how much of the corpus, then how replies are released.
 */
function levelAnswerTerms(level, overview) {
  const answer = accessRules(level, overview).answer;
  const reach = (reachSummary({ answer }, overview) ?? t("access.devices.level.noSources")).toLowerCase();
  const release = answer.release.mode === "unreviewed"
    ? t("access.devices.level.unreviewed")
    : t("access.devices.level.reviewedUnder", { policy: answerPrivacySummary(answer, overviewPolicies(overview)) });
  return `${reach}, ${release}`;
}

/**
 * The access level whose Answer rule applies to what an integration asks over
 * `/answer`: the sources its answers may use, and the privacy policy that
 * reviews them. Only levels with Answer are offered. An integration on no
 * level — or on one that is gone or lost Answer — has its questions refused,
 * and the card says so until the operator chooses.
 *
 * A revoked integration keeps its level so a repair brings it back there. It
 * cannot be put on another one, so its card shows the level as text with a
 * single action that takes it off.
 */
function DeviceAccessSection({ device, overview, onSave }) {
  const current = device.accessLevelId ?? "";
  const revoked = device.revokedAt != null;
  const levels = answerLevelsOf(overview);
  const chosen = levels.find((level) => level.id === current);
  const missing = current !== "" && !chosen;
  const [pending, setPending] = useState(null);
  const [saveError, setSaveError] = useState(null);

  async function save(next) {
    const level = levels.find((candidate) => candidate.id === next);
    setPending(next);
    setSaveError(null);
    try {
      await onSave(device.id, level ? level.id : null, level?.revision);
    } catch (e) {
      setSaveError(DEVICE_LEVEL_REFUSALS[e?.serverMessage] ?? errorMessage(e, t("access.devices.level.saveError")));
    } finally {
      setPending(null);
    }
  }

  const control = revoked
    ? html`
        <span class="devices-access-level-name">${chosen ? chosen.name : t("access.devices.level.unavailable")}</span>
        <button class="btn-tiny" disabled=${pending !== null} onClick=${() => save("")}>${t("access.devices.level.remove")}</button>
      `
    : html`
        <select
          aria-label=${t("access.devices.level.selectAria", { device: device.name })}
          value=${pending ?? current}
          disabled=${pending !== null}
          onChange=${(event) => save(event.currentTarget.value)}
        >
          ${missing && html`<option value=${current}>${t("access.devices.level.unavailableOption")}</option>`}
          <option value="">${t("access.devices.level.noneOption")}</option>
          ${levels.map((level) => html`<option key=${level.id} value=${level.id}>${level.name}</option>`)}
        </select>
      `;

  return html`
    <div class="devices-card-access">
      <div class="devices-access-row">
        <span class="devices-card-creds-head">${t("access.devices.level.heading")}</span>
        ${control}
        <span class="devices-muted" aria-live="polite">${pending !== null ? t("access.devices.level.saving") : ""}</span>
      </div>
      ${saveError && html`<div class="devices-banner error" role="alert">${saveError}</div>`}
      <div class="devices-muted">
        ${revoked
          ? t("access.devices.level.repairNote")
          : chosen
          ? t("access.devices.level.answersUse", { terms: levelAnswerTerms(chosen, overview) })
          : missing
            ? t("access.devices.level.missingNote")
            : t("access.devices.level.noneNote")}
        ${" "}<a
          href=${ACCESS_PATH}
          onClick=${(event) => { event.preventDefault(); navigate(ACCESS_PATH); }}
        >${t("access.devices.level.manage")}</a>
      </div>
    </div>
  `;
}

/** A UTC day, written out: "Dec 10, 2026" in English. */
function calendarDate(iso) {
  return formatDate(iso, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Renders text whose `backticked` spans are commands as inline code. */
function withInlineCode(text) {
  return text.split("`").map((part, i) => (i % 2 === 1 ? html`<code>${part}</code>` : part));
}

/**
 * One device, rendered as a card. Collapsed: kind icon, name, a single
 * plain-language status line, and a quiet kind/hostname sub-line, plus the
 * actions menu. Expanded: paired / last-seen detail, the device id, and the
 * device's credentials (tokens). Additional credentials are minted from the
 * CLI, so the card only lists and revokes them.
 */
export function DeviceCard({
  device,
  isThis,
  tokens,
  expanded,
  onToggle,
  onRevokeDevice,
  onForgetDevice,
  onRepairDevice,
  onUpdateDevice,
  health,
  healthRequesting,
  onRunHealth,
  onWithdrawRelayConsent,
  onRevokeToken,
  accessOverview,
  onSetDeviceLevel,
  managed = null,
}) {
  const d = device;
  const hostname = d.capabilities?.hostname;
  const harness =
    d.capabilities?.agentIntegration?.harness === "openclaw"
      ? "OpenClaw"
      : d.capabilities?.agentIntegration?.harness === "hermes"
        ? "Hermes"
        : null;
  const kindLabel = KIND_LABELS[d.kind] ?? d.kind;
  const phoneTransport =
    d.kind === "ios" || d.kind === "android"
      ? t("access.devices.card.notificationsSub", { transport: notificationTransportLabel(d) })
      : null;
  // How a device joined, for one that signed in with the Omnesis account.
  const joined = deviceJoinedLabel(d.enrollment);
  const sub = [kindLabel, hostname || harness, phoneTransport, joined].filter(Boolean).join(" · ");
  const revoked = Boolean(d.revokedAt);
  const needsPairing = revoked && Boolean(d.needsPairing);
  const activeNow = !revoked && (isThis || d.online);
  // A managed harness can be paired, online, ingesting transcripts, and still
  // unable to read the corpus: that authority is a separate OAuth grant whose
  // ticket expires from disuse. Nothing else on this card would say so.
  const needsReauthorization =
    !revoked && d.agentAuthorization?.status === "needs-reauthorization";
  // A device that pins the gateway's exact certificate cannot follow its
  // renewal; the gateway names it before the renewal and after it. An
  // integration that an update lets follow the renewal is offered that update
  // here, while the certificate it trusts is still served.
  const tlsTrust = revoked ? null : (d.tlsTrust ?? null);
  const managedNote = keepsDevicePaired(managed, d.id) ? managedReason(managed) : "";

  return html`
    <div id=${`device-${d.id}`} class=${`devices-card ${expanded ? "expanded" : ""} ${isThis ? "is-this" : ""} ${revoked ? "revoked" : ""} ${needsPairing ? "needs-pairing" : ""} ${activeNow ? "online" : "offline"}`}>
      <div class="devices-card-head">
        <button class="devices-card-toggle" aria-expanded=${expanded} onClick=${() => onToggle(d.id)}>
          <span class="devices-card-icon"><${KindIcon} kind=${d.kind} /></span>
          <span class="devices-card-main">
            <span class="devices-card-titlerow">
              <span class="devices-card-name">${d.name}</span>
              ${isThis && html`<span class="devices-card-badge">${t("access.devices.card.thisDevice")}</span>`}
              <${DeviceConnectionPill} path=${d.connectionPath} revoked=${revoked} />
              ${revoked && html`<span class=${`devices-card-badge ${needsPairing ? "needs-pairing" : "revoked"}`}>${needsPairing ? t("access.devices.card.needsRepair") : t("access.devices.card.revoked")}</span>`}
              ${!revoked && versionChip(d)}
              ${!revoked && updateChip(d)}
              ${needsReauthorization && html`<span class="devices-card-badge revoked">${t("access.devices.card.needsReauth")}</span>`}
              ${tlsTrust?.status === "stranded" && html`<span class="devices-card-badge needs-pairing">${t("access.devices.card.certChanged")}</span>`}
              ${tlsTrust?.status === "pinned-renews" && html`<span class="devices-card-badge revoked">${t("access.devices.card.pinnedCert")}</span>`}
            </span>
            <span class="devices-card-sub">${sub}</span>
          </span>
          <span class=${`devices-card-status ${activeNow ? "online" : "offline"}`}>
            <span class="devices-status-dot"></span>${statusLine(d, isThis)}
          </span>
          <span class="devices-card-chevron" aria-hidden="true">${expanded ? "▾" : "▸"}</span>
        </button>
        <div class="devices-card-menu">
          <${DeviceActionMenu}
            revoked=${revoked}
            onRepair=${d.kind === "portal" ? null : () => onRepairDevice(d)}
            repairDisabled=${activeNow}
            onRevoke=${() => onRevokeDevice(d)}
            onForget=${() => onForgetDevice(d.id, d.name)}
            onUpdate=${onUpdateDevice ? () => onUpdateDevice(d) : null}
            managedReason=${managedNote}
          />
        </div>
      </div>
      ${expanded && html`
        <div class="devices-card-body">
          ${managedNote && html`<p class="devices-card-managed">${managedNote}</p>`}
          <div class="devices-card-meta">
            <span>${t("access.devices.card.paired", { time: relativeTime(d.pairedAt) })}</span>
            <span class="devices-card-meta-sep">·</span>
            <span>${t("access.devices.card.lastActivity", { time: isThis ? t("access.devices.card.now") : d.lastSeenAt ? relativeTime(d.lastSeenAt) : t("access.devices.card.notRecorded") })}</span>
            <code class="devices-card-id">${d.id}</code>
          </div>
          <${DeviceSignIn} enrollment=${d.enrollment} />
          ${needsPairing && html`
            <div class="devices-card-repair">
              ${t("access.devices.card.repairHint")}
              <code>omnesis devices repair ${d.name}</code>
            </div>
          `}
          ${tlsTrust && html`
            <div class="devices-card-repair">
              ${tlsTrust.status === "stranded"
                ? t("access.devices.card.tlsStranded", { date: calendarDate(tlsTrust.rotatedAt) })
                : t("access.devices.card.tlsPinned", { date: calendarDate(tlsTrust.renewsAt) })}
              ${withInlineCode(tlsTrust.remedy)}
              ${tlsTrust.status === "pinned-renews" && tlsTrust.updateFollows && onUpdateDevice && html`
                <div class="devices-card-repair-action">
                  <button class="btn-tiny" onClick=${() => onUpdateDevice(d)}>${t("access.devices.card.updateNow")}</button>
                </div>
              `}
            </div>
          `}
          <${DeviceHealth}
            health=${health}
            deviceName=${d.name}
            requesting=${healthRequesting}
            onRun=${() => onRunHealth(d.id)}
          />
          ${(d.kind === "ios" || d.kind === "android") && html`
            <div class="devices-card-notifications">
              <div class="devices-card-creds-head">${t("access.devices.card.notifications")}</div>
              <div class="devices-notification-row">
                <span>${t("access.devices.card.transport")}</span>
                <strong>${notificationTransportLabel(d)}</strong>
              </div>
              ${d.relayConsent && html`
                <div class="devices-relay-consent">
                  <div>
                    <strong>${t("access.devices.card.relayAllowed")}</strong>
                    <span class="devices-muted">
                      ${d.relayConsent.appId} · ${t("access.devices.card.approved", { time: relativeTime(d.relayConsent.grantedAt) })}
                    </span>
                  </div>
                  <button
                    class="btn-tiny danger"
                    onClick=${() => onWithdrawRelayConsent(d)}
                  >${t("access.devices.card.withdraw")}</button>
                </div>
              `}
              ${!d.relayConsent && (d.pushPlan?.reasonCode ?? d.pushPlanReasonCode) === "relay-disabled" && html`
                <div class="devices-muted">${t("access.devices.card.relayWaiting")}</div>
              `}
            </div>
          `}
          ${accessOverview &&
          onSetDeviceLevel &&
          d.kind === "integration" &&
          (!revoked || d.accessLevelId) &&
          html`
            <${DeviceAccessSection} device=${d} overview=${accessOverview} onSave=${onSetDeviceLevel} />
          `}
          <div class="devices-card-creds">
            <div class="devices-card-creds-head">${t("access.devices.card.credentials")}</div>
            ${tokens.length === 0
              ? html`<div class="devices-muted devices-card-creds-empty">${t("access.devices.card.noTokens")}</div>`
              : tokens.map((t) => html`<${TokenRow} key=${t.id} token=${t} onRevoke=${onRevokeToken} managedReason=${managedNote} />`)}
            <div class="devices-muted devices-card-creds-hint">
              ${tRich("access.devices.card.extraCreds", {
                cmd: html`<code>omnesis tokens create --device ${"<device>"} --scopes …</code>`,
              })}
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}

/**
 * What the gateway says, on a browser code, about the certificate the
 * extension will meet (`browserCertificate`, judged by the gateway's
 * `tls-lifecycle/browser-trust.ts`; the CLI prints the same words). The
 * extension can neither pin a certificate nor click through a warning, so a
 * gateway Chrome does not trust is one it can never reach: that is a warning
 * above the steps, not a footnote under them. A certificate the extension may
 * not trust everywhere is a note, as is another address to enter instead, which
 * needs no certificate set up and so carries no link; a trusted one, or an older gateway that
 * sends no verdict, shows nothing here.
 */
export function BrowserCertificateNotice({ verdict }) {
  if (!verdict || (!verdict.title && !verdict.message)) return null;
  const blocked = verdict.status === "untrusted";
  return html`
    <div
      class=${`devices-ext-cert ${blocked ? "is-blocked" : "is-note"}`}
      role=${blocked ? "alert" : "note"}
      data-status=${verdict.status}
    >
      ${verdict.title && html`<p class="devices-ext-cert-title">${verdict.title}</p>`}
      ${verdict.message && html`<p>${withInlineCode(verdict.message)}</p>`}
      ${verdict.remedy && html`<p><strong>${t("access.devices.cert.fix")}</strong>${withInlineCode(verdict.remedy)}</p>`}
      ${verdict.docsUrl && html`<p>
        <a href=${verdict.docsUrl} target="_blank" rel="noreferrer noopener">${t("access.devices.cert.setupLink")}</a>
      </p>`}
      ${blocked && html`<p class="devices-ext-cert-aside">${t("access.devices.cert.blockedAside")}</p>`}
    </div>
  `;
}

/**
 * Per-kind redeem instructions shown under a freshly minted pairing code.
 * Each device kind redeems differently, so the guidance is tailored rather
 * than a one-size-fits-all curl:
 *   - ios / android  → scannable QR (delegated to PhonePairQr)
 *   - browser        → enter the URL + code in the extension's Options page
 *                      (the extension redeems itself; nothing to run here)
 *   - agent          → `omnesis connect openclaw|hermes`
 *   - collector      → `install.sh --collector` on a bare machine, which
 *                      redeems the code and registers the service; on a
 *                      machine that already has the CLI, `omnesis pair` saving
 *                      the token where the collector reads it (a bare curl
 *                      that just prints a token wouldn't wire it up)
 *   - portal         → paste the code into the portal login screen on the new
 *                      device; the browser redeems it into a cookie session
 *                      (there is no command to run)
 *   - cli            → `omnesis pair <code>`, with a raw curl as a no-CLI
 *                      fallback
 */
export function PairInstructions({ pairResult, accessOverview = null }) {
  const code = pairResult.pairingCode;
  const isAgent = pairResult.kind === "agent";
  const asks = !isPhoneKind(pairResult.kind) && pairResult.kind !== "browser";
  const offered = useOfferedAddresses(code, asks);
  const [chosenUrl, setChosenUrl] = useState(null);
  useEffect(() => setChosenUrl(null), [code]);

  if (isPhoneKind(pairResult.kind)) {
    return html`<${PhonePairQr} pairingCode=${code} kind=${pairResult.kind} />`;
  }
  if (pairResult.kind === "browser") {
    // The verdict above the address is about this address, not the one in the address bar.
    const gatewayUrl = pairResult.browserCertificate?.gatewayUrl ?? location.origin;
    return html`
      <div class="devices-pair-snippet">
        <${BrowserCertificateNotice} verdict=${pairResult.browserCertificate} />
        <span class="devices-pair-label">${t("access.devices.pair.browserPrompt")}</span>
        <ul class="devices-pair-ext-steps">
          <li>${t("access.devices.pair.gatewayUrlLabel")} <${CopyValue} text=${gatewayUrl} title=${t("access.devices.qr.copyGatewayUrl")} /></li>
        </ul>
        <p class="devices-pair-ext-note">${t("access.devices.pair.browserNote")}</p>
      </div>
    `;
  }
  if (!offered.ready) {
    return html`<p class="devices-muted" aria-live="polite">${t("access.remote.summary.checking")}</p>`;
  }
  // The address this page is open at is known to work on its network, so it
  // leads where the device can use it, except where it names this computer. An
  // agent's host may be on another network, so the gateway's choice leads.
  const here = isAgent || isLoopbackOrigin(location.origin)
    ? undefined
    : offered.usable.find((option) => option.gatewayUrl === location.origin);
  const selected =
    offered.usable.find((option) => option.gatewayUrl === chosenUrl) ??
    here ??
    offered.usable.find((option) => option.gatewayUrl === offered.recommendedUrl);
  if (!selected && offered.refused.length > 0) {
    return html`
      <div class="devices-pair-snippet">
        <p class="devices-phone-error" role="alert">${t("access.devices.pair.noUsableAddress")}</p>
        <${RefusedAddresses} refused=${offered.refused} title=${t("access.devices.pair.refusedTitle")} />
        <a href=${AWAY_FROM_HOME_DOCS_URL} target="_blank" rel="noopener noreferrer">${t("access.devices.away.docsLink")}</a>
      </div>
    `;
  }
  const origin = selected?.gatewayUrl ?? location.origin;
  const pin = selected?.certificatePin;
  const address = selected && html`<${CommandAddress} offered=${offered} selected=${selected} onChoose=${setChosenUrl} isAgent=${isAgent} />`;
  const pinNote = pin && html`
    <p class="devices-pair-ext-note">${tRich("access.devices.pair.pinNote", { flag: html`<code>--trust-fingerprint</code>` })}</p>
  `;
  if (isAgent) {
    const commands = agentConnectCommands(origin, code, pin);
    return html`
      <div class="devices-pair-snippet">
        <span class="devices-pair-label">${t("access.devices.pair.agentPrompt")}</span>
        ${address}
        <div class="devices-agent-command-list">
          ${commands.map(({ label, command }) => html`
            <div class="devices-agent-command" key=${label}>
              <span class="devices-pair-label">${label}</span>
              <${CopyBlock} text=${command} title=${t("access.devices.pair.copyCommand")} />
            </div>
          `)}
        </div>
        <p class="devices-pair-ext-note">${t("access.devices.pair.agentNote")}</p>
        ${pinNote}
      </div>
    `;
  }
  if (pairResult.kind === "collector") {
    return html`
      <div class="devices-pair-snippet">
        ${address}
        <span class="devices-pair-label">${t("access.devices.pair.collectorFresh")}</span>
        <${CopyBlock} text=${`curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url ${origin}${trustFlag(pin)}`} title=${t("access.devices.pair.copyCommand")} />
        <p class="devices-pair-ext-note">${t("access.devices.pair.collectorAsks")}</p>
        <span class="devices-pair-label">${t("access.devices.pair.collectorCli")}</span>
        <${CopyBlock} text=${`omnesis pair ${code} --gateway-url ${origin} --save ~/.config/omnesis/collector-token${trustFlag(pin)}`} title=${t("access.devices.pair.copyCommand")} />
        ${pinNote}
      </div>
    `;
  }
  if (pairResult.kind === "integration") {
    const curl = redeemByCurl(origin, { pairingCode: code, kind: "integration" }, pin);
    return html`
      <div class="devices-pair-snippet">
        ${address}
        <span class="devices-pair-label">${t("access.devices.pair.integrationLabel")}</span>
        <${CopyBlock} text=${`omnesis devices redeem ${code} --gateway-url ${origin} --save ~/.config/omnesis/integration.token${trustFlag(pin)}`} title=${t("access.devices.pair.copyCommand")} />
        ${pinNote}
        ${curl && html`
          <p class="devices-pair-ext-note">${t("access.devices.pair.integrationNoCli")}</p>
          <${CopyBlock} text=${curl} title=${t("access.devices.pair.copyCommand")} />
        `}
        <p class="devices-pair-ext-note">${integrationLevelNote(pairResult, accessOverview)}</p>
      </div>
    `;
  }
  if (pairResult.kind === "portal") {
    // The portal redeems the code itself: paste it into the login screen on the
    // new device and the browser exchanges it for a cookie session. There's no
    // `omnesis pair` / curl step — those would burn the code for a raw token the
    // portal login can't use.
    return html`
      <div class="devices-pair-snippet">
        ${address}
        <span class="devices-pair-label">${t("access.devices.pair.portalPrompt")}</span>
        <ul class="devices-pair-ext-steps">
          <li>${t("access.devices.pair.portalUrlLabel")} <${CopyValue} text=${origin} title=${t("access.devices.pair.copyPortalUrl")} /></li>
        </ul>
        <p class="devices-pair-ext-note">${t("access.devices.pair.portalNote")}</p>
      </div>
    `;
  }
  const curl = redeemByCurl(origin, { pairingCode: code }, pin);
  return html`
    <div class="devices-pair-snippet">
      ${address}
      <span class="devices-pair-label">${t("access.devices.pair.cliPrompt")}</span>
      <${CopyBlock} text=${`omnesis pair ${code} --gateway-url ${origin}${trustFlag(pin)}`} title=${t("access.devices.pair.copyCommand")} />
      ${pinNote}
      ${curl && html`
        <p class="devices-pair-ext-note">${t("access.devices.pair.cliNoCli")}</p>
        <${CopyBlock} text=${curl} title=${t("access.devices.pair.copyCommand")} />
      `}
    </div>
  `;
}

/**
 * The address the instructions below it are for: a choice where the device can
 * use more than one, where the chosen one works, and why any other address is
 * not offered.
 */
function CommandAddress({ offered, selected, onChoose, isAgent }) {
  return html`
    <div class="devices-command-address">
      ${offered.usable.length > 1 && html`
        <div class="devices-host-pick">
          <label for="devices-command-address">${t(isAgent ? "access.devices.pair.agentAddressLabel" : "access.devices.pair.addressLabel")}</label>
          <select id="devices-command-address" value=${selected.gatewayUrl} onChange=${(e) => onChoose(e.target.value)}>
            ${offered.usable.map((option) => html`
              <option key=${option.gatewayUrl} value=${option.gatewayUrl}>
                ${option.label} · ${option.gatewayUrl}
              </option>
            `)}
          </select>
        </div>
      `}
      <div class="devices-phone-reach" data-reach=${selected.reach}>
        <span class="devices-phone-reach-dot" aria-hidden="true"></span>
        <p class="devices-phone-reach-summary">${selected.summary}</p>
      </div>
      ${offered.refused.length > 0 && html`
        <details class="devices-phone-alternatives">
          <summary>${t("access.devices.qr.whyNotOffered")}</summary>
          <${RefusedAddresses} refused=${offered.refused} title=${t("access.devices.pair.refusedTitle")} />
        </details>
      `}
    </div>
  `;
}

/**
 * The pair-a-device page, shown in place of the device list: pick a kind,
 * generate a code. The gateway grants the kind's canonical scopes, so there is
 * nothing else to choose here. The generated code and its per-kind redeem
 * instructions (see PairInstructions) render below the form, so a long set of
 * instructions scrolls with the page instead of overflowing a dialog.
 */
function PairPage({
  pairKind,
  onKindChange,
  accessOverview = null,
  pairLevelId = "",
  onPairLevelChange = () => {},
  pairName = "",
  onPairNameChange = () => {},
  pairResult,
  pairError = null,
  pairing,
  onPair,
  onClose,
  repairTarget,
}) {
  // The page replaces the list the operator was scrolled through, so bring its
  // heading into view and move focus there, as the Access detail pages do.
  const headingRef = useRef(null);
  useEffect(() => {
    headingRef.current?.scrollIntoView?.({ block: "nearest" });
    headingRef.current?.focus({ preventScroll: true });
  }, [repairTarget?.id]);

  return html`
    <section class="devices-pair-page" aria-labelledby="pair-page-title">
      <div class="devices-pair-page-header">
        <button type="button" class="doc-back" onClick=${onClose}>${t("access.devices.pair.back")}</button>
        <h2 id="pair-page-title" tabIndex="-1" ref=${headingRef}>
          ${repairTarget ? t("access.devices.pair.repairTitle", { name: repairTarget.name }) : t("access.devices.pair.newTitle")}
        </h2>
      </div>
      ${repairTarget && html`
        <p class="devices-pair-label">
          ${repairTarget.kind === "integration"
            ? t("access.devices.pair.repairIntegrationNote", { name: repairTarget.name })
            : t("access.devices.pair.repairOtherNote", { name: repairTarget.name })}
        </p>
      `}
      <form class="devices-pair-form" onSubmit=${onPair}>
        ${!repairTarget && html`<fieldset class="devices-kind-picker">
          <legend>${t("access.devices.pair.whatToPair")}</legend>
          <div class="devices-kind-grid">
            ${deviceKinds().map((kind) => html`<label key=${kind} class="devices-kind-option">
              <input
                type="radio"
                name="pair-kind"
                value=${kind}
                checked=${pairKind === kind}
                onChange=${() => onKindChange(kind)}
              />
              <span class="devices-kind-tile">
                <${PairKindIcon} kind=${kind} />
                <span>${KIND_LABELS[kind]}</span>
              </span>
            </label>`)}
          </div>
        </fieldset>`}
        ${!repairTarget && isPhoneKind(pairKind) && html`<${PhoneAppInstall} kind=${pairKind} />`}
        ${!repairTarget && pairKind === "integration" && html`<div class="form-group">
          <label for="pair-name">${t("access.devices.pair.nameLabel")}</label>
          <input
            id="pair-name"
            type="text"
            required
            maxlength="120"
            value=${pairName}
            onInput=${(e) => onPairNameChange(e.target.value)}
          />
        </div>`}
        ${!repairTarget && pairKind === "integration" && html`<div class="form-group">
          <label for="pair-level">${t("access.devices.pair.accessLevelLabel")}</label>
          <select id="pair-level" value=${pairLevelId} onChange=${(e) => onPairLevelChange(e.target.value)}>
            <option value="">${t("access.devices.pair.chooseLaterOption")}</option>
            ${(accessOverview ? answerLevelsOf(accessOverview) : []).map((level) => html`<option key=${level.id} value=${level.id}>${level.name}</option>`)}
          </select>
          <p class="devices-muted devices-pair-level-note">
            ${t("access.devices.pair.levelNote")}${" "}
            <a href=${ACCESS_PATH} onClick=${(event) => { event.preventDefault(); navigate(ACCESS_PATH); }}>${t("access.devices.level.manage")}</a>
          </p>
        </div>`}
        ${pairError && html`<div class="devices-banner error" role="alert">${pairError}</div>`}
        <div class="devices-pair-actions">
          <button type="submit" class="btn-primary" disabled=${pairing}>
            ${pairing ? t("access.devices.pair.generating") : repairTarget ? t("access.devices.pair.generateRepair") : t("access.devices.pair.generatePairing")}
          </button>
        </div>
      </form>

      ${pairResult && html`
        <div class="devices-pair-result">
          ${isPhoneKind(pairResult.kind)
            ? html`<p class="devices-pair-expiry">
                ${t("access.devices.pair.phoneExpires", { sec: Math.max(0, Math.floor((pairResult.expiresAt - Date.now()) / 1000)) })}
              </p>`
            : html`<div class="devices-pair-code-row">
                <span class="devices-pair-label">${t("access.devices.pair.pairingCodeLabel")}</span>
                <${CopyValue} text=${pairResult.pairingCode} title=${t("access.devices.qr.copyPairingCode")}>
                  <code class="devices-pair-code">${pairResult.pairingCode}</code>
                <//>
                <span class="devices-pair-expiry">${t("access.devices.pair.expiresIn", { sec: Math.max(0, Math.floor((pairResult.expiresAt - Date.now()) / 1000)) })}</span>
              </div>`}
          <${PairInstructions} pairResult=${pairResult} accessOverview=${accessOverview} />
          <div class="devices-pair-actions">
            <button type="button" class="btn-secondary" onClick=${onClose}>${t("access.devices.pair.done")}</button>
          </div>
        </div>
      `}
    </section>
  `;
}

/**
 * Validate a `?pair=<kind>` deep link (e.g. from the Sources extension promo)
 * against the pairable kinds. Anything unrecognised resolves to null and the
 * page behaves as if linked plainly.
 */
export function resolvePairKindRequest(pairKindRequest) {
  return DEVICE_KINDS.includes(pairKindRequest) ? pairKindRequest : null;
}

export function DevicesView({ pairKindRequest = null, focusDeviceId = null, deviceActionRequest = null, tailscaleEmbed = false } = {}) {
  const requestedPairKind = resolvePairKindRequest(pairKindRequest);
  const managed = useManagedInstallation();
  const [devices, setDevices] = useState([]);
  const [tokens, setTokens] = useState([]);
  const [doctorByDevice, setDoctorByDevice] = useState(() => new Map());
  const [doctorRequesting, setDoctorRequesting] = useState(false);
  const [showHealthProgress, setShowHealthProgress] = useState(false);
  const [doctorError, setDoctorError] = useState(null);
  const doctorRequestGeneration = useRef(0);
  const refreshSequence = useRef(0);
  const activeRefresh = useRef(null);
  const mounted = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // The kind the next pairing code is minted for. It is the only input the
  // pairing request carries: the gateway grants that kind's canonical scopes.
  const [pairKind, setPairKind] = useState(requestedPairKind ?? "cli");
  const [pairLevelId, setPairLevelId] = useState("");
  const [pairName, setPairName] = useState("");
  const [pairResult, setPairResult] = useState(null);
  // A refused pairing is shown on the page that asked for it, where it stays
  // until the operator changes the request or asks again.
  const [pairError, setPairError] = useState(null);
  const [pairing, setPairing] = useState(false);
  const pairRequestGeneration = useRef(0);

  // Confirmation state also holds action errors, independently of roster polling.
  const [confirmState, setConfirmState] = useState(null);
  const [forgetTarget, setForgetTarget] = useState(null);
  const confirmPending = useRef(false);

  // Device id backing the current portal session (from /whoami) — pins the
  // "This device" card. Null when the session isn't bound to a device.
  const [sessionDeviceId, setSessionDeviceId] = useState(null);
  // Pairing is an occasional action, so it lives behind a button that swaps
  // the device list for the pairing page — unless a `?pair=` deep link asked
  // for that page on arrival.
  const [pairPageOpen, setPairPageOpen] = useState(requestedPairKind !== null);
  // The Access overview behind the per-device access-level picker: its levels,
  // sources and policies. Best effort like the other auxiliary fetches: without
  // it the picker stays hidden and the rest of the page is unaffected.
  const [accessOverview, setAccessOverview] = useState(null);

  // A `?pair=` request that arrives without a remount (Back/Forward, or a
  // second navigation while the tab is already open) still opens the page:
  // state initializers only run on mount. Keyed on the request value, so
  // leaving the page does not refire it.
  useEffect(() => {
    if (requestedPairKind !== null) {
      setPairKind(requestedPairKind);
      setPairResult(null);
      setRepairTarget(null);
      setPairPageOpen(true);
    }
  }, [requestedPairKind]);
  const [repairTarget, setRepairTarget] = useState(null);
  // Which device cards are expanded (multiple may be open).
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  // Other paired devices are collapsed by default to keep the list compact.
  const [showOther, setShowOther] = useState(false);
  // The version every commanded device is told to reach. Fetched once — it
  // only changes when the gateway restarts on a new build. Per-device
  // dispositions ride on the device rows themselves, so the poll below costs
  // no extra request.
  const [updateTarget, setUpdateTarget] = useState(null);

  function applyDoctorResponse(response) {
    setDoctorByDevice(
      new Map((response?.devices ?? []).map((deviceHealth) => [deviceHealth.deviceId, deviceHealth])),
    );
  }

  async function refresh({ passive = false } = {}) {
    if (!mounted.current) return;
    // A slow read keeps its deadline: the three-second poll must not repeatedly
    // replace it before it can answer. Changes still replace an older snapshot.
    if (passive && activeRefresh.current && !activeRefresh.current.signal.aborted) return;
    activeRefresh.current?.abort();
    const controller = new AbortController();
    activeRefresh.current = controller;
    const sequence = ++refreshSequence.current;
    const doctorGeneration = doctorRequestGeneration.current;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 10_000);
    try {
      const [d, t, doctorResult] = await Promise.all([
        listDevices(controller.signal),
        listTokens(undefined, controller.signal),
        getFleetDoctor(controller.signal).then(
          (value) => ({ value, error: null }),
          (error) => ({ value: null, error }),
        ),
      ]);
      if (sequence !== refreshSequence.current) return;
      if (controller.signal.aborted) throw new Error("Request aborted");
      setDevices(d.items || []);
      setTokens(t.items || []);
      if (doctorResult.value && doctorGeneration === doctorRequestGeneration.current) {
        applyDoctorResponse(doctorResult.value);
      }
      if (doctorGeneration === doctorRequestGeneration.current) {
        setDoctorError(
          doctorResult.error
            ? timedOut
              ? "Health status: The gateway didn't answer in time."
              : `Health status: ${String(doctorResult.error.message || doctorResult.error)}`
            : null,
        );
      }
      setError(null);
    } catch (e) {
      if (sequence === refreshSequence.current)
        setError(timedOut ? "The gateway didn't answer in time. Check the connection and try again." : String(e.message || e));
    } finally {
      clearTimeout(timeout);
      controller.abort();
      if (activeRefresh.current === controller) activeRefresh.current = null;
      if (sequence === refreshSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    refresh();
    // Best effort, and deliberately not fatal: without it the update actions
    // are simply absent, which is a far better failure than a Devices page
    // that cannot list devices.
    fleetUpdateTarget()
      .then((res) => setUpdateTarget(res.targetVersion))
      .catch(() => setUpdateTarget(null));
    return () => {
      mounted.current = false;
      refreshSequence.current += 1;
      const controller = activeRefresh.current;
      activeRefresh.current = null;
      controller?.abort();
    };
  }, []);
  useVisiblePoll(() => refresh({ passive: true }), 3000);

  useEffect(() => {
    (async () => {
      try {
        const me = await whoami();
        setSessionDeviceId(me?.deviceId ?? null);
      } catch {
        // Non-fatal — without it we just don't pin a "This device" card.
      }
    })();
  }, []);

  async function refreshAccessOverview() {
    if (!mounted.current) return;
    try {
      const next = await getAccessOverview();
      if (mounted.current) setAccessOverview(next);
    } catch {
      // Non-fatal — without the overview the access-level picker stays hidden.
    }
  }

  useEffect(() => {
    refreshAccessOverview();
  }, []);
  // Levels change on the Access page, possibly in another tab: re-read them
  // now and then, and at once when a device names a level this page has not
  // seen, so the picker never calls a new level removed.
  useVisiblePoll(refreshAccessOverview, 30_000);
  const unknownLevelKey = accessOverview
    ? devices
        .map((d) => d.accessLevelId)
        .filter((id) => id && !(accessOverview.levels ?? []).some((level) => level.id === id))
        .sort()
        .join(",")
    : "";
  const checkedUnknownRef = useRef("");
  useEffect(() => {
    if (!unknownLevelKey || unknownLevelKey === checkedUnknownRef.current) return;
    checkedUnknownRef.current = unknownLevelKey;
    refreshAccessOverview();
  }, [unknownLevelKey]);

  // The level list is re-read whether or not the save went through: a refusal
  // for a stale revision is fixed by choosing again from the current one.
  async function handleSetDeviceLevel(deviceId, levelId, expectedLevelRevision) {
    try {
      await setDeviceAccessLevel(deviceId, levelId, expectedLevelRevision);
    } finally {
      await Promise.all([refresh(), refreshAccessOverview()]);
    }
  }

  // A link that names a device (`?device=<id>`) opens its card — and the
  // "Other devices" group it may sit in — and scrolls to it, once, as soon as
  // the device has loaded.
  const focusedRef = useRef(null);
  useEffect(() => {
    if (!focusDeviceId || focusedRef.current === focusDeviceId) return;
    if (!devices.some((d) => d.id === focusDeviceId)) return;
    focusedRef.current = focusDeviceId;
    setExpandedIds((prev) => new Set(prev).add(focusDeviceId));
    setShowOther(true);
    setTimeout(() => {
      document.getElementById(`device-${focusDeviceId}`)?.scrollIntoView?.({ block: "center" });
    }, 0);
  }, [focusDeviceId, devices]);

  // Consume action links before opening a flow, so refresh and polling cannot
  // mint another code or reopen a dismissed confirmation.
  const deviceActionRef = useRef(null);
  useEffect(() => {
    if (!deviceActionRequest) {
      deviceActionRef.current = null;
      return;
    }
    if (loading || !focusDeviceId || !["repair", "forget"].includes(deviceActionRequest)) return;
    const key = `${focusDeviceId}:${deviceActionRequest}`;
    if (deviceActionRef.current === key) return;
    deviceActionRef.current = key;
    replaceRoute(`${DEVICES_PATH}?device=${encodeURIComponent(focusDeviceId)}`);
    const device = devices.find((d) => d.id === focusDeviceId);
    if (!device) {
      setError("This device is no longer available.");
      return;
    }
    if (deviceActionRequest === "forget") {
      handleForgetDevice(device.id, device.name);
    } else if (device.kind !== "portal" && (device.revokedAt || !device.online)) {
      openRepairPage(device);
      handlePair(null, device);
    } else {
      setError("This device cannot be repaired. Stop or revoke it first; browser sessions must be paired again.");
    }
  }, [deviceActionRequest, focusDeviceId, loading, devices]);

  function toggleExpand(id) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handlePair(e, target = repairTarget) {
    e?.preventDefault();
    const generation = ++pairRequestGeneration.current;
    setPairResult(null);
    setPairError(null);
    setPairing(true);
    try {
      // Other than an integration, the device names itself at redeem;
      // `omnesis devices rename` changes the display name afterwards.
      const kind = target?.kind ?? pairKind;
      // An integration's access level is chosen with its code, from this portal session.
      const level =
        kind === "integration" && !target && accessOverview
          ? answerLevelsOf(accessOverview).find((candidate) => candidate.id === pairLevelId)
          : undefined;
      // An integration is named for what it is; other kinds name themselves at redeem.
      const name = kind === "integration" && !target ? pairName.trim() : "";
      const res = await pairDevice({
        kind,
        ...(target ? { repairDeviceId: target.id } : {}),
        ...(name ? { name } : {}),
        ...(level ? { accessLevelId: level.id } : {}),
      });
      // Stash `kind` on the result so the UI knows whether to render the
      // iOS QR flow vs. the curl snippet.
      if (pairRequestGeneration.current === generation) {
        // A repaired integration comes back on the level it kept.
        setPairResult({ ...res, kind, repair: !!target, accessLevelId: level?.id ?? target?.accessLevelId ?? null });
      }
    } catch (e) {
      if (pairRequestGeneration.current === generation) {
        setPairError(sentence(errorMessage(e, t("access.devices.pair.generateError"))));
      }
    }
    if (pairRequestGeneration.current === generation) setPairing(false);
  }

  function handleRevokeDevice(device) {
    const corpusImpact = deviceCorpusCredentialImpact(device);
    // A device that joined by signing in can also take its sign-in's trust with it.
    const signIn = !device.revokedAt ? deviceSignIn(device.enrollment) : null;
    const choice = { stopTrusting: false };
    setConfirmState({
      title: t("access.devices.revoke.title", { name: device.name }),
      body: html`<${DeviceRevocationImpact} device=${device} />
        ${signIn && html`<${StopTrustingSignIn} signIn=${signIn} choice=${choice} />`}`,
      confirmLabel: t("access.devices.revoke.confirm"),
      destructive: true,
      onConfirm: async () => {
        try {
          await revokeDevice(device.id, corpusImpact.fingerprint);
        } catch (e) {
          setError(String(e.message || e));
          return;
        }
        if (signIn && choice.stopTrusting) {
          try {
            await stopTrustingSignIn(signIn.id);
          } catch (e) {
            setError(t("access.devices.revoke.stillTrusts", { label: signIn.label, error: e.message || e }));
          }
        }
        await refresh();
      },
    });
  }

  function handleForgetDevice(id, name) {
    setForgetTarget({ id, name });
  }

  function handleWithdrawRelayConsent(device) {
    setConfirmState({
      title: t("access.devices.withdraw.title", { name: device.name }),
      body: t("access.devices.withdraw.body"),
      confirmLabel: t("access.devices.withdraw.confirm"),
      destructive: true,
      onConfirm: async () => {
        try {
          await withdrawRelayPushConsent(device.id);
          await refresh();
        } catch (e) {
          setError(String(e.message || e));
        }
      },
    });
  }

  async function handleRunHealth(deviceIds) {
    doctorRequestGeneration.current += 1;
    setShowHealthProgress(true);
    setDoctorError(null);
    setDoctorRequesting(true);
    try {
      const response = await requestFleetDoctor(deviceIds);
      // Any GET that overlapped the mutation may describe the prior run.
      doctorRequestGeneration.current += 1;
      applyDoctorResponse(response);
      setDoctorError(null);
    } catch (e) {
      // Invalidate a GET poll that began during this request before exposing
      // the failure; its older success must not erase the action error.
      doctorRequestGeneration.current += 1;
      setDoctorError(String(e.message || e));
    } finally {
      setDoctorRequesting(false);
    }
  }

  /**
   * Ask one device to update itself. The version diff is in the prompt: an
   * update replaces the build a machine is running, so the operator confirms
   * the exact transition rather than an unspecified "update".
   */
  function handleUpdateDevice(device) {
    askToUpdate([device], t("access.devices.update.oneTitle", { name: device.name, target: updateTarget }), t("access.devices.update.oneConfirm"));
  }

  /** Ask every device the gateway would command and that is behind. */
  function handleUpdateAll(behind) {
    askToUpdate(
      behind,
      t(behind.length === 1 ? "access.devices.update.allTitleOne" : "access.devices.update.allTitleMany", { count: behind.length, target: updateTarget }),
      t("access.devices.update.allConfirm"),
    );
  }

  /**
   * Confirm, then command.
   *
   * The diff shown is the polled list, which is at most a few seconds old.
   * That is safe to approve against because the gateway re-derives every id
   * it is sent against its own dispositions, so an approval given on a stale
   * row cannot command something the gateway would refuse — and the outcomes
   * it returns are shown rather than discarded, so a device that refuses says
   * so here rather than silently.
   */
  function askToUpdate(targets, title, confirmLabel) {
    setConfirmState({
      title,
      // The diff is the point of the prompt, so it is rendered as lines rather
      // than joined into a paragraph — a run-on list is not a version diff.
      body: html`
        <ul class="devices-update-list">
          ${targets.map(
            (d) =>
              html`<li key=${d.id}>
                ${d.name}: ${d.version ?? t("access.devices.update.unknown")} → ${updateTarget}${d.online
                  ? ""
                  : t("access.devices.update.offlineNote")}
              </li>`,
          )}
        </ul>
        <p>
          ${tRich("access.devices.update.body", { cmd: html`<code>omnesis update</code>` })}
        </p>
      `,
      confirmLabel,
      destructive: false,
      onConfirm: async () => {
        try {
          const res = await requestFleetUpdate(targets.map((d) => d.id));
          const refused = (res.devices || []).filter(
            (o) => o.state === "refused" || o.state === "failed",
          );
          setError(
            refused.length > 0
              ? refused.map((o) => `${o.name}: ${o.detail ?? o.state}`).join(" · ")
              : null,
          );
          await refresh();
        } catch (e) {
          setError(String(e.message || e));
        }
      },
    });
  }

  function handleRevokeToken(id) {
    setConfirmState({
      title: t("access.devices.revokeToken.title"),
      body: t("access.devices.revokeToken.body"),
      confirmLabel: t("access.devices.revoke.confirm"),
      destructive: true,
      onConfirm: async () => {
        try { await revokeTokenById(id); await refresh(); }
        catch (e) { setError(String(e.message || e)); }
      },
    });
  }

  // Group tokens by device id, newest first within each group. The
  // Tokens render under their device's card, grouped here by device id.
  const tokensByDevice = useMemo(() => {
    const out = new Map();
    for (const t of tokens) {
      if (!out.has(t.deviceId)) out.set(t.deviceId, []);
      out.get(t.deviceId).push(t);
    }
    for (const list of out.values()) {
      list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    }
    return out;
  }, [tokens]);

  const thisDeviceId = currentDeviceIdForKind(devices, sessionDeviceId, "portal");
  const liveCount = liveConnectionCount(devices);
  const revokedTotal = revokedCount(devices);
  const needsPairingTotal = needsPairingCount(devices);
  const { thisDevice, live, other } = useMemo(
    () => groupDevices(devices, thisDeviceId),
    [devices, thisDeviceId],
  );

  const behindDevices = useMemo(
    () => updatableDevices(devices, updateTarget),
    [devices, updateTarget],
  );
  const updatableIds = useMemo(() => new Set(behindDevices.map((d) => d.id)), [behindDevices]);

  function openPairPage() {
    pairRequestGeneration.current += 1;
    setRepairTarget(null);
    setPairResult(null);
    setPairError(null);
    setPairPageOpen(true);
  }

  function openRepairPage(device) {
    pairRequestGeneration.current += 1;
    setRepairTarget(device);
    setPairResult(null);
    setPairError(null);
    setPairPageOpen(true);
  }

  function closePairPage() {
    pairRequestGeneration.current += 1;
    setPairing(false);
    setPairPageOpen(false);
    // Drop a `?pair=` deep link from the address bar, so a refresh shows the
    // list the operator went back to rather than reopening the pairing page.
    if (requestedPairKind !== null) replaceRoute(DEVICES_PATH);
  }

  // One card, shared across the This device / Live / Other groups.
  const renderCard = (d) =>
    html`<${DeviceCard}
      key=${d.id}
      device=${d}
      isThis=${d.id === thisDeviceId}
      tokens=${tokensByDevice.get(d.id) ?? []}
      expanded=${expandedIds.has(d.id)}
      onToggle=${toggleExpand}
      onRevokeDevice=${handleRevokeDevice}
      onForgetDevice=${handleForgetDevice}
      onRepairDevice=${openRepairPage}
      onUpdateDevice=${updatableIds.has(d.id) ? handleUpdateDevice : null}
      health=${doctorByDevice.get(d.id)}
      healthRequesting=${doctorRequesting}
      onRunHealth=${(id) => handleRunHealth([id])}
      onWithdrawRelayConsent=${handleWithdrawRelayConsent}
      onRevokeToken=${handleRevokeToken}
      accessOverview=${accessOverview}
      onSetDeviceLevel=${handleSetDeviceLevel}
      managed=${managed}
    />`;

  return html`
    <div class="devices-view">
      ${pairPageOpen
        ? html`
          <${PairPage}
            pairKind=${pairKind}
            onKindChange=${(kind) => {
              setPairKind(kind);
              setPairResult(null);
              setPairError(null);
            }}
            accessOverview=${accessOverview}
            pairLevelId=${pairLevelId}
            onPairLevelChange=${(levelId) => {
              setPairLevelId(levelId);
              setPairResult(null);
              setPairError(null);
            }}
            pairName=${pairName}
            onPairNameChange=${(value) => {
              setPairName(value);
              setPairResult(null);
              setPairError(null);
            }}
            pairResult=${pairResult}
            pairError=${pairError}
            pairing=${pairing}
            onPair=${handlePair}
            onClose=${closePairPage}
            repairTarget=${repairTarget}
          />
        `
        : html`
          <div class="devices-header">
            <div>
              <p class="devices-subtitle">${t("access.devices.subtitle")}</p>
              ${updateTarget && html`
                <p class="devices-gateway-version">${tRich("access.devices.gatewayVersion", { version: html`<strong>${updateTarget}</strong>` })}</p>
              `}
            </div>
            <div class="devices-header-right">
              <div class="devices-summary">
                <span class="devices-stat">${tRich(devices.length === 1 ? "access.devices.statDevicesOne" : "access.devices.statDevicesMany", { count: html`<strong>${devices.length}</strong>` })}</span>
                <span class="devices-stat-sep">·</span>
                <span class="devices-stat"><span class="devices-online-dot"></span>${t(liveCount === 1 ? "access.devices.statLiveOne" : "access.devices.statLiveMany", { count: liveCount })}</span>
                ${revokedTotal > 0 && html`
                  <span class="devices-stat-sep">·</span>
                  <span class=${`devices-stat ${needsPairingTotal > 0 ? "needs-pairing" : ""}`}
                    title=${needsPairingTotal > 0
                      ? t("access.devices.statRevokedTitleNeedsRepair")
                      : t("access.devices.statRevokedTitle")}>
                    ${t("access.devices.statRevoked", { count: revokedTotal })}${needsPairingTotal > 0 ? t("access.devices.statAwaitingRepair", { count: needsPairingTotal }) : ""}
                  </span>
                `}
              </div>
              <button
                class="btn-secondary"
                disabled=${loading || doctorRequesting}
                onClick=${() => handleRunHealth()}
              >${doctorRequesting ? t("access.devices.health.requesting") : t("access.devices.runHealthChecks")}</button>
              ${behindDevices.length > 0 && html`
                <button
                  class="btn-secondary"
                  title=${t("access.devices.updateAllTitle", { target: updateTarget })}
                  onClick=${() => handleUpdateAll(behindDevices)}
                >${t("access.devices.updateAllBtn", { count: behindDevices.length })}</button>
              `}
              <button class="btn-primary devices-pair-btn" onClick=${openPairPage}>${t("access.devices.pairDeviceBtn")}</button>
            </div>
          </div>

          <${WaitingDevices} tailscaleEmbed=${tailscaleEmbed} />
          ${error && html`<div class="devices-banner error" role="alert">
            <span>${error}</span>
            <button type="button" class="btn-secondary" onClick=${() => refresh()}>${t("access.devices.tryAgain")}</button>
          </div>`}
          ${doctorError && html`<div class="devices-banner error">${doctorError}</div>`}
          ${showHealthProgress && !doctorError && html`
            <${FleetHealthProgress} healthByDevice=${doctorByDevice} requesting=${doctorRequesting} />
          `}

          ${loading
            ? html`<${Loading} variant="cards" label=${t("access.devices.loading")} />`
            : devices.length === 0
              ? html`<div class="devices-empty">
                  ${t("access.devices.empty")}
                  <button class="btn-tiny" onClick=${openPairPage}>${t("access.devices.pairFirstBtn")}</button>
                </div>`
              : html`
                <div class="devices-groups">
                  ${thisDevice && html`
                    <section class="devices-group">
                      <h2 class="devices-group-title">${t("access.devices.groupThis")}</h2>
                      <div class="devices-cards">${renderCard(thisDevice)}</div>
                    </section>
                  `}
                  <section class="devices-group">
                    <h2 class="devices-group-title">
                      ${t("access.devices.groupLive")} ${live.length > 0 ? html`<span class="devices-count">${live.length}</span>` : null}
                    </h2>
                    ${live.length === 0
                      ? html`<div class="devices-muted devices-group-empty">${t("access.devices.groupLiveEmpty")}</div>`
                      : html`<div class="devices-cards">${live.map(renderCard)}</div>`}
                  </section>
                  ${other.length > 0 && html`
                    <section class="devices-group devices-group-other">
                      <button
                        class="devices-group-toggle"
                        aria-expanded=${showOther}
                        onClick=${() => setShowOther((v) => !v)}
                      >
                        <span class="devices-card-chevron" aria-hidden="true">${showOther ? "▾" : "▸"}</span>
                        ${t("access.devices.groupOther")} <span class="devices-count">${other.length}</span>
                      </button>
                      ${showOther && html`<div class="devices-cards">${other.map(renderCard)}</div>`}
                    </section>
                  `}
                </div>
              `}
        `}
      ${forgetTarget && html`<${DeviceForgetDialog}
        key=${forgetTarget.id}
        device=${forgetTarget}
        onClose=${() => setForgetTarget(null)}
        onForgotten=${async () => { setForgetTarget(null); await refresh(); }}
      />`}
      <${ConfirmModal}
        open=${!!confirmState}
        title=${confirmState?.title}
        body=${html`
          ${confirmState?.body}
          ${confirmState?.error && html`<div class="devices-banner error" role="alert">${confirmState.error}</div>`}
        `}
        confirmLabel=${confirmState?.pending ? t("access.devices.working") : confirmState?.confirmLabel}
        confirmDisabled=${!!confirmState?.pending}
        cancelDisabled=${!!confirmState?.pending}
        destructive=${!!confirmState?.destructive}
        onCancel=${() => { if (!confirmPending.current) setConfirmState(null); }}
        onConfirm=${async () => {
          if (confirmPending.current || !confirmState) return;
          confirmPending.current = true;
          setConfirmState((state) => ({ ...state, pending: true, error: null }));
          try {
            await confirmState.onConfirm();
            setConfirmState(null);
          } catch (err) {
            setConfirmState((state) => ({
              ...state,
              pending: false,
              error: sentence(errorMessage(err, t("access.devices.actionFailed"))),
            }));
          } finally {
            confirmPending.current = false;
          }
        }}
      />
    </div>
  `;
}
