// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeGatewayUrl } from "../push/pairing.js";

/** HTTPS access is optional at install time and requested when the user pairs. */
export const CAPTURE_ORIGINS = ["https://*/*"];

export function needsCapturePermissionRepair(paired: boolean, granted: boolean): boolean {
  return paired && !granted;
}

type RequestPermission = (permissions: chrome.permissions.Permissions) => Promise<boolean>;
type GetPermissions = () => Promise<chrome.permissions.Permissions>;
type RemovePermission = (permissions: chrome.permissions.Permissions) => Promise<boolean>;

/** Connection-only access does not enable capture or register content scripts. */
export async function requestAccountPermission(
  origin: string,
  request: RequestPermission = (permissions) => chrome.permissions.request(permissions),
): Promise<void> {
  const url = new URL(origin);
  if (normalizeGatewayUrl(origin) !== origin || url.hostname.includes("*")) {
    throw new Error("Connection access requires an HTTPS account or gateway address.");
  }
  // Chrome host match patterns cover every port of this one host.
  const granted = await request({ origins: [`https://${url.hostname}/*`] });
  if (!granted) throw new Error("Connection access was not granted. Allow access to sign in.");
}

export function hasCapturePermission(
  getAll: GetPermissions = () => chrome.permissions.getAll(),
): Promise<boolean> {
  return getAll().then((permissions) =>
    CAPTURE_ORIGINS.every((origin) => permissions.origins?.includes(origin) === true),
  );
}

/** Require Chrome's explicit host grant before pairing can claim capture is ready. */
export async function requestCapturePermission(
  request: RequestPermission = (permissions) => chrome.permissions.request(permissions),
): Promise<void> {
  const granted = await request({ origins: CAPTURE_ORIGINS });
  if (!granted) {
    throw new Error(
      "HTTPS page access was not granted. Omnesis needs this permission to capture pages you read.",
    );
  }
}

/** Relinquish page access after capture is explicitly unpaired. */
export function revokeCapturePermission(
  remove: RemovePermission = (permissions) => chrome.permissions.remove(permissions),
): Promise<boolean> {
  return remove({ origins: CAPTURE_ORIGINS });
}
