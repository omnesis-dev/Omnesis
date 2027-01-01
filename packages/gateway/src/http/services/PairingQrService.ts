// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  assertNever,
  buildPairingPayloadV2,
  buildPairingPayloadV3,
  buildPairingPayloadV4,
  classifyPairingHost,
  isTailnetName,
  judgePairingAddress,
  pairingHost,
  pairingPlatformForKind,
  pairingReachRank,
  relayPairingAddressOption,
  type NetworkIdentity,
  type PairingAddressOption,
  type PairingAddressContext,
  type PairingAddressPlan,
  type PairingAddressVerdict,
  type PairingCertificatePin,
  type PairingHostClass,
  type PairingPlatform,
} from "@omnesis/core";
import {
  normalizeHost,
  originAt,
  type GatewayNetwork,
} from "../../remote-access/gateway-network.js";
import { BadRequestError } from "../errors.js";
import type { TrustedOrigin } from "../../tls-lifecycle/browser-trust.js";
import type {
  GatewayAddresses,
  PublishedAddress,
  TailnetAddress,
} from "../../remote-access/gateway-addresses.js";
import type { RelayAddress } from "../../remote-access/relay-address.js";
import type { DeviceKind } from "@omnesis/types";

export type PairingQrTrustMode =
  "auto" | "system" | "pinned-leaf" | "pinned-leaf-strict" | "pinned-key-strict";

/**
 * The gateway's Omnesis address, as pairing uses it. `ready` says phones can
 * reach the gateway there; one that is known but not ready is never put in a
 * QR code.
 */
export interface RelayPairingAddress {
  origin: string;
  ready: boolean;
}

/** What pairing reads of the gateway's addresses (`GatewayAddresses`), afresh on every request. */
export interface PairingAddressSources extends Pick<
  GatewayAddresses,
  "network" | "tailnet" | "published" | "declared" | "certifiedHosts" | "presented"
> {
  relay(): Promise<Pick<RelayAddress, "origin" | "ready"> | null>;
}

export interface PairingQrServiceOptions {
  /**
   * The gateway's addresses. A pairing with its Omnesis address always pins
   * the gateway's key, as `strictPinOrigins` do.
   */
  addresses: PairingAddressSources;
  /** Relay origins retain their verified key even if another certificate passes WebPKI. */
  strictPinOrigins?: () => readonly string[];
  /** The served leaf's fingerprint, read at encode time so a rotation applies at once. */
  tlsFingerprint?: string | (() => string);
  /** SHA256 of the currently served leaf's complete DER SubjectPublicKeyInfo. */
  tlsSpkiFingerprint?: string | (() => string);
  /** Public SNI keys can renew independently of the direct gateway identity. */
  strictPinSpkiFingerprint?: () => string | undefined;
  /**
   * The device kind a pending pairing code was minted for; null when no
   * pending code matches (expired, redeemed, revoked or never issued).
   */
  pairingKind: (pairingCode: string) => DeviceKind | null;
  /**
   * When the served certificate will next be replaced, if the gateway renews
   * it itself; a phone that pins it stops connecting then. Null when pinned
   * pairings do not expire this way.
   */
  certificateRenewsAt?: () => Date | null;
  /**
   * The owner put the Omnesis relay ahead of Tailscale (Settings, Remote
   * access): a phone is offered the relay's address before the gateway's
   * tailnet address. Read on every request. It comes only from the owner's
   * local setting, as the enrollment policy does; nothing the relay sends
   * (its status, account data or listings) may set it. See #978 — the apps
   * do not yet follow it at run time.
   */
  preferRelay?: () => boolean;
}

const IDENTITY_LABELS: Record<NetworkIdentity["kind"], string> = {
  lan: "Local network",
  mdns: "Local name",
  "tailscale-magicdns": "Tailscale name",
  tailscale: "Tailscale IP",
};

/** How a host name the gateway was given, but did not discover, is labeled. */
const HOST_NAME_LABELS: Record<PairingHostClass, string> = {
  loopback: "This computer",
  "local-address": IDENTITY_LABELS.lan,
  "local-name": "Host name",
  "tailnet-address": IDENTITY_LABELS.tailscale,
  "tailnet-name": IDENTITY_LABELS["tailscale-magicdns"],
  "public-address": "Public address",
  "public-name": "Public address",
};

/** Why a browser is not given an address where it meets the gateway's own, refused certificate. */
const BROWSER_REFUSES_REASON =
  "Chrome refuses the gateway's own certificate at this address. Use the gateway's trusted address instead.";

/** What a browser extension, which can neither pin a certificate nor accept a warning, can use. */
export interface BrowserAddressTrust {
  /** Chrome refuses the gateway's own certificate at every address that is not publicly trusted. */
  ownRefused: boolean;
  /** Origins the owner declared trusted that turn out to present the gateway's own certificate. */
  misdeclared?: ReadonlySet<string>;
}

/** The address a request reached the gateway by. */
export interface RequestAddress {
  requestHost: string;
  requestPort: string;
}

/** The gateway's addresses that come and go while it runs, as one request reads them. */
export interface LiveAddresses {
  relay: RelayPairingAddress | null;
  /** Where Tailscale on this computer publishes the gateway. */
  serve: PublishedAddress | null;
}

const NO_LIVE_ADDRESSES: LiveAddresses = { relay: null, serve: null };

/** The devices whose code is redeemed by a command, which checks the certificate it meets. */
const PAIRED_BY_COMMAND: ReadonlySet<DeviceKind> = new Set([
  "cli",
  "collector",
  "integration",
  "agent",
]);

/**
 * The devices that verify the gateway as a browser does. They keep no
 * certificate from pairing, so its renewal never undoes one.
 */
const VERIFIES_AS_BROWSER: ReadonlySet<DeviceKind> = new Set(["portal", "browser"]);

/** What an owner meets who opens the portal where a browser does not accept the gateway's certificate. */
const PORTAL_WARNING = "The browser may warn about the gateway's certificate there.";

/**
 * Chooses and encodes pairing QR payloads. Every address is judged for the
 * phone the pairing code was minted for (`judgePairingAddress`), so what the
 * portal and CLI offer and what this encoder accepts are the same rule: no
 * client can produce a QR code that phone would refuse.
 */
export class PairingQrService {
  constructor(private readonly options: PairingQrServiceOptions) {}

  private get network(): GatewayNetwork {
    return this.options.addresses.network;
  }

  /** The fingerprint of the leaf served right now: a rotated certificate is what new pairings pin. */
  private get tlsFingerprintSha256(): string | undefined {
    const fingerprint = this.options.tlsFingerprint;
    return typeof fingerprint === "function" ? fingerprint() : fingerprint;
  }

  private allowlistedOrigins(): ReadonlySet<string> {
    return new Set(
      this.options.addresses.declared().flatMap((value) => {
        try {
          return [canonicalOrigin(value)];
        } catch {
          // Existing publicBaseUrl values may contain a path. They remain valid
          // for their original purpose but do not authorize system-trust pairing.
          return [];
        }
      }),
    );
  }

  /**
   * Whether phones verify the gateway at an origin through platform trust, read live.
   * A ready Omnesis address is served with a publicly trusted certificate, and
   * so is the one Tailscale on this computer publishes.
   */
  private trustCheck(
    { relay, serve }: LiveAddresses,
    misdeclared?: ReadonlySet<string>,
  ): (origin: string, host: string) => boolean {
    const origins = new Set(
      [...this.allowlistedOrigins()].filter((origin) => !misdeclared?.has(origin)),
    );
    if (relay?.ready) origins.add(relay.origin);
    if (serve) origins.add(serve.origin);
    const hosts = new Set(this.options.addresses.certifiedHosts().map(normalizeHost));
    const tailnet = this.tailnetAddress();
    const tailnetOrigin = tailnet?.trusted ? tailnet.origin : null;
    return (origin, host) => origins.has(origin) || hosts.has(host) || origin === tailnetOrigin;
  }

  /** The gateway's own tailnet address for this request, its origin canonical, or null. */
  private tailnetAddress(): TailnetAddress | null {
    const address = this.options.addresses.tailnet();
    if (!address) return null;
    try {
      return { origin: canonicalOrigin(address.origin), trusted: address.trusted };
    } catch {
      return null;
    }
  }

  /**
   * The gateway's Omnesis address for one request, its origin canonical; null
   * when it has none (it never connected to the relay) or its status cannot be read.
   */
  private async relayAddress(): Promise<RelayPairingAddress | null> {
    try {
      const relay = await this.options.addresses.relay();
      return relay?.origin ? { origin: canonicalOrigin(relay.origin), ready: relay.ready } : null;
    } catch {
      return null;
    }
  }

  /** The addresses that come and go, read together for one request; one that cannot be read is null. */
  async liveAddresses(): Promise<LiveAddresses> {
    const [relay, serve] = await Promise.all([this.relayAddress(), this.publishedAddress()]);
    return { relay, serve };
  }

  private async publishedAddress(): Promise<PublishedAddress | null> {
    try {
      const address = await this.options.addresses.published();
      return address ? { ...address, origin: canonicalOrigin(address.origin) } : null;
    } catch {
      return null;
    }
  }

  /**
   * The judging context for one request, read once: the trust allowlist, the
   * trusted Tailscale name and the certificate's renewal date are live gateway
   * state, and each read touches configuration or the served certificate.
   */
  private judgeContext(
    platform: PairingPlatform | null,
    live: LiveAddresses,
    misdeclared?: ReadonlySet<string>,
  ): PairingAddressContext {
    const renewsAt = this.options.certificateRenewsAt?.() ?? null;
    const onInternet = live.serve?.internet ? live.serve.origin : null;
    return {
      platform,
      isSystemTrusted: this.trustCheck(live, misdeclared),
      trustedTailnetHost: onInternet
        ? new URL(onInternet).host
        : this.trustedTailnetHost(live.serve?.origin ?? null),
      trustedTailnetHostOnInternet: onInternet !== null,
      tailnetOriginOnInternet: (origin) => origin === onInternet,
      pinnedUntil: renewsAt
        ? renewsAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
        : null,
    };
  }

  /**
   * A Tailscale name phones verify through platform trust, when there is one,
   * with the port where only that port is trusted.
   */
  private trustedTailnetHost(serve: string | null): string | null {
    const tailnet = this.tailnetAddress();
    const covered = this.options.addresses.certifiedHosts().map(normalizeHost);
    const origins = [
      ...(tailnet?.trusted ? [tailnet.origin] : []),
      ...this.allowlistedOrigins(),
      ...(serve ? [serve] : []),
    ].map((origin) => new URL(origin));
    return (
      covered.find(isTailnetName) ??
      origins.find((url) => isTailnetName(pairingHost(url)))?.host ??
      null
    );
  }

  /** The host's network identities, those backed by platform trust first. */
  async networkIdentities(): Promise<NetworkIdentity[]> {
    const discovered = await this.network.discover();
    const view = this.network.view(discovered, "");
    // Behind a Docker bridge the host's identities stand in for what the
    // container discovers; the host's `.local` name there is its real mDNS one.
    const identities = view.container ? view.identities : discovered;
    const trustedHosts = new Set([
      ...[...this.allowlistedOrigins()].map((origin) => pairingHost(new URL(origin))),
      ...this.options.addresses.certifiedHosts().map(normalizeHost),
    ]);
    const isTrusted = (identity: NetworkIdentity) =>
      trustedHosts.has(normalizeHost(identity.address));
    return [...identities.filter(isTrusted), ...identities.filter((i) => !isTrusted(i))];
  }

  /**
   * Every address the phone behind `pairingCode` can be given, judged for that
   * phone and ordered best first. Candidates are each allowlisted origin, the
   * host's network identities at the port phones reach them on (the host's
   * own `.local` name replaced by the one the gateway advertises), the host
   * names the gateway was given (`hostNames`), and the host the caller reached
   * the gateway by, at the port it used. A loopback address is left out: no
   * phone reaches it (a simulator on this host can still be given one
   * explicitly).
   *
   * Behind a Docker bridge (`GatewayNetwork.view`) the identities are the host's, its
   * `.local` name included, at the port Docker publishes; the container's own
   * addresses and the `.local` name it advertises on Docker's network are
   * listed as refused, and a caller that reached the gateway from inside
   * Docker does not add the address it used.
   *
   * The list also carries the gateway's Omnesis address while it is ready
   * (`PairingAddressSources.relay`), in place of any candidate with the same origin.
   * While it is not ready, a caller that reached the gateway by it does not
   * add it; an origin the operator allowlisted is left as it was.
   *
   * Every device's list carries the address Tailscale on this computer
   * publishes; where Funnel opens it to the Internet, it stands in for the
   * same name at the gateway's own port, which only the tailnet reaches. A
   * host is listed once: where it is publicly trusted at one port, the
   * gateway's own certificate at another port adds nothing.
   *
   * For a browser code, `browser` says whether Chrome refuses the gateway's
   * own certificate. If so, and an address is publicly trusted, the others are
   * listed as refused; with none, all stay, under the code's own warning. The
   * address the caller uses leads when it is a trusted one.
   *
   * For a code a command redeems, `commandAddresses` refuses the addresses
   * that command would fail at, and says what it needs at the others. An
   * agent may run on the gateway's own computer, so its list ends with the
   * loopback address; `agentOrigins` are the addresses agents may sign in at.
   */
  async pairingAddresses(
    input: {
      pairingCode: string;
      browser?: BrowserAddressTrust;
      agentOrigins?: ReadonlySet<string>;
    } & RequestAddress,
  ): Promise<PairingAddressPlan> {
    const kind = this.pendingKind(input.pairingCode);
    const [live, discovered] = await Promise.all([this.liveAddresses(), this.network.discover()]);
    const plan = this.plan(kind, live, discovered, input, input.browser);
    if (!PAIRED_BY_COMMAND.has(kind)) return plan;
    const addresses = await this.commandAddresses(
      plan.addresses,
      kind === "agent" ? input.agentOrigins : undefined,
    );
    return {
      ...plan,
      addresses,
      recommendedUrl: addresses.find((a) => a.usable)?.gatewayUrl ?? null,
    };
  }

  /**
   * The addresses as a command on another computer meets them. It verifies the
   * gateway by a public authority, or by the fingerprint it is given, and
   * either way only where the certificate names the address it dials. An agent
   * also signs in to MCP at the address it pairs at, which must accept it:
   * finding out afterwards would have used up the code. Usable ones keep their
   * order, then come the refused ones.
   */
  private async commandAddresses(
    addresses: PairingAddressOption[],
    agentOrigins: ReadonlySet<string> | undefined,
  ): Promise<PairingAddressOption[]> {
    const usable = addresses.filter((a) => a.usable).map((a) => a.gatewayUrl);
    const met = await this.options.addresses.presented(usable);
    const pin = this.certificatePin();
    const judged = addresses.map((option): PairingAddressOption => {
      if (!option.usable) return option;
      const { gatewayUrl, host, label } = option;
      const refuse = (reason: string): PairingAddressOption => ({
        gatewayUrl,
        host,
        label,
        ...(option.kind ? { kind: option.kind } : {}),
        usable: false,
        reason,
      });
      if (agentOrigins && !agentOrigins.has(gatewayUrl)) {
        return refuse(
          option.reach === "local-network"
            ? "Agents on your home network can't sign in yet. Allow them in Settings, Connectivity, MCP server."
            : "Agents can't sign in to this gateway at this address.",
        );
      }
      const certificate = met.get(gatewayUrl);
      // An address that does not answer from here is judged by what the gateway knows of it.
      const answered = certificate?.namesAddress !== undefined;
      const own = answered
        ? certificate.servedByGateway && !certificate.publiclyTrusted
        : !isPubliclyTrusted(option);
      if (!own) return option;
      if (certificate?.namesAddress === false) {
        return refuse(
          `The gateway's certificate doesn't name ${host}, so Omnesis programs refuse to connect there.`,
        );
      }
      return pin ? { ...option, certificatePin: pin } : option;
    });
    return [...judged.filter((a) => a.usable), ...judged.filter((a) => !a.usable)];
  }

  /** What a command needs to trust the certificate served right now, when the gateway knows it. */
  private certificatePin(): PairingCertificatePin | null {
    const fingerprint = this.tlsFingerprintSha256;
    if (!fingerprint) return null;
    const configured = this.options.tlsSpkiFingerprint;
    const publicKey = typeof configured === "function" ? configured() : configured;
    return {
      fingerprint: `sha256:${fingerprint.toLowerCase()}`,
      ...(publicKey && /^[a-f0-9]{64}$/iu.test(publicKey)
        ? { publicKey: `sha256//${Buffer.from(publicKey, "hex").toString("base64")}` }
        : {}),
    };
  }

  /**
   * The gateway's addresses a browser trusts, in the order `pairingAddresses`
   * offers them for a browser code. It reads no network interface, so making
   * the code does not wait on that.
   */
  async browserTrustedOrigins(
    input: RequestAddress,
    browser: BrowserAddressTrust,
  ): Promise<TrustedOrigin[]> {
    const { addresses } = this.plan("browser", await this.liveAddresses(), [], input, browser);
    return addresses.flatMap((a) =>
      a.usable && isPubliclyTrusted(a) ? [{ origin: a.gatewayUrl, reach: a.reach }] : [],
    );
  }

  private plan(
    kind: DeviceKind,
    live: LiveAddresses,
    discovered: NetworkIdentity[],
    input: RequestAddress,
    browser?: BrowserAddressTrust,
  ): PairingAddressPlan {
    const { relay, serve } = live;
    const platform = pairingPlatformForKind(kind);
    const judging = this.judgeContext(platform, live, browser?.misdeclared);
    const context = VERIFIES_AS_BROWSER.has(kind) ? { ...judging, pinnedUntil: null } : judging;
    const view = this.network.view(discovered, input.requestPort);
    const { identities, hostNames, container } = view;
    const labelFor = (host: string, otherwise: string) => {
      const identity = identities.find((i) => normalizeHost(i.address) === normalizeHost(host));
      if (identity) return IDENTITY_LABELS[identity.kind];
      return isTailnetName(host) ? IDENTITY_LABELS["tailscale-magicdns"] : otherwise;
    };

    const candidates = new Map<string, string>();
    // The gateway's own tailnet address reaches every device on the owner's
    // tailnet, wherever it is, so it leads among equally ranked addresses.
    const tailnet = this.tailnetAddress();
    if (tailnet) candidates.set(tailnet.origin, "Tailscale (this gateway's own device)");
    for (const declared of this.allowlistedOrigins()) {
      const sameName =
        serve?.internet && new URL(declared).hostname === new URL(serve.origin).hostname;
      const origin = sameName ? serve.origin : declared;
      candidates.set(origin, labelFor(new URL(origin).hostname, "Public address"));
    }
    if (serve && !candidates.has(serve.origin)) {
      candidates.set(serve.origin, IDENTITY_LABELS["tailscale-magicdns"]);
    }
    const hostCandidates = (): void => {
      for (const host of hostNames) {
        const url = originAt(host, view.port);
        if (!candidates.has(url)) {
          candidates.set(url, labelFor(host, HOST_NAME_LABELS[classifyPairingHost(host)]));
        }
      }
    };
    // The names the gateway was given come before what it discovers, and
    // after what the host's launcher recorded, which is read fresh.
    if (!view.recorded) hostCandidates();
    for (const identity of identities) {
      if (identity.kind === "mdns" && !view.recorded) continue;
      const url = originAt(identity.address, view.port);
      if (!candidates.has(url)) candidates.set(url, IDENTITY_LABELS[identity.kind]);
    }
    if (view.recorded) hostCandidates();
    if (view.advertisedLocalName) {
      const url = originAt(view.advertisedLocalName, view.port);
      if (!candidates.has(url)) candidates.set(url, IDENTITY_LABELS.mdns);
    }
    // Natively the host's own `.local` name stays out even when the caller
    // reached the gateway by it: a phone may resolve it to an address it
    // cannot reach. Behind a bridge, a caller on Docker's network (another
    // container, or the CLI in this one) used an address only Docker knows.
    const requestedHostIsOwnLocalName =
      container === null &&
      discovered.some(
        (i) => i.kind === "mdns" && normalizeHost(i.address) === normalizeHost(input.requestHost),
      );
    const requestedFromDocker =
      container !== null &&
      (container.names.has(normalizeHost(input.requestHost)) ||
        (this.network.listenPort !== undefined &&
          input.requestPort === String(this.network.listenPort) &&
          input.requestPort !== view.port));
    const requested = originAt(input.requestHost, input.requestPort);
    // Something in front of the gateway answers there when it is not one of the
    // gateway's own addresses: a request's word never vouches for one of those.
    const requestedIsForwarded =
      !candidates.has(requested) &&
      classifyPairingHost(normalizeHost(input.requestHost)) !== "loopback";
    if (!requestedHostIsOwnLocalName && !requestedFromDocker && !candidates.has(requested)) {
      candidates.set(requested, labelFor(input.requestHost, "The address you're using now"));
    }
    // A name the gateway's own certificate covers is trusted even when discovery missed it.
    for (const host of this.options.addresses.certifiedHosts()) {
      const url = originAt(host, view.port);
      if (!candidates.has(url)) {
        candidates.set(url, labelFor(host, HOST_NAME_LABELS[classifyPairingHost(host)]));
      }
    }
    const offersRelay = relay !== null && relay.ready;
    if (relay && (offersRelay || !this.allowlistedOrigins().has(relay.origin))) {
      candidates.delete(relay.origin);
    }
    // A host is judged as the gateway's own listener meets it, except where the
    // owner declared the address or something else forwards it to the gateway.
    const forwarded = new Set([
      ...(tailnet ? [tailnet.origin] : []),
      ...this.allowlistedOrigins(),
      ...(serve ? [serve.origin] : []),
      ...(requestedIsForwarded ? [requested] : []),
    ]);
    const { loopbackOnly } = this.network;
    const onThisComputer =
      kind === "agent" || (loopbackOnly && platform === null && kind !== "browser");
    if (
      onThisComputer &&
      container === null &&
      this.network.listenPort !== undefined &&
      this.network.unanswered("localhost") === null
    ) {
      candidates.set(originAt("localhost", String(this.network.listenPort)), "This computer");
    }
    // A browser is already known to reach the address its owner has open.
    const leads = (option: PairingAddressOption) =>
      browser !== undefined && option.gatewayUrl === requested && isPubliclyTrusted(option);

    const judged = [...candidates].flatMap(([gatewayUrl, label], index) => {
      const unanswered = forwarded.has(gatewayUrl)
        ? null
        : this.network.unanswered(new URL(gatewayUrl).hostname);
      const verdict: PairingAddressVerdict = unanswered
        ? { usable: false, reason: unanswered }
        : judgePairingAddress(gatewayUrl, context);
      if (verdict.usable && verdict.reach === "this-computer" && !onThisComputer) return [];
      const option: PairingAddressOption = {
        gatewayUrl,
        host: pairingHost(new URL(gatewayUrl)),
        label,
        ...verdict,
      };
      if (kind === "portal" && option.usable && !isPubliclyTrusted(option)) {
        option.summary = `${option.summary} ${PORTAL_WARNING}`;
      }
      return [{ option, rank: leads(option) ? -1 : pairingReachRank(verdict), index }];
    });
    for (const refused of container?.refused ?? []) {
      const gatewayUrl = originAt(refused.host, view.port);
      if (candidates.has(gatewayUrl)) continue;
      judged.push({
        option: {
          gatewayUrl,
          host: pairingHost(new URL(gatewayUrl)),
          label: refused.label,
          usable: false,
          reason: refused.reason,
        },
        rank: Number.POSITIVE_INFINITY,
        index: judged.length,
      });
    }
    if (relay && offersRelay) {
      const option = relayPairingAddressOption(relay.origin);
      judged.push({
        option,
        rank: leads(option) ? -1 : pairingReachRank(option),
        index: judged.length,
      });
    }
    judged.sort((a, b) => a.rank - b.rank || a.index - b.index);
    const listed = eachHostOnce(judged.map((j) => j.option));
    const addresses = browser?.ownRefused ? refuseUntrusted(listed) : listed;
    // The owner's order is between the relay and the gateway's own tailnet address only:
    // relay first moves the relay just ahead of that address, and every other address
    // keeps its place.
    if (tailnet && this.options.preferRelay?.()) {
      const tailnetUrl = new URL(tailnet.origin).origin;
      const at = addresses.findIndex((a) => a.usable && a.gatewayUrl === tailnetUrl);
      const relayAt = addresses.findIndex((a) => a.kind === "relay");
      if (at >= 0 && relayAt > at && !leads(addresses[at]!))
        addresses.splice(at, 0, ...addresses.splice(relayAt, 1));
    }
    const reachesBeyondHome = addresses.some(
      (a) => a.usable && (a.reach === "tailnet" || a.reach === "anywhere"),
    );
    return {
      platform,
      addresses,
      recommendedUrl: addresses.find((a) => a.usable)?.gatewayUrl ?? null,
      // Tailscale on both ends would not help a gateway that answers its own computer alone.
      awayFromHome:
        reachesBeyondHome || loopbackOnly
          ? null
          : {
              onTailnet:
                identities.some((i) => i.kind === "tailscale" || i.kind === "tailscale-magicdns") ||
                hostNames.some(
                  (host) => isTailnetName(host) || classifyPairingHost(host) === "tailnet-address",
                ),
              tailscaleName:
                identities.find((i) => i.kind === "tailscale-magicdns")?.address ??
                hostNames.find(isTailnetName) ??
                null,
            },
    };
  }

  /**
   * Encode the QR payload for one address. `live` is what `liveAddresses()`
   * read for this request; the route passes it, and without it no address is
   * treated as the Omnesis one or as published by Tailscale on this computer.
   */
  encode(
    input: {
      pairingCode: string;
      gatewayUrl: string;
      trustMode?: PairingQrTrustMode;
    },
    live: LiveAddresses = NO_LIVE_ADDRESSES,
  ): string {
    const payload = this.encodePayload(input, live);
    const onTailnet = [
      this.tailnetAddress()?.origin,
      live.serve?.internet ? undefined : live.serve?.origin,
    ];
    // The mark tells the phone this address is only on the owner's tailnet, so a
    // failure to reach it can be explained as Tailscale not being connected.
    return JSON.stringify(
      onTailnet.some((origin) => origin && sameOrigin(origin, input.gatewayUrl))
        ? { ...payload, tailnet: true }
        : payload,
    );
  }

  private encodePayload(
    input: {
      pairingCode: string;
      gatewayUrl: string;
      trustMode?: PairingQrTrustMode;
    },
    live: LiveAddresses,
  ): object {
    const platform = this.platformFor(input.pairingCode);
    const { relay } = live;
    const isRelay = relay !== null && sameOrigin(relay.origin, input.gatewayUrl);
    if (isRelay && !relay.ready && !this.allowlistedOrigins().has(relay.origin)) {
      throw new BadRequestError(
        "The gateway's Omnesis address can't be used right now. Turn on remote access, or pair with another address.",
      );
    }
    const verdict = judgePairingAddress(input.gatewayUrl, this.judgeContext(platform, live));
    if (!verdict.usable) throw new BadRequestError(verdict.reason);

    // Relay pairing retains its verified key even when the origin also passes WebPKI.
    const strictPin =
      isRelay ||
      this.options
        .strictPinOrigins?.()
        .some((origin) => canonicalOrigin(origin) === canonicalOrigin(input.gatewayUrl));
    if (strictPin && input.trustMode === "system")
      throw new BadRequestError("Relay pairing requires a verified gateway certificate pin");
    const configuredSpki =
      strictPin && this.options.strictPinSpkiFingerprint
        ? this.options.strictPinSpkiFingerprint
        : this.options.tlsSpkiFingerprint;
    const spki = typeof configuredSpki === "function" ? configuredSpki() : configuredSpki;
    if (strictPin && this.options.strictPinSpkiFingerprint && !spki)
      throw new BadRequestError("Public gateway TLS identity is not ready for pairing");
    const trustMode = strictPin
      ? spki
        ? "pinned-key-strict"
        : "pinned-leaf-strict"
      : (input.trustMode ?? "auto");
    switch (trustMode) {
      case "auto":
        return verdict.systemTrust
          ? this.systemTrustPayload(input)
          : this.compatibilityPayload(input);
      case "system":
        if (!verdict.systemTrust) {
          throw new BadRequestError("system TLS trust is not allowed for this gateway origin");
        }
        return this.systemTrustPayload(input);
      case "pinned-key-strict":
        if (!spki || !/^[a-f0-9]{64}$/.test(spki))
          throw new BadRequestError("pinned-key TLS trust requires a gateway SPKI fingerprint");
        return buildPairingPayloadV4({
          gatewayUrl: canonicalOrigin(input.gatewayUrl),
          pairingCode: input.pairingCode,
          tls: { mode: "pinned-key-strict", spkiFingerprint: spki },
        });
      case "pinned-leaf":
      case "pinned-leaf-strict": {
        const fingerprint = this.tlsFingerprintSha256;
        if (!fingerprint) {
          throw new BadRequestError("pinned-leaf TLS trust requires a gateway fingerprint");
        }
        return buildPairingPayloadV4({
          gatewayUrl: canonicalOrigin(input.gatewayUrl),
          pairingCode: input.pairingCode,
          tls: { mode: trustMode, fingerprint },
        });
      }
      default:
        return assertNever(trustMode);
    }
  }

  private systemTrustPayload(input: { pairingCode: string; gatewayUrl: string }): object {
    return buildPairingPayloadV4({
      gatewayUrl: canonicalOrigin(input.gatewayUrl),
      pairingCode: input.pairingCode,
      tls: { mode: "system" },
    });
  }

  /** V3 pinned to the served leaf, or V2 when the gateway has no fingerprint. */
  private compatibilityPayload(input: { pairingCode: string; gatewayUrl: string }): object {
    const fingerprint = this.tlsFingerprintSha256;
    return fingerprint
      ? buildPairingPayloadV3({
          gatewayUrl: input.gatewayUrl,
          pairingCode: input.pairingCode,
          fingerprint,
        })
      : buildPairingPayloadV2({
          gatewayUrl: input.gatewayUrl,
          pairingCode: input.pairingCode,
        });
  }

  /** The phone a pending code was minted for; refuses a code that is not pending. */
  private platformFor(pairingCode: string): PairingPlatform | null {
    return pairingPlatformForKind(this.pendingKind(pairingCode));
  }

  /** The device kind a pending code was minted for; refuses a code that is not pending. */
  private pendingKind(pairingCode: string): DeviceKind {
    const kind = this.options.pairingKind(pairingCode);
    if (kind === null) {
      throw new BadRequestError(
        "This pairing code has expired or was already used. Create a new one.",
      );
    }
    return kind;
  }
}

/** Whether any client verifies the gateway at this address without pinning its certificate. */
function isPubliclyTrusted(option: PairingAddressOption): boolean {
  return option.usable && (option.systemTrust || option.kind === "relay");
}

/**
 * The list, best first, with a host that is publicly trusted at one address
 * left out at its others, and a refused host named once.
 */
function eachHostOnce(options: PairingAddressOption[]): PairingAddressOption[] {
  const trusted = new Set<string>();
  const refused = new Set<string>();
  return options.filter((option) => {
    if (trusted.has(option.host)) return false;
    if (isPubliclyTrusted(option)) trusted.add(option.host);
    if (option.usable) return true;
    if (refused.has(option.host)) return false;
    refused.add(option.host);
    return true;
  });
}

/** The list for a browser that refuses the gateway's own certificate, while any address is trusted. */
function refuseUntrusted(options: PairingAddressOption[]): PairingAddressOption[] {
  const trusted = options.filter(isPubliclyTrusted);
  if (trusted.length === 0) return options;
  const others = options
    .filter((option) => !isPubliclyTrusted(option))
    .map((option): PairingAddressOption => {
      const { gatewayUrl, host, label } = option;
      const reason = option.usable ? BROWSER_REFUSES_REASON : option.reason;
      return { gatewayUrl, host, label, usable: false, reason };
    });
  return [...trusted, ...others];
}

/** Whether `raw` names exactly the canonical `origin`; a URL that is not a bare origin does not. */
function sameOrigin(origin: string, raw: string): boolean {
  try {
    return canonicalOrigin(raw) === origin;
  } catch {
    return false;
  }
}

function canonicalOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestError("gatewayUrl must be an absolute HTTPS origin");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    throw new BadRequestError("gatewayUrl must be an absolute HTTPS origin");
  }
  return url.origin;
}
