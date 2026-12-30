// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  browserExtensionTrust,
  type BrowserExtensionCertificate,
} from "../../tls-lifecycle/browser-trust.js";
import type { TlsLifecycleSnapshot } from "@omnesis/core";
import type { GatewayAddresses } from "../../remote-access/gateway-addresses.js";
import type { BrowserAddressTrust } from "./PairingQrService.js";

/**
 * What Chrome makes of the gateway's own certificate, for a browser code's
 * verdict (`own`) and its addresses (`trust`) alike. An address the owner
 * declared as trusted may still lead straight to that certificate, so where
 * Chrome refuses it the declared ones are asked what they present.
 */
export async function browserPairingTrust(
  snapshot: TlsLifecycleSnapshot,
  addresses: Pick<GatewayAddresses, "declared" | "presented">,
  { inContainer }: { inContainer: boolean },
): Promise<{ own: BrowserExtensionCertificate; trust: BrowserAddressTrust }> {
  const own = browserExtensionTrust(snapshot, { inContainer });
  const origins = own.reason
    ? addresses.declared().flatMap((url) => (URL.canParse(url) ? [new URL(url).origin] : []))
    : [];
  const served = await addresses.presented(origins);
  return {
    own,
    trust: {
      // A Tailscale certificate names one host; at any other address Chrome refuses it too.
      ownRefused: own.reason !== null || own.status === "trusted",
      misdeclared: new Set(
        origins.filter((origin) => {
          const met = served.get(origin);
          return met?.servedByGateway && !met.publiclyTrusted;
        }),
      ),
    },
  };
}
