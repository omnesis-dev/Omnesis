// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Devices-view addition for the Omnesis account: how a device joined, for a
// device that signed in to join rather than pairing with a code or QR.

import { html } from "htm/preact";
import { t } from "../lib/i18n.js";

/**
 * How a device joined, or null when it was paired with a code or QR.
 *
 * `automatic`: the device signed in to the owner's Omnesis account and the
 * gateway let it in without asking. `approved`: it signed in the same way and a
 * person approved the request on this gateway. The sign-in method (Apple, Google or
 * passkey) is not part of the label.
 */
export function deviceJoinedLabel(enrollment) {
  if (!enrollment || typeof enrollment !== "object") return null;
  if (enrollment.method === "automatic") return t("access.enrollment.automatic");
  if (enrollment.method === "approved") return t("access.enrollment.approved");
  return null;
}

/**
 * The trusted sign-in a device joined with, or null when that was not recorded
 * (a device paired with a code, or one that joined before it was). `id` is the
 * id `omnesis cloud trusted-sign-ins` lists.
 */
export function deviceSignIn(enrollment) {
  if (!enrollment || typeof enrollment !== "object") return null;
  const { signIn, signInId } = enrollment;
  if (typeof signInId !== "string" || !signInId) return null;
  const labels = {
    passkey: t("access.enrollment.passkey"),
    apple: t("access.enrollment.appleAccount"),
    google: t("access.enrollment.googleAccount"),
  };
  if (typeof signIn !== "string" || !Object.hasOwn(labels, signIn)) return null;
  return { type: signIn, id: signInId, label: labels[signIn] };
}

/** The device details line naming the sign-in a device joined with. */
export function DeviceSignIn({ enrollment }) {
  const signIn = deviceSignIn(enrollment);
  if (!signIn) return null;
  return html`<div class="devices-card-meta devices-card-sign-in">
    <span>${signIn.type === "apple" ? t("access.enrollment.joinedByApple") : t("access.enrollment.joinedBy", { label: signIn.label })}</span>
    <code class="devices-card-id" title=${t("access.enrollment.idTitle")}>${signIn.id}</code>
  </div>`;
}

/**
 * The revoke dialog's optional second step: also stop trusting the sign-in the
 * device joined with. Unticked by default; `choice.stopTrusting` carries it.
 */
export function StopTrustingSignIn({ signIn, choice }) {
  return html`<label class="cloud-pairing-trust">
    <input type="checkbox" onChange=${(event) => (choice.stopTrusting = event.target.checked)} />
    <span
      >${t("access.enrollment.stopTrusting", { label: signIn.label })}
      <small
        >${t("access.enrollment.stopTrustingHint", { label: signIn.label })}</small
      >
    </span>
  </label>`;
}
