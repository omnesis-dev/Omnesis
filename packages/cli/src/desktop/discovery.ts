// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DeviceSignInEnded,
  listAccountGateways,
  signInAccountDevice,
  type PreparedAccountSignIn,
} from "@omnesis/cloud-relay";
import { desktopInteractiveName } from "./enrollment.js";
import type { DesktopEnrollmentUI, DesktopGatewayChoice } from "./enrollment.js";

export type DesktopHomes =
  | { kind: "no-home" }
  | {
      kind: "homes";
      homes: readonly DesktopGatewayChoice[];
      /** Joins one of these homes without another sign-in, while it lasts. */
      signIn?: PreparedAccountSignIn;
    };

/**
 * Account sign-in discovers home computers without creating a gateway or device credential.
 * The sign-in already names the app's new device key, which is kept only once a home is chosen,
 * so joining that home needs no second one.
 * An unavailable directory throws; only a validated empty response offers first-home setup.
 */
export async function discoverDesktopHomes(
  options: {
    relayUrl: string;
    name: string;
    signal: AbortSignal;
    ui: Pick<DesktopEnrollmentUI, "openBrowser" | "connectCode">;
  },
  dependencies: {
    signIn?: typeof signInAccountDevice;
    list?: typeof listAccountGateways;
  } = {},
): Promise<DesktopHomes> {
  const relay = new URL(options.relayUrl);
  if (
    relay.protocol !== "https:" ||
    relay.username ||
    relay.password ||
    relay.search ||
    relay.hash ||
    relay.pathname !== "/"
  )
    throw new Error("Account discovery requires an HTTPS relay origin");
  options.signal.throwIfAborted();
  const signIn = await (dependencies.signIn ?? signInAccountDevice)(
    {
      relayUrl: relay.origin,
      name: desktopInteractiveName(options.name),
      kind: "cli",
      signal: options.signal,
      onConnectCode: (code) => {
        options.signal.throwIfAborted();
        options.ui.connectCode(code);
      },
    },
    { openBrowser: (url) => options.ui.openBrowser(url, options.signal) },
  );
  options.signal.throwIfAborted();
  const { authorization } = signIn;
  const expiresAt = authorization.expiresAt * 1000 - authorization.clockOffsetMs;
  if (expiresAt <= Date.now()) throw new DeviceSignInEnded("expired", "Account sign-in expired");
  const homes = await (dependencies.list ?? listAccountGateways)({
    relay,
    token: authorization.discoveryToken,
    signal: options.signal,
  });
  options.signal.throwIfAborted();
  if (expiresAt <= Date.now()) throw new DeviceSignInEnded("expired", "Account sign-in expired");
  return homes.length === 0 ? { kind: "no-home" } : { kind: "homes", homes, signIn };
}
