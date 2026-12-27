// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway's own addresses as places a provider's sign-in can end.
 *
 * Setup asks the user to register every one a provider would accept. A single
 * sign-in is offered only those its browser is expected to reach: the address
 * the client itself is using, then the ones open to the Internet. A name on
 * the owner's Tailscale network alone is left out unless the client is on it,
 * since nothing here can tell whether another browser is.
 */

import { isRegistrableOrigin } from "@omnesis/core";
import { addressHostname, type AwayAddress, type McpAddresses } from "./mcp-addresses.js";
import type { AddressChecks } from "./address-check.js";

/** How long an address that was asked is taken to be as it answered. */
const CHECK_TTL_MS = 60_000;
/** A sign-in waits no longer than this for an address to answer. */
const CHECK_WAIT_MS = 3_000;

export interface SignInAddressesOptions {
  addresses: Pick<McpAddresses, "awayFromHome">;
  checks: Pick<AddressChecks, "check">;
  /**
   * The origins the gateway answers on itself with a certificate browsers trust,
   * such as this computer's Tailscale name on the gateway's port.
   */
  ownOrigins?: () => readonly string[];
  now?: () => number;
  checkWaitMs?: number;
}

export class SignInAddresses {
  private readonly checked = new Map<string, { at: number; answers: Promise<boolean> }>();
  private readonly now: () => number;

  constructor(private readonly options: SignInAddressesOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Every origin to register with a provider, the most widely reachable first. */
  async toRegister(): Promise<string[]> {
    return (await this.usable()).map(({ origin }) => origin);
  }

  /** The origins a client that reached the gateway as `host` can end a sign-in on, best first. */
  async forClient(host: string | undefined): Promise<string[]> {
    const usable = await this.usable();
    const name = addressHostname(host);
    const own = usable.filter(({ origin }) => addressHostname(origin) === name);
    const others = usable.filter((one) => !own.includes(one) && one.reach !== "private");
    const answers = await Promise.all(
      others.map(({ origin, reach }) => reach === "public" || this.answers(origin)),
    );
    return [...own, ...others.filter((_, index) => answers[index])].map(({ origin }) => origin);
  }

  private async usable() {
    const away = await this.options.addresses.awayFromHome();
    const known = new Set(away.map(({ origin }) => addressHostname(origin)));
    const own = (this.options.ownOrigins?.() ?? [])
      .filter((origin) => !known.has(addressHostname(origin)))
      .map((origin): AwayAddress => ({ origin, reach: "private" }));
    const all = [...away, ...own];
    return all.filter(({ origin }) => isRegistrableOrigin(origin));
  }

  /** Whether this gateway answers at `origin`; an address that takes too long does not. */
  private answers(origin: string): Promise<boolean> {
    const known = this.checked.get(origin);
    if (known && this.now() - known.at < CHECK_TTL_MS) return known.answers;
    let timer: NodeJS.Timeout | undefined;
    const answers = Promise.race([
      this.options.checks.check(origin).then(
        ({ ok }) => ok,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), this.options.checkWaitMs ?? CHECK_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    this.checked.set(origin, { at: this.now(), answers });
    return answers;
  }
}
