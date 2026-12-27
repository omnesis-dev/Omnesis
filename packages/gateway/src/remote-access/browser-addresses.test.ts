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
    await addresses.refresh();
    expect(addresses.current()).toEqual([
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
    await addresses.refresh();
    expect(addresses.current()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });

  test("looks again only once the list is stale, and drops an address that is gone", async () => {
    const { addresses, toRegister, pass } = book();
    await addresses.refresh();
    await addresses.refresh();
    expect(toRegister).toHaveBeenCalledTimes(1);
    toRegister.mockResolvedValue([DOMAIN]);
    pass(60_000);
    await addresses.refresh();
    expect(addresses.current()).toEqual([{ origin: DOMAIN, via: "direct" }]);
  });

  test("keeps the last list when a look-up fails", async () => {
    const { addresses, toRegister, pass } = book();
    await addresses.refresh();
    toRegister.mockRejectedValue(new Error("no answer"));
    pass(60_000);
    await addresses.refresh();
    expect(addresses.current()).toHaveLength(3);
  });

  test("a slow look-up does not hold up the reader, and its answer is used later", async () => {
    let answer: (origins: string[]) => void = () => undefined;
    const { addresses } = book({
      waitMs: 1,
      addresses: { toRegister: () => new Promise((resolve) => (answer = resolve)) },
    });
    await addresses.refresh();
    expect(addresses.current()).toBeUndefined();
    answer([DOMAIN]);
    await vi.waitFor(() => expect(addresses.current()).toHaveLength(1));
  });
});
