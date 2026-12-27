// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway's addresses a paired browser may move between. A browser accepts
 * only a certificate it trusts by itself and cannot pin one, so an address the
 * gateway knows to present anything else is left out. The list goes only to
 * paired devices, in the capture policy; it is never part of a public answer.
 */

import { createLogger } from "@omnesis/core";
import type { WebCaptureGatewayAddress } from "@omnesis/provider-web/capture-policy";
import type { SignInAddresses } from "./sign-in-addresses.js";

const log = createLogger("gateway:remote-access:browser-addresses");

/** How long the list judges pushed pages before the ways in are looked at again. */
const TTL_MS = 60_000;
/** A browser asking for its policy gets a list no older than this, so a way just set up is there. */
const ASKED_TTL_MS = 5_000;
/** A policy read waits no longer than this for a fresh list. */
const WAIT_MS = 1_500;

/** An address of the gateway, and whether browsers trust the certificate it presents. */
interface JudgedAddress {
  origin: string;
  trusted: boolean;
}

export interface BrowserAddressesOptions {
  /** Every origin of the gateway on a public DNS name. */
  addresses: Pick<SignInAddresses, "toRegister">;
  relay?: () => Promise<JudgedAddress | null>;
  /** The gateway's own Tailscale device. */
  tailnet?: () => JudgedAddress | null;
  now?: () => number;
  waitMs?: number;
}

export class BrowserAddresses {
  private known: { list: WebCaptureGatewayAddress[]; at: number } | null = null;
  private looking: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: BrowserAddressesOptions) {
    this.now = options.now ?? Date.now;
  }

  /**
   * The list as last looked up, at once; a stale one is looked up again behind
   * it. Undefined until the first look succeeded, which is not the same as none.
   */
  current(): WebCaptureGatewayAddress[] | undefined {
    if (this.olderThan(TTL_MS)) void this.lookUp();
    return this.known?.list;
  }

  /** Bring a stale list up to date, waiting a bounded time for it. */
  async refresh(): Promise<void> {
    if (!this.olderThan(ASKED_TTL_MS)) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.lookUp(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.options.waitMs ?? WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  private olderThan(ms: number): boolean {
    return this.known === null || this.now() - this.known.at >= ms;
  }

  private lookUp(): Promise<void> {
    this.looking ??= this.list()
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        log.warn(`Could not look up the addresses browsers can use: ${reason}`);
        // A passing failure must not make browsers forget the way they are using.
        return this.known?.list;
      })
      .then((list) => {
        if (list) this.known = { list, at: this.now() };
      })
      .finally(() => {
        this.looking = null;
      });
    return this.looking;
  }

  private async list(): Promise<WebCaptureGatewayAddress[]> {
    const [origins, relay] = await Promise.all([
      this.options.addresses.toRegister(),
      this.options.relay?.() ?? null,
    ]);
    const tailnet = this.options.tailnet?.() ?? null;
    const untrusted = [relay, tailnet].flatMap((one) => (one && !one.trusted ? [one.origin] : []));
    return origins
      .filter((origin) => !untrusted.includes(origin))
      .map((origin) => ({ origin, via: origin === relay?.origin ? "relay" : "direct" }));
  }
}
