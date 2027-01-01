// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where Tailscale on the gateway's own computer publishes this gateway, as
 * pairing needs it: the exact origin and whether Funnel opens it to the
 * Internet, or null. Tailscale presents a publicly trusted certificate there
 * whatever certificate the gateway serves itself.
 *
 * Making a pairing code must not wait on a slow Tailscale. A lookup is waited
 * for only so long, counted from when it started, so a second request behind a
 * lookup that hangs answers at once. While Tailscale does not answer, the
 * address it gave moments ago still stands: the address list and the QR code
 * made from it are two requests, and they have to agree.
 */

import { createLogger } from "@omnesis/core";
import type { HostTailscaleService } from "./host-tailscale.js";

const log = createLogger("gateway:remote-access:serve-address");

const LOOKUP_WAIT_MS = 3_000;
/** How long an address stands in for a lookup that does not answer. */
const REMEMBERED_MS = 60_000;

/** An address Tailscale forwards to this gateway. */
export interface ServedAddress {
  origin: string;
  /** Funnel forwards it from the Internet too, not from the tailnet alone. */
  funnel: boolean;
}

export class ServeAddress {
  private pending: { startedAt: number; address: Promise<ServedAddress | null> } | null = null;
  private last: { at: number; address: ServedAddress | null } | null = null;

  constructor(
    private readonly host: Pick<HostTailscaleService, "status">,
    private readonly now: () => number = Date.now,
  ) {}

  /** The address Tailscale forwards to this gateway right now, or null when there is none. */
  async current(): Promise<ServedAddress | null> {
    const lookup = (this.pending ??= this.lookUp());
    const left = Math.max(0, lookup.startedAt + LOOKUP_WAIT_MS - this.now());
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        lookup.address,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("it did not answer in time")), left);
        }),
      ]);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      log.warn(`Could not ask Tailscale on this computer for the gateway's address: ${reason}`);
      return this.last && this.now() - this.last.at < REMEMBERED_MS ? this.last.address : null;
    } finally {
      clearTimeout(timer);
    }
  }

  private lookUp(): { startedAt: number; address: Promise<ServedAddress | null> } {
    const address = (async () => {
      const host = await this.host.status();
      const found =
        host.state === "available" && host.servesGateway
          ? { origin: host.url, funnel: host.publicGateway }
          : null;
      this.last = { at: this.now(), address: found };
      return found;
    })();
    const lookup = { startedAt: this.now(), address };
    const done = () => {
      this.pending = null;
    };
    address.then(done, done);
    return lookup;
  }
}
