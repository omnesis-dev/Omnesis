// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import dns from "node:dns";
import { afterEach, expect, test, vi } from "vitest";
import { lookupOAuthIssuer } from "./oauth-issuer-lookup.js";

afterEach(() => vi.restoreAllMocks());

function lookup(host: string, options: dns.LookupOptions) {
  return new Promise<{ address: string | dns.LookupAddress[]; family?: number }>(
    (resolve, reject) => {
      lookupOAuthIssuer(host, options, (error, address, family) => {
        if (error) reject(error);
        else resolve({ address, family });
      });
    },
  );
}

test("the OS promise resolver remains independent of a patched callback resolver", async () => {
  const expected = await dns.promises.lookup("localhost", { family: 4 });
  const callbackResolver = vi.spyOn(dns, "lookup").mockImplementation((...args: any[]) => {
    args.at(-1)(null, "192.0.2.123", 4);
  });
  expect(await lookup("localhost", { family: 4 })).toEqual({
    address: expected.address,
    family: expected.family,
  });
  expect(callbackResolver).not.toHaveBeenCalled();
});

test("IPv6 literals retain their address family without an IPv4-only DNS query", async () => {
  expect(await lookup("::1", { family: 6 })).toEqual({ address: "::1", family: 6 });
});

test("lookup options and ordered IPv4/IPv6 answers reach the socket unchanged", async () => {
  const answers = [
    { address: "::1", family: 6 },
    { address: "127.0.0.1", family: 4 },
  ];
  const resolver = vi
    .spyOn(dns.promises, "lookup")
    .mockImplementation((async () => answers) as unknown as typeof dns.promises.lookup);
  const options: dns.LookupOptions = {
    all: true,
    family: 0,
    hints: dns.ADDRCONFIG,
    order: "ipv6first",
  };
  expect(await lookup("issuer.example.invalid", options)).toEqual({
    address: answers,
    family: undefined,
  });
  expect(resolver).toHaveBeenCalledWith("issuer.example.invalid", options);
});

test("OS resolver failures retain the original error and code", async () => {
  const failure = Object.assign(new Error("Lookup failed"), { code: "ENOTFOUND" });
  vi.spyOn(dns.promises, "lookup").mockRejectedValue(failure);
  await expect(lookup("issuer.example.invalid", { all: false })).rejects.toBe(failure);
});
