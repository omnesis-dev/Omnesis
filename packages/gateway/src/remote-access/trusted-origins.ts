// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway's addresses that present a publicly trusted certificate other
 * than the one the gateway serves on its own port: its Omnesis address, this
 * computer's Tailscale name while Tailscale forwards it here, and the
 * gateway's own Tailscale device. Each comes from what the gateway knows of
 * its own setup, never from a request.
 */

import { createLogger } from "@omnesis/core";
import type {
  RelayPairingAddress,
  TailnetPairingAddress,
} from "../http/services/PairingQrService.js";
import type { HostTailscaleService } from "./host-tailscale.js";

const log = createLogger("gateway:remote-access:trusted-origins");

/** A caller waits no longer than this for an address to be looked up. */
const LOOKUP_WAIT_MS = 3_000;

export interface TrustedOriginSources {
  relay: () => Promise<RelayPairingAddress | null>;
  host?: Pick<HostTailscaleService, "status">;
  tailnet?: () => TailnetPairingAddress | null;
}

/**
 * Those addresses as they stand now, the most widely reachable first. One that
 * cannot be read, or not in time, is left out without holding back the others.
 */
export async function trustedOrigins(
  sources: TrustedOriginSources,
  waitMs = LOOKUP_WAIT_MS,
): Promise<string[]> {
  const found = await Promise.all([
    within(waitMs, "Omnesis", async () => {
      const relay = await sources.relay();
      return relay?.ready ? relay.origin : null;
    }),
    within(waitMs, "host Tailscale", async () => {
      const host = await sources.host?.status();
      return host?.state === "available" && host.servesGateway ? host.url : null;
    }),
    within(waitMs, "Tailscale device", async () => {
      const tailnet = sources.tailnet?.();
      return tailnet?.trusted ? tailnet.origin : null;
    }),
  ]);
  return found.filter((origin) => origin !== null);
}

async function within(
  waitMs: number,
  name: string,
  look: () => Promise<string | null>,
): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      look(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${waitMs}ms`)), waitMs);
      }),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log.warn(`Could not look up the ${name} address: ${reason}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
