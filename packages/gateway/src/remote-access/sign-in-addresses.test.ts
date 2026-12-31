// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { SignInAddresses } from "./sign-in-addresses.js";
import type { AddressCheckResult } from "./address-check.js";
import type { AwayAddress } from "./mcp-addresses.js";

const DOMAIN = "https://omnesis.example.org";
const RELAY = "https://gw-fictional.relay.example.net";
const HOST = "https://studio.example-net.ts.net";

function addresses(rows: AwayAddress[], ok: (origin: string) => boolean | Promise<boolean>) {
  let now = 1_000;
  const check = vi.fn(async (origin: string) => ({ ok: await ok(origin) }) as AddressCheckResult);
  const signIn = new SignInAddresses({
    addresses: { awayFromHome: async () => rows },
    checks: { check },
    now: () => now,
    checkWaitMs: 20,
  });
  return { signIn, check, pass: (ms: number) => (now += ms) };
}

const all: AwayAddress[] = [
  { origin: DOMAIN, reach: "unknown" },
  { origin: RELAY, reach: "unknown" },
  { origin: HOST, reach: "private" },
];

describe("the gateway's addresses for a sign-in", () => {
  test("setup lists every one a provider accepts, reachable or not", async () => {
    const { signIn, check } = addresses(
      [...all, { origin: "https://192.0.2.10:7600", reach: "unknown" }],
      () => false,
    );
    expect(await signIn.toRegister()).toEqual([DOMAIN, RELAY, HOST]);
    expect(check).not.toHaveBeenCalled();
  });

  test("a sign-in starts with the address the client is on, without asking it", async () => {
    const { signIn, check } = addresses(all, () => true);
    expect(await signIn.forClient("studio.example-net.ts.net")).toEqual([HOST, DOMAIN, RELAY]);
    expect(check.mock.calls.map(([origin]) => origin)).toEqual([DOMAIN, RELAY]);
  });

  test("a name the gateway's own certificate covers is one more, once", async () => {
    const own = "https://attic.example-net.ts.net:7600";
    const signIn = new SignInAddresses({
      addresses: { awayFromHome: async () => all },
      checks: { check: async () => ({ ok: true }) as AddressCheckResult },
      ownOrigins: () => [own, `${HOST}:7600`],
    });
    expect(await signIn.toRegister()).toEqual([DOMAIN, RELAY, HOST, own]);
    expect(await signIn.forClient("attic.example-net.ts.net:7600")).toEqual([own, DOMAIN, RELAY]);
    expect(await signIn.forClient("192.0.2.10:7600")).toEqual([DOMAIN, RELAY]);
  });

  test("a name on the Tailscale network alone is left out for a client elsewhere", async () => {
    const { signIn } = addresses(all, () => true);
    expect(await signIn.forClient("192.0.2.10:7600")).toEqual([DOMAIN, RELAY]);
    expect(await signIn.forClient(undefined)).toEqual([DOMAIN, RELAY]);
  });

  test("an address that does not answer is left out until it is asked again", async () => {
    let up = false;
    const { signIn, check, pass } = addresses(all.slice(0, 1), () => up);
    expect(await signIn.forClient("localhost:7600")).toEqual([]);
    up = true;
    expect(await signIn.forClient("localhost:7600")).toEqual([]);
    expect(check).toHaveBeenCalledOnce();
    pass(60_000);
    expect(await signIn.forClient("localhost:7600")).toEqual([DOMAIN]);
  });

  test("an address that never answers does not hold the sign-in up", async () => {
    const { signIn } = addresses(all, (origin) =>
      origin === DOMAIN ? new Promise<boolean>(() => {}) : true,
    );
    expect(await signIn.forClient("localhost:7600")).toEqual([RELAY]);
  });

  test("an address whose check fails outright is left out", async () => {
    const { signIn } = addresses(all, (origin) =>
      origin === DOMAIN ? Promise.reject(new Error("resolver unavailable")) : true,
    );
    expect(await signIn.forClient("localhost:7600")).toEqual([RELAY]);
  });

  test("uses the real clock and its own wait when it is given neither", async () => {
    const check = vi.fn(async () => ({ ok: true }) as AddressCheckResult);
    const signIn = new SignInAddresses({
      addresses: { awayFromHome: async () => all.slice(0, 1) },
      checks: { check },
    });
    expect(await signIn.forClient("localhost:7600")).toEqual([DOMAIN]);
    expect(await signIn.forClient("localhost:7600")).toEqual([DOMAIN]);
    expect(check).toHaveBeenCalledOnce();
  });

  test("an address open to the Internet is offered without asking it", async () => {
    const { signIn, check } = addresses([{ origin: HOST, reach: "public" }], () => false);
    expect(await signIn.forClient("localhost:7600")).toEqual([HOST]);
    expect(check).not.toHaveBeenCalled();
  });
});
