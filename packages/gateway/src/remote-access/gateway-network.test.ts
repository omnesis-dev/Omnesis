// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { hostNetworkFromText, type NetworkIdentity } from "@omnesis/core";
import { GatewayNetwork, normalizeHost, originAt } from "./gateway-network.js";

const IDENTITIES: NetworkIdentity[] = [
  { address: "192.168.1.20", label: "LAN (en0)", kind: "lan", offLan: false },
  { address: "studio-northstar.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
  {
    address: "studio.tail-example.ts.net",
    label: "Tailscale (MagicDNS)",
    kind: "tailscale-magicdns",
    offLan: true,
  },
  { address: "100.101.102.103", label: "Tailscale", kind: "tailscale", offLan: true },
];
const CONTAINER: NetworkIdentity[] = [
  { address: "172.18.0.2", label: "LAN (eth0)", kind: "lan", offLan: false },
  { address: "f00dcafe.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
];

function network(options: Partial<ConstructorParameters<typeof GatewayNetwork>[0]> = {}) {
  return new GatewayNetwork({ discoverIdentities: async () => IDENTITIES, ...options });
}

describe("where the gateway listens", () => {
  const HOSTS = {
    loopback: "localhost",
    lan: "192.168.1.20",
    otherLan: "192.168.1.21",
    localName: "omnesis.local",
    tailnetName: "studio.tail-example.ts.net",
    tailnetAddress: "100.101.102.103",
    publicName: "omnesis.example.com",
    publicAddress: "203.0.113.7",
  };
  const answeredAt = (listenAddress?: string, inContainer = false) =>
    Object.entries(HOSTS)
      .filter(([, host]) => network({ listenAddress, inContainer }).unanswered(host) === null)
      .map(([name]) => name);

  it.each([undefined, "", "0.0.0.0", "::", "[::]"])(
    "listening on every interface (%s), every address answers",
    (address) => {
      expect(answeredAt(address)).toEqual(Object.keys(HOSTS));
      expect(network({ listenAddress: address }).loopbackOnly).toBe(false);
    },
  );

  it.each(["127.0.0.1", "localhost", "::1", "[::1]"])(
    "listening on %s, only the gateway's own computer reaches it",
    (address) => {
      expect(answeredAt(address)).toEqual(["loopback"]);
      expect(network({ listenAddress: address }).loopbackOnly).toBe(true);
      expect(network({ listenAddress: address }).unanswered(HOSTS.lan)).toContain("OMNESIS_BIND");
    },
  );

  it("listening on one address, that address answers and the names that resolve on its network", () => {
    expect(answeredAt(HOSTS.lan)).toEqual(["lan", "localName", "publicName"]);
    expect(answeredAt(HOSTS.tailnetAddress)).toEqual([
      "tailnetName",
      "tailnetAddress",
      "publicName",
    ]);
    expect(network({ listenAddress: HOSTS.lan }).unanswered(HOSTS.otherLan)).toContain(HOSTS.lan);
    expect(network({ listenAddress: HOSTS.lan }).loopbackOnly).toBe(false);
  });

  it("in a container, Docker's forwarding reaches any address but the loopback one", () => {
    expect(answeredAt("172.18.0.2", true)).toEqual(Object.keys(HOSTS));
    expect(answeredAt("127.0.0.1", true)).toEqual(["loopback"]);
  });

  it("offers MCP agents only the home addresses it listens on", async () => {
    const at = (listenAddress: string) =>
      network({
        listenPort: 7600,
        listenAddress,
        advertisedLocalName: () => "omnesis.local",
        hostNames: () => [HOSTS.otherLan],
      }).homeNetworkOrigins();
    expect(await at("127.0.0.1")).toEqual([]);
    expect(await at(HOSTS.lan)).toEqual([
      "https://omnesis.local:7600",
      "https://192.168.1.20:7600",
    ]);
  });
});

describe("the home network's addresses for MCP agents", () => {
  it("lists the advertised .local name first, then the LAN addresses, and nothing on Tailscale", async () => {
    const native = network({ listenPort: 7600, advertisedLocalName: () => "omnesis.local" });
    expect(await native.homeNetworkOrigins()).toEqual([
      "https://omnesis.local:7600",
      "https://192.168.1.20:7600",
    ]);
  });

  it("without the gateway's port it offers none, rather than guess the standard one", async () => {
    expect(
      await network({ advertisedLocalName: () => "omnesis.local" }).homeNetworkOrigins(),
    ).toEqual([]);
  });

  it("behind a Docker bridge lists the host's addresses at the port Docker publishes", async () => {
    const bridged = network({
      listenPort: 7600,
      inContainer: true,
      discoverIdentities: async () => CONTAINER,
      hostNetwork: () =>
        hostNetworkFromText(
          "port 8443\nlocal-name studio-northstar.local\ninterface en0 192.168.1.81",
        ),
    });
    expect(await bridged.homeNetworkOrigins()).toEqual([
      "https://studio-northstar.local:8443",
      "https://192.168.1.81:8443",
    ]);
  });

  it("adds the given names only a local network resolves, each address once", async () => {
    const named = network({
      listenPort: 7600,
      hostNames: () => ["omnesis.example.org", "attic", "192.168.1.20"],
    });
    expect(await named.homeNetworkOrigins()).toEqual([
      "https://192.168.1.20:7600",
      "https://attic:7600",
    ]);
  });
});

describe("where the gateway is seen from", () => {
  it("on the host's own network is what it discovers, at the port it listens on", () => {
    expect(network({ listenPort: 7600 }).view(IDENTITIES, "8443")).toEqual({
      identities: IDENTITIES,
      recorded: false,
      port: "7600",
      hostNames: [],
      advertisedLocalName: null,
      container: null,
    });
    // A gateway that does not say its port is reached where the caller reached it.
    expect(network().view(IDENTITIES, "8443").port).toBe("8443");
  });

  it("in a container that shares the host's network is the same, with or without given names", () => {
    const shared = network({ inContainer: true, hostNames: () => ["192.168.1.20"] });
    expect(shared.view(IDENTITIES, "").container).toBeNull();
    expect(network({ inContainer: true }).view(IDENTITIES, "").container).toBeNull();
  });

  it("behind a bridge refuses the container's own addresses, and knows its names", () => {
    const view = network({
      listenPort: 7600,
      inContainer: true,
      advertisedLocalName: () => "omnesis.local",
      hostNames: () => ["studio.example.org", "192.168.1.81"],
    }).view(CONTAINER, "");
    expect(view).toMatchObject({
      identities: [],
      recorded: false,
      port: "7600",
      hostNames: ["192.168.1.81", "studio.example.org"],
      advertisedLocalName: null,
    });
    expect(view.container!.refused.map((r) => [r.host, r.label])).toEqual([
      ["172.18.0.2", "Docker container address"],
      ["omnesis.local", "Docker container name"],
    ]);
    expect([...view.container!.names]).toEqual([
      "172.18.0.2",
      "omnesis.local",
      "f00dcafe.local",
      "f00dcafe",
    ]);
  });

  it("the host's own record replaces what the container sees, and addresses written at install", () => {
    const recorded = (text: string) =>
      network({
        listenPort: 7600,
        inContainer: true,
        hostNames: () => ["studio.example.org", "192.168.1.81"],
        hostNetwork: () => hostNetworkFromText(text),
      }).view(CONTAINER, "");
    const view = recorded("port 8443\ninterface en0 192.168.1.90");
    expect(view).toMatchObject({ recorded: true, port: "8443", hostNames: ["studio.example.org"] });
    expect(view.identities.map((i) => i.address)).toEqual(["192.168.1.90"]);
    // A record that names no port leaves the one the gateway listens on.
    expect(recorded("interface en0 192.168.1.90").port).toBe("7600");
  });

  it("leaves out given .local names, IPv6 addresses and blanks, IPv4 addresses first", () => {
    const names = () => ["Studio.Example.org.", "studio.local", "[fd00::1]", "", "192.0.2.10"];
    expect(network({ hostNames: names }).view([], "").hostNames).toEqual([
      "192.0.2.10",
      "studio.example.org",
    ]);
  });
});

it("compares hosts without case, brackets or a trailing dot, and writes origins canonically", () => {
  expect(normalizeHost("Studio.Example.ORG.")).toBe("studio.example.org");
  expect(normalizeHost("[FD00::1]")).toBe("fd00::1");
  expect(originAt("Studio.Example.org", "7600")).toBe("https://studio.example.org:7600");
  expect(originAt("studio.example.org", "443")).toBe("https://studio.example.org");
  expect(originAt("studio.example.org", "")).toBe("https://studio.example.org");
});
