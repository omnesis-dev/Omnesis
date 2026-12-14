// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { apiFetch } from "../api.js";

/**
 * One relay management call. No operation reads status; an operation is a POST
 * unless a method is named (the enrollment policy is a PUT). `stepUpAnnounced`: the control
 * already said the passkey comes next, so no note is shown before it. `signup`: a status read
 * for a page that shows how to sign up, which lets the gateway ask the relay whether new accounts
 * need an invite or are closed for now; any other status read never reaches the relay.
 */
export async function relayManagement(operation, input, signal, method = "POST", options = {}) {
  const query = !operation && options.signup ? "?signup=1" : "";
  const response = await apiFetch(`/admin/cloud-relay${operation ? `/${operation}` : ""}${query}`, {
    cache: "no-store",
    signal,
    ...(operation ? { method, body: JSON.stringify(input) } : {}),
    ...(options.stepUpAnnounced ? { stepUpAnnounced: true } : {}),
  });
  if (!response.ok) {
    let body;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const error = new Error("Couldn't update your Omnesis account settings. Check your connection and try again.");
    if (body && Object.hasOwn(ERRORS, body.code)) error.code = body.code;
    throw error;
  }
  return response.json();
}

/** Stop trusting one sign-in, by the id a device's enrollment records. */
export function stopTrustingSignIn(id) {
  return relayManagement(`trusted-sign-ins/${encodeURIComponent(id)}`, undefined, undefined, "DELETE");
}

/**
 * Tells the gateway the owner has seen that the sign-in already had an account, so its status
 * stops saying so. Never throws: an acknowledgment that didn't arrive is asked again next time.
 */
export async function acknowledgeExistingAccount() {
  try {
    await relayManagement("connect/acknowledge", {});
  } catch {
    // Nothing else depends on it.
  }
}

/** The gateway's version, or "" when it cannot be read. Never throws. */
export async function gatewayVersion() {
  try {
    const response = await apiFetch("/health", { cache: "no-store" });
    const version = response.ok ? (await response.json()).version : "";
    return typeof version === "string" && /^[\w.+-]{1,40}$/.test(version) ? version : "";
  } catch {
    return "";
  }
}

// This gateway watches public certificate logs for a certificate it did not ask for.
const CT_LATER =
  "The check for unexpected certificates could not finish. It runs again by itself. Nothing else is affected.";
const CT_BROKEN =
  "The check for unexpected certificates is not working. Remote access keeps working. Copy the details and ask for help.";
const ERRORS = {
  "account-unavailable":
    "Omnesis account sign-in is unavailable. Direct connections and QR pairing remain available.",
  "account-link-failed":
    "Couldn't connect this gateway to your Omnesis account. Try again. Existing device access is unchanged.",
  "ct-configuration-invalid": CT_BROKEN,
  "ct-provider-unavailable": CT_LATER,
  "ct-provider-refused": CT_BROKEN,
  "ct-provider-invalid": CT_LATER,
  "ct-scan-incomplete": CT_LATER,
  "ct-journal-invalid": CT_BROKEN,
  "ct-journal-write-failed": CT_BROKEN,
  "hostname-conflict":
    "Choose a different public gateway hostname. This name is already covered by the direct/default certificate.",
  "hostname-required":
    "This relay needs a public gateway hostname. Enter its HTTPS origin in custom domain settings.",
  "ca-terms-required":
    "Accept the configured certificate authority’s terms before enabling public certificates.",
  "operation-in-progress":
    "Another change is in progress. Wait for it to finish and try again.",
  "google-unavailable":
    "Google sign-in is unavailable. Remote access and QR pairing work without it.",
  "google-link-failed": "Couldn't connect with Google. Try again. Gateway access is unchanged.",
  "relay-service-unavailable":
    "This installation has no Omnesis relay service set, so Omnesis accounts aren't available. Set OMNESIS_CLOUD_RELAY_URL for the gateway, then restart it.",
  "relay-service-mismatch":
    "OMNESIS_CLOUD_RELAY_URL names a different relay service from the one this gateway is registered with. Set it back to that service, then restart the gateway.",
  "configuration-invalid": "Check the public gateway origin and certificate settings.",
  "dns-capacity":
    "Cloud gateway address capacity is temporarily full. Try connecting later. Existing gateways keep working.",
  "dns-allocation-rate":
    "New gateway setup is temporarily rate limited. Wait and try again. Existing gateways keep working.",
  "dns-verification-required":
    "Complete the security check shown by `omnesis cloud status`, then retry this gateway's setup.",
  "relay-unreachable":
    "Omnesis Relay could not be reached. Check this gateway's internet connection. It keeps trying by itself.",
  "invitation-required": "This relay requires an invitation for this gateway ID.",
  "enrollment-refused": "This gateway couldn't register with Omnesis Relay. It keeps trying by itself. If this message stays, try connecting again.",
  "tunnel-disconnected": "Remote access was interrupted. Reconnect to try again.",
  "not-allowed":
    "This Omnesis account can't connect this gateway. Nothing on this gateway changed.",
  "invite-invalid": "That invite isn't valid. Check that you pasted the whole invite link.",
  "invite-expired": "That invite has expired. Ask whoever sent it for a new one.",
  "invite-used": "That invite was already used to create an account. Ask for a new one.",
  "signup-closed":
    "Omnesis accounts are closed for now. Check omnesis.dev for news on when they'll reopen. If you already have an account, you can still connect this gateway to it.",
  "certificate-setup-failed":
    "The certificate for this gateway's address could not be prepared. The gateway tries again by itself.",
  "certificate-renewal-failed":
    "The certificate for this gateway's address could not be renewed. The gateway tries again by itself.",
  "passkey-origin-unavailable":
    "This gateway has no address of its own on Omnesis Relay, so a passkey can't be confirmed here.",
  // The same words as PASSKEY_CHECK_FAILED and PASSKEY_OTHER_ACCOUNT in gateway-passkey.js,
  // which imports this module.
  "passkey-not-confirmed": "Your gateway couldn't check that passkey. Try again.",
  "passkey-not-on-account":
    "That passkey is for a different Omnesis account. It may be from an account you deleted. Choose another passkey, or continue with Google.",
  "public-endpoint-unreachable":
    "This gateway's address does not answer from outside your home network. Check that this gateway is online. It checks again by itself.",
};
export function relayError(code) {
  return code
    ? Object.hasOwn(ERRORS, code)
      ? ERRORS[code]
      : "An operation failed. Check settings and retry."
    : "";
}
/** A calendar date such as "10 Jan 2027". Accepts ISO strings, milliseconds or Unix seconds. */
export function relayDate(value) {
  if (value === undefined || value === null || value === "") return "";
  const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
    : "";
}

/** A clock time such as "16:42", for short-lived codes. Accepts milliseconds or Unix seconds. */
export function relayClock(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return new Date(value < 1e12 ? value * 1000 : value).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function relayHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** A broker verification ticket, already checked against local broker configuration by the gateway. */
export function dnsVerificationUrl(value) {
  if (typeof value !== "string" || value.length > 16_384) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
      url.pathname === "/_dns/v2/enroll" && url.searchParams.getAll("ticket").length === 1 &&
      url.searchParams.get("ticket") && [...url.searchParams.keys()].every((key) => key === "ticket")
      ? url.href : null;
  } catch { return null; }
}

/** Whether the gateway's relay creates new accounts only with an invite. */
export function relayInviteOnly(status) {
  return status?.signup?.inviteOnly === true;
}

/** Whether the gateway's relay creates no new accounts for now. Existing accounts still connect. */
export function relaySignupClosed(status) {
  return status?.signup?.closed === true;
}

/**
 * Whether a connect failure was a refusal to create the account the person chose: a refused
 * invite, or a relay that creates none for now. Either brings back the choice of account.
 */
export function relayCreateRefused(code) {
  return typeof code === "string" && (/^invite-/.test(code) || code === "signup-closed");
}

/**
 * The invite in what the person pasted: a whole invite link, its fragment, or the bare code.
 * Null when it can't be one. The relay checks the invite itself; this only spares a round trip.
 */
export function relayInvite(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const token = text.slice(text.lastIndexOf("#") + 1);
  return token.length <= 1024 && /^[A-Za-z0-9_-]{1,200}\.[A-Za-z0-9_-]{1,700}\.[A-Za-z0-9_-]{86}$/.test(token)
    ? token
    : null;
}

/** Accept Google directly or a single-use launch on the gateway's authenticated installation service. */
export function googleAuthorizationUrl(value, installationRelayUrl) {
  const safe = relayHttpsUrl(value);
  if (!safe) throw new Error("Google authorization is unavailable.");
  const url = new URL(safe);
  if (url.origin === "https://accounts.google.com" && url.pathname === "/o/oauth2/v2/auth")
    return url.href;
  const service = relayHttpsUrl(installationRelayUrl);
  const operationIds = url.searchParams.getAll("operationId");
  const tickets = url.searchParams.getAll("ticket");
  if (
    !service ||
    url.origin !== new URL(service).origin ||
    url.pathname !== "/_relay/v2/google/browser/begin" ||
    url.hash ||
    [...url.searchParams.keys()].length !== 2 ||
    operationIds.length !== 1 ||
    tickets.length !== 1 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(operationIds[0]) ||
    !/^[A-Za-z0-9_-]{43}$/.test(tickets[0])
  )
    throw new Error("Google authorization is unavailable.");
  return url.href;
}

/**
 * Account handoffs accept only a one-use capability at the configured account authority. `method`
 * names the sign-in this page already chose, so the account page offers only that one.
 */
export function accountAuthorizationUrl(value, installationRelayUrl, method) {
  const safe = relayHttpsUrl(value),
    service = relayHttpsUrl(installationRelayUrl);
  if (!safe || !service) throw new Error("Omnesis account sign-in is unavailable.");
  const url = new URL(safe);
  if (
    url.origin !== new URL(service).origin ||
    url.pathname !== "/_relay/v3/account-browser/begin" ||
    url.hash ||
    url.searchParams.size !== 2 ||
    url.searchParams.getAll("operationId").length !== 1 ||
    url.searchParams.getAll("ticket").length !== 1 ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      url.searchParams.get("operationId"),
    ) ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get("ticket"))
  )
    throw new Error("Omnesis account sign-in is unavailable.");
  if (method !== undefined) {
    if (method !== "google" && method !== "apple" && method !== "passkey")
      throw new Error("Omnesis account sign-in is unavailable.");
    url.searchParams.set("method", method);
  }
  return url.href;
}
