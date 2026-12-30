// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { BrowserAddresses, type BrowserAddressesOptions } from "./browser-addresses.js";

const RELAY = "https://g-example.relay.example.com";
const DEVICE = "https://gateway.tailnet.example.com";
const DOMAIN = "https://omnesis.example.org";

function book(options: Partial<BrowserAddressesOptions> & { origins?: string[] } = {}) {
  let time = 0;
  const toRegister = vi.fn(() => Promise.resolve(options.origins ?? [RELAY, DOMAIN, DEVICE]));
  const addresses = new BrowserAddresses({
    addresses: { toRegister },
    relay: () => Promise.resolve({ origin: RELAY, trusted: true }),
    tailnet: () => ({ origin: DEVICE, trusted: true }),
    now: () => time,
    ...options,
  });
  return { addresses, toRegister, pass: (ms: number) => void (time += ms) };
}

describe("BrowserAddresses", () => {
  test("names the relay's address apart from the direct ones", async () => {
    const { addresses } = book();
    expect(await addresses.list()).toEqual([
      { origin: RELAY, via: "relay" },
      { origin: DOMAIN, via: "direct" },
      { origin: DEVICE, via: "direct" },
    ]);
  });

  test("leaves out an address presenting a certificate browsers refuse", async () => {
    const { addresses } = book({
      relay: () => Promise.resolve({ origin: RELAY, trusted: false }),
      tailnet: () => ({ origin: DEVICE, trusted: false }),
    });
    expect(await addresses.list()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });

  test("looks again only once the list is stale, and drops an address that is gone", async () => {
    const { addresses, toRegister, pass } = book();
    await addresses.list();
    await addresses.list();
    expect(toRegister).toHaveBeenCalledTimes(1);
    toRegister.mockResolvedValue([DOMAIN]);
    pass(60_000);
    expect(await addresses.list()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });

  test("keeps the last list when a look-up fails", async () => {
    const { addresses, toRegister, pass } = book();
    await addresses.list();
    toRegister.mockRejectedValue(new Error("no answer"));
    pass(60_000);
    expect(await addresses.list()).toHaveLength(3);
  });

  test("a slow look-up does not hold up the reader, and its answer is used later", async () => {
    let answer: (origins: string[]) => void = () => undefined;
    const { addresses } = book({
      waitMs: 1,
      addresses: { toRegister: () => new Promise((resolve) => (answer = resolve)) },
    });
    expect(await addresses.list()).toBeUndefined();
    answer([DOMAIN]);
    await vi.waitFor(async () => expect(await addresses.list()).toHaveLength(1));
  });

  test("a first look-up that fails is not the same as no addresses, and is tried again", async () => {
    const { addresses, toRegister } = book();
    toRegister.mockRejectedValueOnce("no answer");
    expect(await addresses.list()).toBeUndefined();
    expect(await addresses.list()).toHaveLength(3);
  });

  test("a gateway with neither a relay nor a Tailscale device lists its own addresses", async () => {
    const addresses = new BrowserAddresses({
      addresses: { toRegister: async () => [DOMAIN] },
    });
    expect(await addresses.list()).toEqual([{ origin: DOMAIN, via: "direct" }]);
    // The real clock: moments later, the list is still current.
    expect(await addresses.list()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });

  test("a relay or device with no address yet changes nothing", async () => {
    const { addresses } = book({
      origins: [DOMAIN],
      relay: async () => null,
      tailnet: () => null,
    });
    expect(await addresses.list()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });
});
