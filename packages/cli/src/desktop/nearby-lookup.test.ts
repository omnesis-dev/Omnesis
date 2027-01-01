// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import {
  managedDesktopNearbySnapshotSchema,
  type findNearbyServices,
  type NearbyService,
} from "@omnesis/core";
import { DesktopNearbyLookup, nearbyLibraryAddresses } from "./nearby-lookup.js";

const library = (change: Partial<NearbyService> = {}): NearbyService => ({
  host: "omnesis-18601.local",
  port: 18601,
  addresses: ["192.168.1.2"],
  text: { v: "1", scheme: "https", fp: "ab".repeat(32) },
  ...change,
});
const wanted = () => new AbortController().signal;

describe("addresses worth trying", () => {
  it("takes the private address and port of a library", () => {
    expect(nearbyLibraryAddresses([library()])).toEqual([{ address: "192.168.1.2", port: 18601 }]);
  });

  it.each<[string, Partial<NearbyService>]>([
    ["a public address", { addresses: ["203.0.113.9"] }],
    ["this computer", { addresses: ["127.0.0.1"] }],
    ["a link-local address", { addresses: ["169.254.10.2"] }],
    ["a name instead of an address", { addresses: ["library.example.com"] }],
    ["an address with something behind it", { addresses: ["192.168.1.2@203.0.113.9"] }],
    ["a port that is none", { port: 0 }],
    ["a port out of range", { port: 70_000 }],
    ["a host outside the local network", { host: "library.example.com" }],
    ["a host that is no name", { host: "a b.local" }],
    ["an unencrypted scheme", { text: { v: "1", scheme: "http" } }],
    ["another version", { text: { v: "2", scheme: "https" } }],
    ["no text", { text: {} }],
  ])("refuses %s", (_, change) => {
    expect(nearbyLibraryAddresses([library(change)])).toEqual([]);
  });

  it("offers nothing but the address and the port, once", () => {
    const [candidate, ...rest] = nearbyLibraryAddresses([library(), library()]);
    expect(Object.keys(candidate!)).toEqual(["address", "port"]);
    expect(rest).toEqual([]);
  });

  it("lets every service have its first address before any has a second", () => {
    const crowd = library({ addresses: [1, 2, 3].map((last) => `10.0.0.${last}`) });
    expect(nearbyLibraryAddresses([crowd, library()]).map(({ address }) => address)).toEqual([
      crowd.addresses[0],
      "192.168.1.2",
      crowd.addresses[1],
      crowd.addresses[2],
    ]);
  });
});

describe("the lookup", () => {
  function setup(find: typeof findNearbyServices = async () => [library()]) {
    let time = 0;
    const search = vi.fn(find);
    const lookup = new DesktopNearbyLookup(search, () => time);
    return {
      search,
      lookup,
      pass: (ms: number) => (time += ms),
    };
  }

  it("is looking until it finds the library, then offers it while it is fresh", async () => {
    const { lookup, search, pass } = setup();
    expect(lookup.state).toBe("finding");
    await expect(lookup.snapshot(wanted())).resolves.toEqual([
      { address: "192.168.1.2", port: 18601 },
    ]);
    expect(lookup.state).toBe("ready");
    pass(10_000);
    await lookup.snapshot(wanted());
    expect(search).toHaveBeenCalledTimes(1);
    expect(managedDesktopNearbySnapshotSchema.parse(lookup.remaining())).toMatchObject({
      state: "ready",
      candidates: [{ address: "192.168.1.2", port: 18601, remainingMs: 20_000 }],
    });
    pass(20_000);
    expect(lookup.state).toBe("finding");
    expect(managedDesktopNearbySnapshotSchema.parse(lookup.remaining()).candidates).toEqual([]);
  });

  it("is not available when this computer cannot search, and recovers by itself", async () => {
    let blocked = true;
    const { lookup, search, pass } = setup(async () => {
      if (blocked) throw new Error("not permitted");
      return [library()];
    });
    await expect(lookup.snapshot(wanted())).resolves.toEqual([]);
    expect(lookup.state).toBe("unavailable");
    expect(managedDesktopNearbySnapshotSchema.parse(lookup.remaining())).toMatchObject({
      state: "unavailable",
      candidates: [],
    });
    blocked = false;
    await lookup.snapshot(wanted());
    expect(search).toHaveBeenCalledTimes(1);
    pass(30_000);
    await lookup.snapshot(wanted());
    expect(lookup.state).toBe("ready");
  });

  it("does not hold up a connection for a slow search, and keeps what that finds", async () => {
    let finish!: (services: NearbyService[]) => void;
    const { lookup, search } = setup(() => new Promise((resolve) => (finish = resolve)));
    await expect(lookup.snapshot(wanted())).resolves.toEqual([]);
    expect(lookup.state).toBe("finding");
    const second = lookup.snapshot(wanted());
    finish([library()]);
    await expect(second).resolves.toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("offers a crowd eight at a time, so that every address gets its turn", async () => {
    const crowd = Array.from({ length: 11 }, (_, at) => library({ addresses: [`10.0.0.${at}`] }));
    const { lookup } = setup(async () => crowd);
    const offered = new Set<string>();
    for (let turn = 0; turn < 11; turn++) {
      const candidates = (await lookup.snapshot(wanted())) as Array<{ address: string }>;
      expect(candidates).toHaveLength(8);
      for (const { address } of candidates) offered.add(address);
    }
    expect(offered.size).toBe(11);
  });

  it("ends its search when it is closed, and starts no other", async () => {
    const { lookup, search } = setup(
      (_type, _ms, signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    );
    const waiting = lookup.snapshot(wanted());
    await lookup.close();
    await expect(waiting).resolves.toEqual([]);
    await expect(lookup.snapshot(wanted())).rejects.toThrow();
    expect(lookup.remaining()).toBeUndefined();
    expect(search).toHaveBeenCalledTimes(1);
  });
});
