// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { fixedPublicAddress } from "../public-address.js";
import { createAgentAddresses, type AgentAddressesOptions } from "./agent-addresses.js";
import type { ServedResource } from "./served-by-gateway.js";

const DOMAIN = "https://omnesis.example.org";
const TAILSCALE = "https://studio.example-net.ts.net:8443";
const LOOPBACK = "https://localhost:7600";
const HOME = "https://omnesis.local:7600";
const FINGERPRINT = "ab".repeat(32);
const TRUSTED: ServedResource = { servedByGateway: false, direct: false, publiclyTrusted: true };
const OWN: ServedResource = { servedByGateway: true, direct: true, publiclyTrusted: false };
const UNSEEN: ServedResource = { servedByGateway: false, direct: false, publiclyTrusted: false };

type Mcp = NonNullable<AgentAddressesOptions["mcpAddresses"]>;
function mcp(over: Partial<Mcp> = {}): Mcp {
  return {
    settle: async () => {},
    answersAt: () => true,
    hostReach: () => null,
    homeNetwork: async () => null,
    ...over,
  };
}

function facts(met: Record<string, ServedResource> = {}, awaiting: string[] = []) {
  return {
    presented: vi.fn(async () => new Map(Object.entries(met))),
    awaitingCertificate: vi.fn(async () => new Set(awaiting)),
  };
}

describe("createAgentAddresses", () => {
  test("gives each address the certificate a client meets there", async () => {
    const gatewayAddresses = facts({ [`${DOMAIN}/mcp`]: TRUSTED, [`${TAILSCALE}/mcp`]: OWN });
    const overview = await createAgentAddresses({
      publicAddress: fixedPublicAddress(DOMAIN, [`${TAILSCALE}/mcp`]),
      tlsFingerprintSha256: FINGERPRINT,
      agentCertificateTrust: () => ({ kind: "self-signed", trustFile: "/srv/tls/cert.pem" }),
      mcpAddresses: mcp({ hostReach: (url) => (url.startsWith(TAILSCALE) ? "public" : null) }),
      gatewayAddresses,
    })(`${DOMAIN}/admin/access`);
    expect(overview).toEqual({
      resource: `${DOMAIN}/mcp`,
      resources: [
        { resource: `${DOMAIN}/mcp`, ...TRUSTED },
        { resource: `${TAILSCALE}/mcp`, ...OWN, tailscaleHost: "public" },
      ],
      tlsFingerprintSha256: FINGERPRINT,
      certificate: { kind: "self-signed", trustFile: "/srv/tls/cert.pem" },
      thisComputer: { state: "off", resource: null, gatewayUrl: null },
    });
  });

  test("an address that did not answer is listed as presenting nothing, and marked while it waits", async () => {
    const overview = await createAgentAddresses({
      publicAddress: fixedPublicAddress(DOMAIN),
      gatewayAddresses: facts({}, [DOMAIN]),
    })(`${DOMAIN}/admin/access`);
    expect(overview!.resources).toEqual([
      { resource: `${DOMAIN}/mcp`, ...UNSEEN, certificatePending: true },
    ]);
    expect(overview).toMatchObject({ tlsFingerprintSha256: null, certificate: null });
  });

  test("without a way to look, no address is said to present anything", async () => {
    const overview = await createAgentAddresses({ publicAddress: fixedPublicAddress(DOMAIN) })(
      `${DOMAIN}/admin/access`,
    );
    expect(overview!.resources).toEqual([{ resource: `${DOMAIN}/mcp`, ...UNSEEN }]);
  });

  test("lists no address that does not answer MCP, falling back to this machine's own", async () => {
    const overview = await createAgentAddresses({
      publicAddress: fixedPublicAddress(DOMAIN),
      loopbackBaseUrl: LOOPBACK,
      mcpAddresses: mcp({ answersAt: (url) => !url.startsWith(DOMAIN) }),
      gatewayAddresses: facts(),
    })(`${DOMAIN}/admin/access`);
    expect(overview).toMatchObject({ resource: `${LOOPBACK}/mcp`, loopbackOnly: true });
  });

  test("with no address at all there is nothing to set up, and nothing is asked", async () => {
    const gatewayAddresses = facts();
    expect(await createAgentAddresses({ gatewayAddresses })(`${DOMAIN}/admin/access`)).toBeNull();
    expect(gatewayAddresses.presented).not.toHaveBeenCalled();
    expect(gatewayAddresses.awaitingCertificate).not.toHaveBeenCalled();
  });

  test("the home network's addresses carry their certificates too", async () => {
    const gatewayAddresses = facts({ [`${HOME}/mcp`]: OWN });
    const overview = await createAgentAddresses({
      publicAddress: fixedPublicAddress(DOMAIN),
      mcpAddresses: mcp({ homeNetwork: async () => ({ allowed: true, origins: [HOME] }) }),
      gatewayAddresses,
    })(`${DOMAIN}/admin/access`);
    expect(overview!.homeNetwork).toEqual({
      allowed: true,
      resources: [{ resource: `${HOME}/mcp`, ...OWN }],
    });
    expect(gatewayAddresses.presented).toHaveBeenCalledWith([`${DOMAIN}/mcp`, `${HOME}/mcp`]);
  });

  test("this computer's plain address is given only while it answers", async () => {
    const on = async (localMcp: AgentAddressesOptions["localMcp"]) =>
      (await createAgentAddresses({
        publicAddress: fixedPublicAddress(DOMAIN),
        loopbackBaseUrl: LOOPBACK,
        tlsFingerprintSha256: () => FINGERPRINT,
        localMcp,
      })(`${DOMAIN}/admin/access`))!.thisComputer;
    expect(
      await on(() => ({ state: "listening", url: "http://localhost:7601", port: 7601 })),
    ).toEqual({
      state: "listening",
      resource: "http://localhost:7601/mcp",
      port: 7601,
      gatewayUrl: LOOPBACK,
    });
    expect(await on(() => ({ state: "port-in-use", port: 7601 }))).toEqual({
      state: "port-in-use",
      resource: null,
      port: 7601,
      gatewayUrl: LOOPBACK,
    });
  });
});
