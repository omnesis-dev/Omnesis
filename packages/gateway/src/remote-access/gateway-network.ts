// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The network this gateway's computer is on, as the devices around it see it:
 * which addresses and names reach the gateway, and at which port. Pairing and
 * the MCP server's home-network choice both read it, and each decides for
 * itself which of them to offer.
 */

import { isIP } from "node:net";
import {
  assertNever,
  classifyPairingHost,
  swapHost,
  type HostNetwork,
  type NetworkIdentity,
} from "@omnesis/core";

export interface GatewayNetworkOptions {
  /** The host's network identities (LAN, `.local`, Tailscale). */
  discoverIdentities: () => Promise<NetworkIdentity[]>;
  /** The port the gateway listens on, where a phone reaches a discovered identity. */
  listenPort?: number;
  /**
   * The interface the gateway listens on (`OMNESIS_BIND`); absent, or an
   * unspecified address such as `0.0.0.0`, means every one.
   */
  listenAddress?: string;
  /**
   * The `.local` name the gateway itself advertises with only the host's real
   * LAN addresses, or null when it advertises none. It stands in for the
   * host's own `.local` name, whose mDNS answers can include addresses a
   * phone cannot reach (container bridges, link-local IPv6).
   */
  advertisedLocalName?: () => string | null;
  /**
   * Names the host is reached by that the gateway cannot discover for itself:
   * the host names and addresses a Docker install hands its gateway in
   * OMNESIS_TLS_EXTRA_NAMES. Only those the served certificate covers belong
   * here, since a phone verifies the certificate against the name it dials.
   */
  hostNames?: () => readonly string[];
  /**
   * Whether the gateway runs inside a container. Behind a Docker bridge it
   * discovers the container's own addresses, which phones cannot reach.
   */
  inContainer?: boolean;
  /**
   * The network of the host this container runs on, as the host's launcher
   * last recorded it (`<config>/host-network`), or null when none is
   * recorded. Read on every request, so a new address from the router is
   * offered as soon as the launcher has seen it. Consulted only in a container.
   */
  hostNetwork?: () => HostNetwork | null;
}

/**
 * Where phones reach this gateway, as one request sees it: the host's
 * identities and the port Docker publishes, or for a gateway on the host's
 * own network what it discovers itself.
 */
export interface NetworkView {
  /** The host's identities a phone may be offered. */
  identities: NetworkIdentity[];
  /**
   * Whether they are what the host's launcher recorded, rather than what the
   * gateway discovered: then the host's `.local` name among them is the one
   * the host itself answers for, and they come before the installer's names.
   */
  recorded: boolean;
  /** The port a phone reaches those identities and the given host names on. */
  port: string;
  /** The host names the gateway was given that are worth offering. */
  hostNames: string[];
  /** The `.local` name the gateway advertises, when phones can find it. */
  advertisedLocalName: string | null;
  /**
   * Behind a Docker bridge: the container's own addresses and names, which
   * are refused, and the hosts that name the container to another container.
   */
  container: {
    refused: Array<{ host: string; label: string; reason: string }>;
    names: Set<string>;
  } | null;
}

/** The container's own addresses: phones never reach the network Docker gives a container. */
const CONTAINER_ADDRESS = {
  label: "Docker container address",
  reason:
    "This is the Docker container's own address, on a network that exists only inside Docker, so a phone can't reach it. Use one of this computer's addresses instead.",
};
const CONTAINER_NAME = {
  label: "Docker container name",
  reason:
    "The gateway announces this name only on the Docker container's own network, so a phone can't find it. Use one of this computer's addresses instead.",
};

export class GatewayNetwork {
  constructor(private readonly options: GatewayNetworkOptions) {}

  /** The port the gateway listens on, when it is known. */
  get listenPort(): number | undefined {
    return this.options.listenPort;
  }

  /** Whether the gateway accepts connections from its own computer alone. */
  get loopbackOnly(): boolean {
    const bound = this.boundTo();
    return bound !== null && classifyPairingHost(bound) === "loopback";
  }

  /**
   * Why nothing answers when a device dials this host at the gateway's own
   * port, or null when the gateway listens there. A name counts as the network
   * it resolves on: a `.local` name the home network, a MagicDNS name the
   * tailnet. A public name's address is unknown, so only a gateway that stays
   * on its own computer is sure not to answer there. An address something else
   * forwards, such as Tailscale Serve or a reverse proxy, is not judged here.
   */
  unanswered(host: string): string | null {
    const bound = this.boundTo();
    if (bound === null || normalizeHost(host) === bound) return null;
    const at = classifyPairingHost(bound);
    const kind = classifyPairingHost(normalizeHost(host));
    if (at === "loopback") {
      return kind === "loopback"
        ? null
        : "The gateway accepts connections only from its own computer (OMNESIS_BIND), so nothing answers here. Publish it in Settings, Connectivity.";
    }
    // Docker forwards the host's addresses to the container's, whichever one that is.
    if (this.options.inContainer) return null;
    const answers = (): boolean => {
      switch (kind) {
        case "local-name":
          return at === "local-address";
        case "tailnet-name":
          return at === "tailnet-address";
        case "public-name":
          return true;
        case "loopback":
        case "local-address":
        case "tailnet-address":
        case "public-address":
          return false;
        default:
          return assertNever(kind);
      }
    };
    return answers()
      ? null
      : `The gateway accepts connections only at ${bound} (OMNESIS_BIND), so nothing answers here.`;
  }

  /** The one address the gateway listens on, or null when it listens on all of them. */
  private boundTo(): string | null {
    const bound = normalizeHost(this.options.listenAddress ?? "");
    return bound === "" || bound === "0.0.0.0" || bound === "::" ? null : bound;
  }

  /** The host's network identities, as discovered now. */
  discover(): Promise<NetworkIdentity[]> {
    return this.options.discoverIdentities();
  }

  /**
   * The gateway's addresses on the home network, at the port devices there
   * reach it on: the `.local` name first, since it outlives the address the
   * router hands out, then the host's LAN addresses and the names it was
   * given that only a local network resolves. Nothing on Tailscale, and
   * behind a Docker bridge nothing only Docker's own network knows. The MCP
   * server's home-network choice offers these to agents.
   */
  async homeNetworkOrigins(): Promise<string[]> {
    const discovered = await this.discover();
    const view = this.view(discovered, "");
    if (!view.port) return [];
    const local = (host: string) => {
      const kind = classifyPairingHost(normalizeHost(host));
      return (kind === "local-address" || kind === "local-name") && this.unanswered(host) === null;
    };
    const hosts = [
      ...(view.advertisedLocalName ? [view.advertisedLocalName] : []),
      ...view.identities
        .filter((identity) => identity.kind === "mdns" && view.recorded)
        .map((identity) => identity.address),
      ...view.identities
        .filter((identity) => identity.kind === "lan")
        .map((identity) => identity.address),
      ...view.hostNames,
    ].filter(local);
    return [...new Set(hosts.map((host) => originAt(host, view.port)))];
  }

  /**
   * The host's view of the network for one request. A gateway in a container
   * is behind a Docker bridge when its host's launcher recorded the host's
   * network (`hostNetwork`), or, for an install whose launcher predates that,
   * when it was given host names and discovers none of them. Behind a bridge
   * every address and name the gateway discovers or advertises belongs to the
   * container's own network, so they are refused; the host's recorded
   * identities, at the port Docker publishes, are what phones reach.
   */
  view(discovered: NetworkIdentity[], requestPort: string): NetworkView {
    const listenPort = this.options.listenPort ? String(this.options.listenPort) : requestPort;
    const hostNames = pairableHostNames(this.options.hostNames?.() ?? []);
    const advertisedLocalName = this.options.advertisedLocalName?.() ?? null;
    const inContainer = this.options.inContainer === true;
    const host = inContainer ? (this.options.hostNetwork?.() ?? null) : null;
    const givenHosts = new Set(hostNames);
    const bridged =
      host !== null ||
      (inContainer &&
        hostNames.length > 0 &&
        !discovered.some((i) => i.kind === "lan" && givenHosts.has(normalizeHost(i.address))));
    if (!bridged) {
      return {
        identities: discovered,
        recorded: false,
        port: listenPort,
        hostNames,
        advertisedLocalName,
        container: null,
      };
    }
    const refused = [
      ...discovered
        .filter((i) => i.kind === "lan")
        .map((i) => ({ host: i.address, ...CONTAINER_ADDRESS })),
      ...(advertisedLocalName ? [{ host: advertisedLocalName, ...CONTAINER_NAME }] : []),
    ];
    const names = new Set(
      [
        ...refused.map((r) => r.host),
        ...discovered
          .filter((i) => i.kind === "mdns")
          .flatMap((i) => [i.address, i.address.replace(/\.local$/u, "")]),
      ].map(normalizeHost),
    );
    return {
      identities: host?.identities ?? [],
      recorded: host !== null,
      port: host?.port ? String(host.port) : listenPort,
      // The recorded network is read fresh; an address the installer wrote
      // into the environment may since have changed, so only names stay.
      hostNames: host ? hostNames.filter((h) => !isIP(h)) : hostNames,
      advertisedLocalName: null,
      container: { refused, names },
    };
  }
}

/**
 * The host names worth offering a phone, IPv4 addresses first, as discovery
 * orders its own. The host's own `.local` name stays out, as it does when
 * discovered: a phone may resolve it to a container bridge the host also
 * announces. So do IPv6 addresses, which discovery does not offer either.
 */
function pairableHostNames(hosts: readonly string[]): string[] {
  const names = [...new Set(hosts.map(normalizeHost))].filter(
    (host) => host.length > 0 && !host.endsWith(".local") && isIP(host) !== 6,
  );
  return [...names.filter((host) => isIP(host) === 4), ...names.filter((host) => !isIP(host))];
}

/** A host as written in an identity, origin or URL, compared the way `pairingHost` does. */
export function normalizeHost(host: string): string {
  return host
    .toLowerCase()
    .replace(/\.$/u, "")
    .replace(/^\[|\]$/gu, "");
}

/** The canonical HTTPS origin of a host at a port; an empty port is the standard one. */
export function originAt(host: string, port: string): string {
  return new URL(swapHost(port ? `https://localhost:${port}` : "https://localhost", host)).origin;
}
