// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { GatewayAddresses, type GatewayAddressesOptions } from "./gateway-addresses.js";
import { GatewayNetwork } from "./gateway-network.js";
import type { RelayAddressStatus } from "./relay-address.js";
import type { ServedResource } from "../access/served-by-gateway.js";

const RELAY = "https://quiet-river.relay.example.net";
const DEVICE = "https://gateway.tail0000.ts.net";
const PUBLISHED = "https://studio.tail0000.ts.net:8443";

function relayStatus(over: Partial<RelayAddressStatus> = {}): RelayAddressStatus {
  return {
    enabled: true,
    publicOrigin: RELAY,
    enrollment: { state: "enrolled" },
    certificate: { state: "valid" },
    publicMcp: { ready: true },
    ...over,
  };
}

const device = (origin: string | null, { trusted = true, pending = false } = {}) => ({
  tailnetOrigin: () => origin,
  tailnetCertificateTrusted: () => trusted,
  tailnetCertificatePending: () => pending,
});

function addresses(over: Partial<GatewayAddressesOptions> = {}): GatewayAddresses {
  return new GatewayAddresses({
    network: new GatewayNetwork({ discoverIdentities: async () => [] }),
    declared: () => [],
    certifiedHosts: () => [],
    presented: async () => new Map(),
    ...over,
  });
}

describe("GatewayAddresses", () => {
  test("hands out the one network it was given", () => {
    const network = new GatewayNetwork({ discoverIdentities: async () => [] });
    expect(addresses({ network }).network).toBe(network);
  });

  test("a gateway with no way in from away has none", async () => {
    const none = addresses();
    expect(await none.relay()).toBeNull();
    expect(none.tailnet()).toBeNull();
    expect(await none.published()).toBeNull();
    expect(none.declared()).toEqual([]);
    expect(none.certifiedHosts()).toEqual([]);
    expect(await none.awaitingCertificate()).toEqual(new Set());
  });

  test("reads every address afresh, so one that comes or goes is seen at once", async () => {
    let connected = false;
    let status = relayStatus({ enabled: false });
    let declared: string[] = [];
    let certified: string[] = [];
    const live = addresses({
      relay: { status: async () => status },
      tailscale: { ...device(null), tailnetOrigin: () => (connected ? DEVICE : null) },
      declared: () => declared,
      certifiedHosts: () => certified,
    });
    expect(await live.relay()).toMatchObject({ origin: RELAY, ready: false });
    expect(live.tailnet()).toBeNull();
    connected = true;
    status = relayStatus();
    declared = ["https://omnesis.example.org"];
    certified = ["studio.tail0000.ts.net"];
    expect(await live.relay()).toMatchObject({ origin: RELAY, ready: true });
    expect(live.tailnet()).toEqual({ origin: DEVICE, trusted: true });
    expect(live.declared()).toEqual(declared);
    expect(live.certifiedHosts()).toEqual(certified);
  });

  test("a relay whose status cannot be read is an error, not a gateway without one", async () => {
    const broken = addresses({ relay: { status: () => Promise.reject(new Error("no answer")) } });
    await expect(broken.relay()).rejects.toThrow("no answer");
  });

  test("names the port Tailscale on this computer publishes the gateway at", async () => {
    const published = addresses({
      hostTailscale: {
        status: async () => ({
          state: "available",
          dnsName: "studio.tail0000.ts.net",
          version: "1.104.6",
          port: 8443,
          url: PUBLISHED,
          servesGateway: true,
          publicGateway: false,
          publicUrls: [],
          taken: [],
        }),
      },
    });
    expect(await published.published()).toEqual({ origin: PUBLISHED, internet: false });
  });

  test("Tailscale's address answers the Internet only through Funnel, and only while the owner lets the API", async () => {
    const at = async (funnel: boolean, api?: boolean) =>
      addresses({
        hostTailscale: {
          status: async () => ({
            state: "available",
            dnsName: "studio.tail0000.ts.net",
            version: "1.104.6",
            port: 8443,
            url: PUBLISHED,
            servesGateway: true,
            publicGateway: funnel,
            publicUrls: funnel ? [PUBLISHED] : [],
            taken: [],
          }),
        },
        ...(api === undefined ? {} : { apiAnswersInternet: () => api }),
      }).published();
    expect(await at(true)).toEqual({ origin: PUBLISHED, internet: true });
    expect(await at(true, true)).toEqual({ origin: PUBLISHED, internet: true });
    expect(await at(true, false)).toEqual({ origin: PUBLISHED, internet: false });
    expect(await at(false, true)).toEqual({ origin: PUBLISHED, internet: false });
  });

  test("what the owner declared and what an address presents stay two separate answers", async () => {
    const own: ServedResource = { servedByGateway: true, direct: true, publiclyTrusted: false };
    const presented = vi.fn(async (urls: readonly string[]) => new Map(urls.map((u) => [u, own])));
    const url = "https://omnesis.example.org";
    const misdeclared = addresses({ declared: () => [url], presented });
    expect(misdeclared.declared()).toEqual([url]);
    expect((await misdeclared.presented([url])).get(url)).toEqual(own);
    expect(misdeclared.declared()).toEqual([url]);
  });
});

describe("awaitingCertificate", () => {
  test("names the tailnet device and the relay while their certificates are on the way", async () => {
    const waiting = addresses({
      tailscale: device(DEVICE, { pending: true }),
      relay: { status: async () => relayStatus({ certificate: { state: "bootstrap" } }) },
    });
    expect([...(await waiting.awaitingCertificate())]).toEqual([DEVICE, RELAY]);
  });

  test("names nothing once issued, without the features, or when the relay cannot say", async () => {
    expect(
      await addresses({
        tailscale: device(DEVICE),
        relay: { status: async () => relayStatus() },
      }).awaitingCertificate(),
    ).toEqual(new Set());
    expect(
      await addresses({
        tailscale: device(null, { pending: true }),
        relay: { status: () => Promise.reject(new Error("relay unavailable")) },
      }).awaitingCertificate(),
    ).toEqual(new Set());
  });

  test("an address that is not known yet, or is not one, is not waited for", async () => {
    for (const publicOrigin of [undefined, "not an address"])
      expect(
        await addresses({
          relay: {
            status: async () =>
              relayStatus({ publicOrigin, certificate: { state: "unconfigured" } }),
          },
        }).awaitingCertificate(),
      ).toEqual(new Set());
  });
});
