// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// `omnesis cloud status` in plain text: the record of this gateway's Omnesis
// account link and remote access. The portal page shows only what a person
// acts on, so this is where the rest is read, and what is pasted when asking
// for help. It prints public facts only: no token, key or invitation is in the
// gateway's status.

import type { CloudRelayManagementStatus } from "@omnesis/cloud-relay";

/** What the gateway reports. Every field is optional here: an older gateway may omit some. */
export type CloudStatus = Partial<Omit<CloudRelayManagementStatus, "deviceEnrollment">> & {
  deviceEnrollment?: {
    policy?: string;
    confirmationNeeded?: boolean;
    trustedSignIns?: ({
      type?: string;
      id?: string;
      addedAt?: number;
      source?: string;
    } & SignInName)[];
    /** Absent from a gateway that predates confirming sign-ins on its own page. */
    confirmedSignIns?: ({ type?: string; id?: string; at?: number; via?: string } & SignInName)[];
  };
};
/**
 * A passkey's label and when it was created, as the relay lists them: shown only. Absent from a
 * gateway or relay that predates them.
 */
type SignInName = { label?: string; createdAt?: number };

function iso(value: string | number | undefined): string {
  if (value === undefined || value === "") return "not recorded";
  const date = new Date(typeof value === "number" && value < 1e12 ? value * 1000 : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "not recorded";
}

/** One printable value: status is data from the gateway, never terminal control or layout. */
function plain(value: unknown, fallback = "unknown"): string {
  return typeof value === "string" && value
    ? value.replace(/[^\x20-\x7e]+/g, " ").slice(0, 300)
    : fallback;
}

/** Whether the gateway's relay creates new accounts only with an invite. */
export function signupInviteOnly(status: { signup?: unknown } | undefined): boolean {
  const signup: unknown = status?.signup;
  return Boolean(
    signup &&
    typeof signup === "object" &&
    (signup as { inviteOnly?: unknown }).inviteOnly === true,
  );
}

/** Whether the gateway's relay creates no new accounts for now. Existing accounts still connect. */
export function signupClosed(status: { signup?: unknown } | undefined): boolean {
  const signup: unknown = status?.signup;
  return Boolean(
    signup && typeof signup === "object" && (signup as { closed?: unknown }).closed === true,
  );
}

/**
 * Who may create an account on the gateway's relay, as the gateway last read it. The gateway
 * reads it only while it is linked to no account, so a linked gateway's status says nothing.
 */
function signupLine(status: CloudStatus): string | undefined {
  if (status.account?.linked || status.google?.linked) return undefined;
  if (signupClosed(status))
    return "closed: no new account can be created for now; an account you already have still connects";
  if (signupInviteOnly(status)) return "invite only: a new account needs an invite link";
  // Saying nothing means anyone may, but only from a gateway that has a relay to ask.
  return status.serviceConfigured === true
    ? "open: anyone can create an account, no invite needed"
    : undefined;
}

/** A printable HTTPS security-check URL; no terminal controls or arbitrary navigation. */
export function dnsVerificationUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 16_384) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname !== "/_dns/v2/enroll" ||
      url.searchParams.getAll("ticket").length !== 1 ||
      !url.searchParams.get("ticket") ||
      [...url.searchParams.keys()].some((key) => key !== "ticket")
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

/** One line for a person about to create an account on an invite-only relay. */
export const INVITE_ONLY_LINE =
  "Omnesis accounts are invite-only for now. To create one, pass the invite link you were sent: omnesis cloud connect --invite <link>. An account you already have needs no invite.";

/** One line for a person about to create an account on a relay that creates none for now. */
export const SIGNUP_CLOSED_LINE =
  "Omnesis accounts are closed for now. Check https://omnesis.dev for news on when they'll reopen. An account you already have still connects: omnesis cloud connect --existing.";

const SIGN_IN_SOURCES: Record<string, string> = {
  "link-page": "signed in on the Omnesis account page",
  approval: "signed in on the Omnesis account page, trusted when a device was approved",
  "native-app": "signed in in the app, trusted when a device was approved",
  endorsed: "passkey added to the account, confirmed by a sign-in trusted here",
  countersigned: "already on the account, signed for by one of its passkeys",
};

const CONFIRMED_VIA: Record<string, string> = {
  "gateway-origin": "confirmed on this gateway's own page",
  "android-app": "confirmed in the Android app",
  "native-apple-approval": "confirmed when you approved a device signed in with Apple",
  "native-google-approval": "confirmed when a device that signed in in the app was approved",
  "admin-app-google": "confirmed from an Omnesis app paired with this gateway",
};

/**
 * One line per trusted sign-in, and per sign-in the owner confirmed on this gateway without it
 * being pinned. The id is what `omnesis cloud remove-sign-in` takes.
 */
export function trustedSignInLines(status: CloudStatus): string[] {
  const enrollment = status.deviceEnrollment;
  const confirmations = enrollment?.confirmedSignIns;
  const confirmation = (signIn: { type?: string; id?: string }) => {
    if (!confirmations) return "";
    const found = confirmations.find(
      (value) => value.type === signIn.type && value.id === signIn.id,
    );
    if (!found) return ", not confirmed on this gateway";
    return `, ${Object.hasOwn(CONFIRMED_VIA, found.via ?? "") ? CONFIRMED_VIA[found.via!] : "confirmed"} ${iso(found.at)}`;
  };
  // A passkey is named by the label its account gave it and when it was created, where known.
  const kind = (signIn: { type?: string } & SignInName) =>
    signIn.type !== "passkey"
      ? signIn.type === "apple"
        ? "Apple Account"
        : "Google account"
      : `passkey${signIn.label ? ` "${plain(signIn.label)}"` : ""}${signIn.createdAt ? `, created ${iso(signIn.createdAt)}` : ""}`;
  const pinned = enrollment?.trustedSignIns ?? [];
  return [
    ...pinned.map((signIn) => {
      const source = Object.hasOwn(SIGN_IN_SOURCES, signIn.source ?? "")
        ? SIGN_IN_SOURCES[signIn.source!]
        : "source not recorded";
      return `${plain(signIn.id)}  ${kind(signIn)}, ${source}, added ${iso(signIn.addedAt)}${confirmation(signIn)}`;
    }),
    ...(confirmations ?? [])
      .filter(
        (value) => !pinned.some((signIn) => signIn.type === value.type && signIn.id === value.id),
      )
      .map((value) => `${plain(value.id)}  ${kind(value)}${confirmation(value)}`),
  ];
}

/** The incident hold and each certificate behind it, as `omnesis cloud incidents list` prints them. */
export function incidentLines(status: CloudStatus): string[] {
  const hold = status.incidentHold;
  const incidents = status.certificateMonitor?.incidents ?? [];
  return [
    ...(hold
      ? [
          `New devices are held for approval since ${iso(hold.since)}: ${hold.certificates?.length ?? 0} unexpected certificates. Run \`omnesis cloud incidents ack\` on the gateway host once you have looked into them.`,
        ]
      : []),
    ...incidents.map(
      (incident) =>
        `name ${plain(incident.hostname)}, public key ${plain(incident.spkiFingerprint)}, certificate ${plain(incident.certificateFingerprint)}, issuer ${plain(incident.issuer)}, serial ${plain(incident.serial)}, valid ${iso(incident.validFrom)} to ${iso(incident.validTo)}, seen ${iso(incident.observedAt)}, log entry ${plain(incident.providerEntryId)}${hold?.certificates?.includes(incident.certificateFingerprint) ? ", holding new devices" : ""}`,
    ),
  ];
}

/** Every error code the gateway reports, with where it came from. */
function errors(status: CloudStatus): string[] {
  const reported: [string, unknown][] = [
    ["connect", status.connect?.error],
    ["registration", status.enrollment?.error],
    ["tunnel", status.tunnel?.lastError],
    ["certificate", status.certificate?.lastError],
    ["address", status.publicMcp?.lastError],
    ["certificate monitor", status.certificateMonitor?.lastError],
    ["service", status.serviceError],
    ["account", status.account?.lastError],
    ["google", status.google?.lastError],
  ];
  const codes = reported
    .filter(([, code]) => typeof code === "string" && code)
    .map(([source, code]) => `${plain(code)} (${source})`);
  if (status.certificate?.state === "expired") codes.push("certificate-expired (certificate)");
  if (status.certificate?.state === "expiring") codes.push("certificate-expiring (certificate)");
  if ((status.certificateMonitor?.incidents?.length ?? 0) > 0)
    codes.push("unexpected-certificate (certificate monitor)");
  if (status.incidentHold) codes.push("incident-hold (new devices)");
  return codes;
}

export function formatCloudStatus(status: CloudStatus, version?: string): string {
  const direct = status.identities?.find((identity) => identity.id === "direct");
  const monitor = status.certificateMonitor;
  const account = status.account;
  const address = status.publicMcp;
  const signIns = trustedSignInLines(status);
  const rows: [string, string][] = [
    ["Gateway version", plain(version)],
    ...(dnsVerificationUrl(status.connect?.verification?.url)
      ? [
          ["Security check", dnsVerificationUrl(status.connect?.verification?.url)!] as [
            string,
            string,
          ],
        ]
      : []),
    ["Error codes", errors(status).join(", ") || "none"],
    ...(status.notice ? [["Notice", plain(status.notice)] as [string, string]] : []),
    ...(status.unfinished
      ? [
          [
            "Connecting",
            `didn't finish${status.unfinished.error ? ` (${plain(status.unfinished.error)})` : ", it was interrupted"}. Run \`omnesis cloud connect\` to try again, or \`omnesis cloud start-over\` to discard it`,
          ] as [string, string],
        ]
      : []),
    ["Remote access", status.enabled ? "on" : "off"],
    [
      "Address",
      `${plain(address?.url, "none")} (${address?.ready ? "answering" : address?.lastError ? "not answering" : "not confirmed"})`,
    ],
    [
      "Registration",
      `${plain(status.enrollment?.state)}, gateway ID ${plain(status.gatewayId, "none")}`,
    ],
    [
      "Tunnel",
      `${plain(status.tunnel?.state)}, last connected ${iso(status.tunnel?.lastConnectedAt)}`,
    ],
    [
      "Public certificate",
      `${plain(status.certificate?.state)}, expires ${iso(status.certificate?.expiresAt)}, last renewed ${iso(status.certificate?.lastRenewedAt)}`,
    ],
    [
      "Home certificate",
      `${plain(direct?.kind)}, ${plain(direct?.state ?? status.directCertificate?.state)}, expires ${iso(direct?.expiresAt ?? status.directCertificate?.expiresAt)}${direct?.names?.length ? `, names ${direct.names.map((name) => plain(name)).join(" ")}` : ""}`,
    ],
    [
      "Certificate monitor",
      `${plain(monitor?.state, "not reported")}, last checked ${iso(monitor?.lastCompletedAt)}`,
    ],
    ...(monitor?.incidents ?? []).map((incident): [string, string] => [
      "Unexpected certificate",
      `name ${plain(incident.hostname)}, public key ${plain(incident.spkiFingerprint)}, certificate ${plain(incident.certificateFingerprint)}, issuer ${plain(incident.issuer)}, serial ${plain(incident.serial)}, valid ${iso(incident.validFrom)} to ${iso(incident.validTo)}, seen ${iso(incident.observedAt)}, log entry ${plain(incident.providerEntryId)}`,
    ]),
    [
      "Account",
      account?.linked || status.google?.linked
        ? "linked"
        : account?.pendingUnlink
          ? "unlinked here, account not updated yet"
          : "not linked",
    ],
    ...(status.incidentHold
      ? [
          [
            "Incident hold",
            `since ${iso(status.incidentHold.since)}: every new device waits for approval until \`omnesis cloud incidents ack\` on the gateway host`,
          ] as [string, string],
        ]
      : []),
    [
      "New devices",
      status.deviceEnrollment?.policy === "ask"
        ? "ask first"
        : status.deviceEnrollment?.policy === "automatic"
          ? status.deviceEnrollment.confirmationNeeded
            ? "join automatically once a sign-in is confirmed here; until then each waits for approval"
            : "join automatically with a sign-in confirmed here"
          : "not reported",
    ],
    ["Sign-ins on your account", String(signIns.length)],
    ...[signupLine(status)]
      .filter((line): line is string => line !== undefined)
      .map((line): [string, string] => ["Sign-up", line]),
    ...signIns.map((line): [string, string] => ["", line]),
    ...(status.recovery
      ? [
          [
            "Recovery receipt",
            `${plain(status.recovery.receipt)}, expires ${iso(status.recovery.expiresAt)}`,
          ] as [string, string],
        ]
      : []),
    ["Relay", plain(status.config?.relayUrl, "none")],
    ["Certificate provider", plain(status.config?.acmeDirectoryUrl, "none")],
  ];
  return (
    "Omnesis account status\n" +
    rows
      .map(([label, value]) => (label ? `  ${`${label}:`.padEnd(26)}${value}` : `    ${value}`))
      .join("\n") +
    "\n"
  );
}
