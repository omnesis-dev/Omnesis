// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The addresses the Access page gives an agent, each with the certificate a
 * client meets there. It says what is so; which agent can use which address
 * is the page's own rule, by where the agent runs and what it can trust.
 */

import {
  isLoopbackUrl,
  narrowOAuthOverviewUrls,
  resolveLocalOAuthUrls,
  resolveOAuthOverviewUrls,
  type OAuthIssuerSource,
} from "./oauth-urls.js";
import type { ServedResource } from "./served-by-gateway.js";
import type { LocalMcpState } from "../local-mcp-listener.js";
import type { PublicAddressSource } from "../public-address.js";
import type { GatewayAddresses } from "../remote-access/gateway-addresses.js";
import type { McpAddresses } from "../remote-access/mcp-addresses.js";
import type { AgentCertificateTrust } from "../tls-lifecycle/agent-trust.js";

export interface AgentAddressesOptions {
  /** The gateway's public address, read on every request so a saved one applies at once. */
  publicAddress?: PublicAddressSource;
  /** Actual same-machine gateway origin advertised for local-only setup. */
  loopbackBaseUrl?: string;
  additionalOAuthIssuerUrls?: OAuthIssuerSource;
  /** SHA-256 fingerprint of the certificate this gateway serves right now. */
  tlsFingerprintSha256?: string | (() => string);
  /** Who minted the served certificate and the file an agent on this machine trusts it by. */
  agentCertificateTrust?: () => AgentCertificateTrust;
  /**
   * Which addresses away from home answer MCP. Only those are listed, so a
   * client is never pointed at an address that answers 404.
   */
  mcpAddresses?: Pick<
    McpAddresses,
    "answersAt" | "settle" | "hostReach" | "pairsOnTailnetOnly" | "homeNetwork"
  >;
  /** Where the plain-HTTP address for agents on this computer stands. */
  localMcp?: () => LocalMcpState;
  /**
   * What the gateway's addresses present to a client, and which still wait for
   * their trusted certificate. Absent, no address is known to present any.
   */
  gatewayAddresses?: Pick<GatewayAddresses, "presented" | "awaitingCertificate">;
}

/** What decides where agents may sign in. */
export type AgentSignInOptions = Pick<
  AgentAddressesOptions,
  "publicAddress" | "loopbackBaseUrl" | "additionalOAuthIssuerUrls" | "mcpAddresses"
>;

const NOT_SEEN: ServedResource = { servedByGateway: false, direct: false, publiclyTrusted: false };

/** The addresses away from home agents may sign in at, resolved for one request. */
function agentUrls(options: AgentSignInOptions) {
  // Tokens and every OAuth route keep resolving from the full configuration.
  const answers = (resource: string) => options.mcpAddresses?.answersAt(resource) ?? true;
  return (requestUrl: string) => {
    const publicBaseUrl = options.publicAddress?.baseUrl();
    const mcpResourceUrls = options.publicAddress?.mcpResourceUrls();
    return narrowOAuthOverviewUrls(
      resolveOAuthOverviewUrls(
        requestUrl,
        publicBaseUrl,
        mcpResourceUrls,
        options.loopbackBaseUrl,
        options.additionalOAuthIssuerUrls,
      ),
      answers,
      // No address away from home answers MCP: the gateway's own machine still does.
      () =>
        resolveLocalOAuthUrls(
          options.loopbackBaseUrl,
          publicBaseUrl,
          mcpResourceUrls,
          options.additionalOAuthIssuerUrls,
        ),
    );
  };
}

/**
 * The origins an agent may sign in to MCP at right now, as a request to `requestUrl`
 * sees them: those away from home that answer MCP, the home network's once the owner lets
 * agents there sign in, and the loopback address, which software on the gateway's own
 * computer can always use.
 */
export async function agentSignInOrigins(
  options: AgentSignInOptions,
  requestUrl: string,
): Promise<Set<string>> {
  await options.mcpAddresses?.settle();
  const home = await options.mcpAddresses?.homeNetwork();
  return new Set([
    ...(agentUrls(options)(requestUrl)?.supportedResources ?? []).map((url) => new URL(url).origin),
    ...(home?.allowed ? home.origins : []),
    ...(options.loopbackBaseUrl ? [new URL(options.loopbackBaseUrl).origin] : []),
  ]);
}

export function createAgentAddresses(options: AgentAddressesOptions) {
  const fingerprint = () =>
    typeof options.tlsFingerprintSha256 === "function"
      ? options.tlsFingerprintSha256()
      : options.tlsFingerprintSha256;
  const urlsFor = agentUrls(options);
  /**
   * Where agents on this computer connect: the plain-HTTP loopback address while it
   * answers, with what stands in its way otherwise, and an HTTPS address, which a managed
   * integration pairs against and which serves MCP whatever becomes of the other. That is
   * the gateway's loopback address, unless the certificate served there does not name it:
   * an integration refuses such an address, so another of the gateway's stands in, one
   * whose certificate names it and that the integration trusts: by the gateway's
   * fingerprint, its own listener first, or because a public authority vouches for it.
   */
  const thisComputer = (
    resources: readonly string[],
    met: ReadonlyMap<string, ServedResource> | undefined,
  ) => {
    const local = options.localMcp?.() ?? { state: "off" as const };
    const loopback = options.loopbackBaseUrl;
    const unnamed = loopback !== undefined && met?.get(loopback)?.namesAddress === false;
    const named = resources.filter((resource) => met?.get(resource)?.namesAddress);
    const pairable =
      named.find((resource) => met?.get(resource)?.direct) ??
      named.find((resource) => met?.get(resource)?.servedByGateway) ??
      named.find((resource) => met?.get(resource)?.publiclyTrusted);
    const standIn = unnamed && pairable ? new URL(pairable).origin : null;
    return {
      state: local.state,
      resource: local.state === "listening" ? `${local.url}/mcp` : null,
      ...("port" in local ? { port: local.port } : {}),
      gatewayUrl: standIn ?? loopback ?? null,
      // Only said when it stands in an integration's way.
      ...(unnamed && !standIn ? { namesAddress: false } : {}),
    };
  };

  /** The addresses as a request to `requestUrl` sees them; null when no address answers MCP. */
  return async (requestUrl: string) => {
    await options.mcpAddresses?.settle();
    const urls = urlsFor(requestUrl);
    const home = (await options.mcpAddresses?.homeNetwork()) ?? null;
    if (!urls) return null;
    const homeResources = home?.origins.map((origin) => `${origin}/mcp`) ?? [];
    const [served, awaiting] = await Promise.all([
      options.gatewayAddresses?.presented([
        ...urls.supportedResources,
        ...homeResources,
        ...(options.loopbackBaseUrl ? [options.loopbackBaseUrl] : []),
      ]),
      options.gatewayAddresses?.awaitingCertificate(),
    ]);
    const certificateAt = (resource: string) => ({
      resource,
      ...(served?.get(resource) ?? NOT_SEEN),
    });
    return {
      resource: urls.resource,
      // Only software on the gateway's own machine can use the address it leads with.
      ...(isLoopbackUrl(urls.resource) ? { loopbackOnly: true } : {}),
      resources: urls.supportedResources.map((resource) => {
        // This computer's Tailscale address, with whether MCP there is on the Internet.
        const reach = options.mcpAddresses?.hostReach(resource);
        return {
          ...certificateAt(resource),
          ...(awaiting?.has(new URL(resource).origin) ? { certificatePending: true } : {}),
          ...(reach ? { tailscaleHost: reach } : {}),
          // MCP there may be public while pairing a machine is not.
          ...(options.mcpAddresses?.pairsOnTailnetOnly(resource)
            ? { pairsOnTailnetOnly: true }
            : {}),
        };
      }),
      tlsFingerprintSha256: fingerprint() ?? null,
      certificate: options.agentCertificateTrust?.() ?? null,
      thisComputer: thisComputer(urls.supportedResources, served),
      // The gateway's addresses on the home network, whether agents there may sign in,
      // and the certificate each presents, which decides what an agent must trust.
      ...(home
        ? {
            homeNetwork: { allowed: home.allowed, resources: homeResources.map(certificateAt) },
          }
        : {}),
    };
  };
}
