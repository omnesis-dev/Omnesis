// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  pairCloudDevice,
  type CloudDevicePairingOptions,
  type pinnedGatewayJson,
} from "./device-pairing.js";
import { authorizeAccountDesktop } from "./account-desktop-client.js";
import { readOrCreateDeviceKey } from "./device-key-file.js";
import {
  selectAccountGateway,
  snapshotExpectedAccountGateway,
  type ExpectedAccountGateway,
} from "./gateway-choice-client.js";
import { relayOrigin } from "./network.js";
import type { SecretFileOptions } from "@omnesis/core";
import type { GatewayChoice } from "./gateway-directory.js";

/** Browser sign-in only requests enrollment. Trusted gateway approval and code comparison issue the data credential. */
export async function pairAccountDevice(
  options: CloudDevicePairingOptions & {
    relayUrl: string;
    expectedGateway?: ExpectedAccountGateway;
    /** A desktop that already showed the directory must recheck its selection even on a single result. */
    confirmSingleGateway?: boolean;
    deviceKeyFile: string;
    deviceKeySecretOptions?: SecretFileOptions;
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
  const paired = await pairCloudDevice(options, {
    gatewayJson: dependencies.gatewayJson,
    wait: dependencies.wait,
    deviceKey: await (dependencies.readDeviceKey ?? readOrCreateDeviceKey)(
      options.deviceKeyFile,
      options.deviceKeySecretOptions,
    ),
    discover: async (request, signal) => {
      const discovery = await (dependencies.authorize ?? authorizeAccountDesktop)(
        {
          relayUrl: relay.href,
          nonce: request.enrollmentNonce!,
          kind: request.kind,
          name: request.name,
          signal,
          onConnectCode: options.onConnectCode,
        },
        { fetch: dependencies.fetch },
      );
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
  });
  return { ...paired, ...(homeName ? { homeName } : {}) };
}
