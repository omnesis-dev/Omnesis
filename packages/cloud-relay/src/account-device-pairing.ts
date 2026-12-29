// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  newPairingRequest,
  pairCloudDevice,
  type CloudDevicePairingOptions,
  type pinnedGatewayJson,
} from "./device-pairing.js";
import { authorizeAccountDesktop } from "./account-desktop-client.js";
import { createDeviceKey, readOrCreateDeviceKey, type DeviceKey } from "./device-key-file.js";
import { enrollmentNonce } from "./device-enrollment.js";
import {
  selectAccountGateway,
  snapshotExpectedAccountGateway,
  type ExpectedAccountGateway,
} from "./gateway-choice-client.js";
import { relayOrigin } from "./network.js";
import type { SecretFileOptions } from "@omnesis/core";
import type { GatewayChoice } from "./gateway-directory.js";

type Authorization = Awaited<ReturnType<typeof authorizeAccountDesktop>>;

/**
 * An account sign-in made for one device that has not chosen its library yet. It already commits
 * to that device's key, name and request, so `pairAccountDevice` can finish it without another
 * sign-in. It lives in memory only and ends with the sign-in itself.
 */
export interface PreparedAccountSignIn {
  readonly relayOrigin: string;
  readonly kind: CloudDevicePairingOptions["kind"];
  readonly name: string;
  readonly request: { requestId: string; secret: string };
  readonly deviceKey: DeviceKey;
  readonly authorization: Authorization;
}

/** Less than this left of a sign-in is not worth starting a pairing with. */
const MIN_REMAINING_MS = 30_000;

export async function signInAccountDevice(
  options: {
    relayUrl: string;
    kind: CloudDevicePairingOptions["kind"];
    name: string;
    signal: AbortSignal;
    onConnectCode?(value: { connectUrl: string; connectShortUrl?: string; code: string }): void;
  },
  dependencies: Parameters<typeof authorizeAccountDesktop>[1] & {
    authorize?: typeof authorizeAccountDesktop;
  } = {},
): Promise<PreparedAccountSignIn> {
  const { authorize = authorizeAccountDesktop, ...rest } = dependencies;
  const relay = relayOrigin(options.relayUrl);
  const request = newPairingRequest();
  const deviceKey = createDeviceKey();
  const name = options.name.trim();
  const authorization = await authorize(
    {
      relayUrl: relay.href,
      nonce: enrollmentNonce({
        ...request,
        kind: options.kind,
        name,
        devicePublicKey: deviceKey.publicKey,
      }),
      kind: options.kind,
      name,
      signal: options.signal,
      onConnectCode: options.onConnectCode,
    },
    rest,
  );
  return {
    relayOrigin: relay.origin,
    kind: options.kind,
    name,
    request,
    deviceKey,
    authorization,
  };
}

/** Browser sign-in only requests enrollment. Trusted gateway approval and code comparison issue the data credential. */
export async function pairAccountDevice(
  options: CloudDevicePairingOptions & {
    relayUrl: string;
    expectedGateway?: ExpectedAccountGateway;
    /** A desktop that already showed the directory must recheck its selection even on a single result. */
    confirmSingleGateway?: boolean;
    deviceKeyFile: string;
    deviceKeySecretOptions?: SecretFileOptions;
    /** A sign-in just made for this device; a new one is made when it can no longer be used. */
    signIn?: PreparedAccountSignIn;
    /** This computer's collector, to join with the same sign-in and approval where it can. */
    collector?: { name: string; deviceKeyFile: string };
    selectGateway(choices: readonly GatewayChoice[], signal: AbortSignal): Promise<string>;
    /** Shown beside the browser launch so a machine without one can finish on another device. */
    onConnectCode?(value: { connectUrl: string; connectShortUrl?: string; code: string }): void;
  },
  dependencies: {
    readDeviceKey?: typeof readOrCreateDeviceKey;
    authorize?: typeof authorizeAccountDesktop;
    fetch?: typeof fetch;
    gatewayJson?: typeof pinnedGatewayJson;
    wait?: (signal: AbortSignal) => Promise<void>;
  } = {},
) {
  const expectedGateway = snapshotExpectedAccountGateway(options.expectedGateway);
  const relay = relayOrigin(options.relayUrl);
  let homeName: string | undefined;
  const { signIn, collector, ...pairing } = options;
  const readDeviceKey = dependencies.readDeviceKey ?? readOrCreateDeviceKey;
  const deviceKey = await readDeviceKey(
    options.deviceKeyFile,
    options.deviceKeySecretOptions,
    signIn?.deviceKey,
  );
  // The sign-in names one key, so an install that already had another signs in with its own.
  const prepared =
    signIn &&
    signIn.relayOrigin === relay.origin &&
    signIn.kind === options.kind &&
    signIn.name === options.name.trim() &&
    signIn.deviceKey.publicKey === deviceKey.publicKey &&
    signIn.authorization.expiresAt * 1000 - signIn.authorization.clockOffsetMs >
      Date.now() + MIN_REMAINING_MS
      ? signIn
      : undefined;
  const companion = collector && {
    // Signed and sent as the gateway reads it.
    name: collector.name.trim(),
    deviceKey: await readDeviceKey(collector.deviceKeyFile, options.deviceKeySecretOptions),
  };
  const paired = await pairCloudDevice(
    { ...pairing, ...(companion ? { companion } : {}) },
    {
      gatewayJson: dependencies.gatewayJson,
      wait: dependencies.wait,
      deviceKey,
      ...(prepared ? { request: prepared.request } : {}),
      discover: async (request, signal) => {
        const discovery =
          prepared?.authorization ??
          (await (dependencies.authorize ?? authorizeAccountDesktop)(
            {
              relayUrl: relay.href,
              nonce: request.enrollmentNonce!,
              kind: request.kind,
              name: request.name,
              signal,
              onConnectCode: options.onConnectCode,
            },
            { fetch: dependencies.fetch },
          ));
        signal.throwIfAborted();
        const result = await selectAccountGateway({
          relay,
          token: discovery.discoveryToken,
          accountId: discovery.accountId,
          expiresAt: discovery.expiresAt,
          clockOffsetMs: discovery.clockOffsetMs,
          signal,
          select: options.selectGateway,
          confirmSingleGateway: options.confirmSingleGateway,
          expectedGateway,
          fetch: dependencies.fetch,
        });
        homeName = result.displayName;
        return {
          candidate: result.binding,
          identityToken: result.identityToken,
          method: "account",
          ...(discovery.signInProof ? { proof: discovery.signInProof } : {}),
        };
      },
    },
  );
  const label = homeName ? { homeName } : {};
  return {
    ...paired,
    ...label,
    ...(paired.companion ? { companion: { ...paired.companion, ...label } } : {}),
  };
}
