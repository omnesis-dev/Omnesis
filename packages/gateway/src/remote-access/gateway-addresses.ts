// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The one list of addresses this gateway has, and what each says about its
 * certificate. Pairing, agent setup and the browser extension all read it and
 * apply their own rules on top, since a phone, a browser and an agent need
 * different things from the same address.
 *
 * A certificate is described in two ways that are deliberately kept apart:
 *
 * - what the gateway knows (`trusted`, `certificateTrusted`, `declared`,
 *   `certifiedHosts`), from its own state and the owner's configuration,
 *   without connecting anywhere;
 * - what a client meets there (`presented`), from connecting and looking.
 *
 * They can disagree, for an address the owner declared trusted that leads
 * straight to the gateway's own certificate, or one that does not answer from
 * here. Which of them decides is each feature's own rule.
 */

import { ServeAddress } from "./serve-address.js";
import { relayAddress, type RelayAddress, type RelayAddressStatus } from "./relay-address.js";
import type { GatewayNetwork } from "./gateway-network.js";
import type { HostTailscaleService } from "./host-tailscale.js";
import type { ServedResource } from "../access/served-by-gateway.js";
import type { TailscaleEmbedService } from "../tailscale-embed/service.js";

/** The gateway's own address on the owner's tailnet, while its Tailscale device is connected. */
export interface TailnetAddress {
  origin: string;
  /** It presents Tailscale's publicly trusted certificate rather than the gateway's own. */
  trusted: boolean;
}

/** Where Tailscale on this computer publishes the gateway. */
export interface PublishedAddress {
  origin: string;
  /**
   * The gateway's pages and device API answer the Internet there. Otherwise a
   * device reaches them only while it is on the owner's Tailscale network.
   */
  internet: boolean;
}

export interface GatewayAddressesOptions {
  /** The addresses on the network the gateway's computer is on. */
  network: GatewayNetwork;
  /** The cloud relay's management, when this gateway has it. */
  relay?: { status(): Promise<RelayAddressStatus> };
  /** The gateway's own Tailscale device, when this installation has it. */
  tailscale?: Pick<
    TailscaleEmbedService,
    "tailnetOrigin" | "tailnetCertificateTrusted" | "tailnetCertificatePending"
  >;
  /** Tailscale already on this computer, when the gateway listens on a port it can forward to. */
  hostTailscale?: Pick<HostTailscaleService, "status">;
  /** Whether the owner lets the gateway's pages and device API answer requests through Funnel. */
  apiAnswersInternet?: () => boolean;
  /** The addresses the owner declared publicly trusted, such as `gateway.publicBaseUrl`. */
  declared: () => readonly string[];
  /** The hosts the served certificate covers with a publicly trusted chain, at any port. */
  certifiedHosts: () => readonly string[];
  /** Connects to each address and reports the certificate it presents. */
  presented: (resources: readonly string[]) => Promise<Map<string, ServedResource>>;
}

export class GatewayAddresses {
  private readonly serve: ServeAddress | null;

  constructor(private readonly options: GatewayAddressesOptions) {
    this.serve = options.hostTailscale ? new ServeAddress(options.hostTailscale) : null;
  }

  get network(): GatewayNetwork {
    return this.options.network;
  }

  /** The Omnesis address as it stands now, or null without a relay. Rejects when its status cannot be read. */
  async relay(): Promise<RelayAddress | null> {
    return this.options.relay ? relayAddress(await this.options.relay.status()) : null;
  }

  /** The gateway's own Tailscale device, or null while it is not connected. */
  tailnet(): TailnetAddress | null {
    const device = this.options.tailscale;
    const origin = device?.tailnetOrigin();
    return device && origin ? { origin, trusted: device.tailnetCertificateTrusted() } : null;
  }

  /**
   * The address Tailscale on this computer forwards to the gateway, or null.
   * Tailscale presents a publicly trusted certificate there, at that port
   * alone, whatever certificate the gateway serves itself.
   */
  async published(): Promise<PublishedAddress | null> {
    const served = await this.serve?.current();
    if (!served) return null;
    const internet = served.funnel && (this.options.apiAnswersInternet?.() ?? true);
    return { origin: served.origin, internet };
  }

  /** The addresses the owner declared publicly trusted, as they wrote them. */
  declared(): readonly string[] {
    return this.options.declared();
  }

  /**
   * Hosts the served certificate covers with a publicly trusted chain. They
   * are trusted at whatever port a client reaches them on, since a container
   * or proxy may publish the gateway on a port other than the one it listens on.
   */
  certifiedHosts(): readonly string[] {
    return this.options.certifiedHosts();
  }

  /** What a client meets at each of these addresses, from connecting to it. */
  presented(resources: readonly string[]): Promise<Map<string, ServedResource>> {
    return this.options.presented(resources);
  }

  /**
   * The origins whose publicly trusted certificate is on its way right now.
   * An address the gateway has just been given serves the gateway's own
   * certificate, or nothing, for the minute it takes to obtain the trusted
   * one; a failed issuance is not pending. A relay that cannot say is not
   * waiting for one.
   */
  async awaitingCertificate(): Promise<Set<string>> {
    const { tailscale } = this.options;
    const device = tailscale?.tailnetCertificatePending() ? tailscale.tailnetOrigin() : null;
    const relay = await this.relay().catch(() => null);
    return new Set(
      [device, relay?.certificatePending ? relay.origin : null].flatMap((address) =>
        address && URL.canParse(address) ? [new URL(address).origin] : [],
      ),
    );
  }
}
