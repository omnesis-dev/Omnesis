// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import {
  awayChoices,
  homeAddresses,
  initialLocation,
  locationHarnessAddress,
  locationOauth,
  machineAddress,
  machineProblem,
  // @ts-expect-error — portal modules are plain JS.
} from "./agent-location.js";

const LOCAL = "https://localhost:7600/mcp";
const PLAIN = "http://localhost:7601/mcp";
const HOME = "https://omnesis.local:7600/mcp";
const DOMAIN = "https://omnesis.example.org/mcp";

describe("the address on this computer", () => {
  test("is the plain one while it listens", () => {
    expect(machineAddress({ thisComputer: { state: "listening", resource: PLAIN, port: 7601 } })).toEqual({
      resource: PLAIN,
      plain: true,
      state: "listening",
      port: 7601,
      needsTrust: false,
    });
    expect(machineAddress({ thisComputer: { state: "listening", resource: PLAIN } }).port).toBeNull();
  });

  test("is otherwise the gateway's own, a loopback one it leads with, or none", () => {
    expect(machineAddress({ thisComputer: { state: "failed", port: 7601, gatewayUrl: "https://localhost:7600" } })).toEqual({
      resource: LOCAL,
      plain: false,
      state: "failed",
      port: 7601,
      needsTrust: true,
    });
    expect(machineAddress({ resource: LOCAL, loopbackOnly: true })).toEqual({
      resource: LOCAL,
      plain: false,
      state: "off",
      port: null,
      needsTrust: true,
    });
    expect(machineAddress({ resource: DOMAIN }).resource).toBeNull();
    expect(machineAddress(null).resource).toBeNull();
  });

  test("one a public authority vouches for needs no certificate step, and none is mentioned", () => {
    const named = { resource: DOMAIN, servedByGateway: true, direct: true, publiclyTrusted: true, namesAddress: true };
    const thisComputer = { state: "port-in-use", port: 7601, gatewayUrl: "https://omnesis.example.org" };
    const stoodIn = machineAddress({ resource: DOMAIN, resources: [named], thisComputer });
    expect(stoodIn).toMatchObject({ resource: DOMAIN, needsTrust: false });
    expect(JSON.stringify(machineProblem(stoodIn))).not.toContain("certificate step");
    const own = machineAddress({ resource: DOMAIN, resources: [{ ...named, publiclyTrusted: false }], thisComputer });
    expect(JSON.stringify(machineProblem(own))).toContain("a certificate step that not every agent supports");
  });

  test("each reason the plain one is not given is its own, and listening needs none", () => {
    const reasons = ["port-in-use", "failed", "container", "starting", "off"].map((state) =>
      JSON.stringify(machineProblem({ state, port: 7601 })),
    );
    expect(new Set(reasons).size).toBe(5);
    expect(reasons[1]).toContain("couldn't start on port 7601");
    expect(reasons[3]).toContain("still starting");
    expect(machineProblem({ state: "listening" })).toBeNull();
    expect(JSON.stringify(machineProblem({ state: "unheard-of" }))).toBe(reasons[4]);
  });
});

describe("the addresses elsewhere", () => {
  test("at home they are offered once the gateway listens beyond this computer", () => {
    expect(homeAddresses(null)).toEqual({ offered: false, allowed: false, entries: [] });
    expect(homeAddresses({ homeNetwork: { allowed: "yes" } })).toEqual({ offered: true, allowed: false, entries: [] });
    expect(homeAddresses({ homeNetwork: { allowed: true, resources: [{ resource: HOME }] } })).toEqual({
      offered: true,
      allowed: true,
      entries: [{ resource: HOME }],
    });
  });

  test("away from home the loopback address is not one of them", () => {
    const local = { resource: LOCAL, loopbackOnly: true };
    expect(awayChoices(local)).toMatchObject({ options: [], selectable: false, initial: null });
    expect(initialLocation(local)).toBe("machine");
    const domain = { resource: DOMAIN };
    expect(awayChoices(domain).initial).toBe(DOMAIN);
    expect(initialLocation(domain)).toBe("away");
  });
});

describe("the gateway as one location's agents see it", () => {
  const oauth = {
    resource: DOMAIN,
    resources: [{ resource: DOMAIN, publiclyTrusted: true }],
    homeNetwork: { allowed: true, resources: [{ resource: HOME, servedByGateway: true, direct: true }] },
    thisComputer: { state: "off", gatewayUrl: "https://localhost:7600" },
  };

  test("away from home it is the overview, at the address chosen", () => {
    expect(locationOauth(oauth, "away", DOMAIN)).toBe(oauth);
    expect(locationOauth(oauth, "away", "https://other.example.org/mcp")).toEqual({
      ...oauth,
      resource: "https://other.example.org/mcp",
    });
  });

  test("at home it is the home addresses and their certificates", () => {
    expect(locationOauth(oauth, "home", HOME)).toMatchObject({ resource: HOME, resources: oauth.homeNetwork.resources });
  });

  test("on this computer the plain address presents nothing, and HTTPS the gateway's own", () => {
    const plain = { ...oauth, thisComputer: { state: "listening", resource: PLAIN } };
    expect(locationOauth(plain, "machine", PLAIN).resources).toEqual([]);
    expect(locationOauth(oauth, "machine", LOCAL).resources).toEqual([
      { resource: LOCAL, servedByGateway: true, direct: true, publiclyTrusted: false },
    ]);
    const checked = { resource: LOCAL, servedByGateway: true, direct: true, publiclyTrusted: true };
    expect(locationOauth({ ...oauth, resources: [checked] }, "machine", LOCAL).resources).toEqual([checked]);
    expect(locationOauth({ ...oauth, resources: undefined }, "machine", LOCAL).resources).toHaveLength(1);
  });

  test("a managed integration pairs over HTTPS only", () => {
    const harness = (one: object, where: string, resource?: string) => locationHarnessAddress(one, where, resource);
    expect(harness(oauth, "machine", LOCAL)).toEqual({ gatewayUrl: "https://localhost:7600", servedByGateway: true, direct: true });
    expect(harness({}, "machine", LOCAL)).toMatchObject({ gatewayUrl: "https://localhost:7600" });
    expect(harness({}, "machine", PLAIN)).toBeNull();
    expect(harness({}, "machine")).toBeNull();
    expect(harness(oauth, "home", HOME)).toEqual({ gatewayUrl: "https://omnesis.local:7600", servedByGateway: true, direct: true });
    expect(harness(oauth, "home", DOMAIN)).toBeNull();
    expect(harness(oauth, "away", DOMAIN)).toBeNull();
  });

  test("it is told what stands in the way of the address it pairs at", () => {
    const at = (thisComputer: object, entries: object[] = []) =>
      locationHarnessAddress({ ...oauth, resources: entries, thisComputer: { state: "off", ...thisComputer } }, "machine", LOCAL);
    const own = { servedByGateway: true, direct: true };
    // The loopback address the certificate does not name, with nothing to stand in for it.
    expect(at({ gatewayUrl: "https://localhost:7600", namesAddress: false })).toEqual({
      gatewayUrl: "https://localhost:7600",
      ...own,
      namesAddress: false,
    });
    // One that stands in: this computer's own Tailscale name needs nothing more here, the
    // gateway's own Tailscale device does.
    const TAILNET = "https://studio.example-net.ts.net:7600";
    const entry = { resource: `${TAILNET}/mcp`, ...own, publiclyTrusted: true, namesAddress: true, pairsOnTailnetOnly: true };
    expect(at({ gatewayUrl: TAILNET }, [{ ...entry, tailscaleHost: "private" }])).toEqual({ gatewayUrl: TAILNET, ...own });
    expect(at({ gatewayUrl: TAILNET }, [entry])).toEqual({ gatewayUrl: TAILNET, ...own, pairsOnTailnetOnly: true });
  });
});
