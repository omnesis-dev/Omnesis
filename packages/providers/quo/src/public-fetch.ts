// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One GET to an https address on the public internet. The caller does not know
 * in advance which host serves the file, so a host on this computer or a
 * private network is refused: the name is resolved here, and the connection
 * is only ever opened to an address that passed the check.
 */

import { lookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import type { LookupFunction } from "node:net";
import type { ReadableStream } from "node:stream/web";

/** A GET that reports a redirect instead of following it. */
export type PublicFetch = (
  url: URL,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

/** IPv4 ranges the IANA special-purpose registry keeps off the public internet. */
const reservedIpv4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  reservedIpv4.addSubnet(network, prefix, "ipv4");
}

/** The only IPv6 range in public use, less what is reserved or tunnelled in it. */
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
const reservedIpv6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  reservedIpv6.addSubnet(network, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !reservedIpv4.check(address, "ipv4");
    case 6:
      return globalIpv6.check(address, "ipv6") && !reservedIpv6.check(address, "ipv6");
    default:
      return false;
  }
}

const notPublic = (host: string) => new Error(`${host} is not on the public internet`);

/** Resolves a name to its public addresses alone, and fails when it has none. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, found) => {
    const addresses = err ? [] : found.filter(({ address }) => isPublicAddress(address));
    const first = addresses[0];
    if (err ?? !first) callback(err ?? notPublic(hostname), "");
    else if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** Statuses a `Response` may not carry a body with. */
const BODILESS = new Set([204, 205, 304]);

export const publicFetch: PublicFetch = (url, { headers, signal }) =>
  new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // A literal address is connected to without a lookup.
    if (isIP(host) && !isPublicAddress(host)) {
      reject(notPublic(host));
      return;
    }
    const req = request(
      url,
      // Without the shared agent, which could send the request through a proxy
      // and leave the address unchecked.
      { method: "GET", headers, signal, agent: false, lookup: publicLookup },
      (res) => {
        const status = res.statusCode ?? 0;
        const bodiless = BODILESS.has(status);
        if (bodiless) res.resume();
        const replied = new Headers();
        for (const name of ["location", "retry-after"] as const) {
          const value = res.headers[name];
          if (value) replied.set(name, value);
        }
        try {
          const body = bodiless ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
          resolve(new Response(body as BodyInit | null, { status, headers: replied }));
        } catch (err) {
          res.destroy();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    );
    req.once("error", reject);
    req.end();
  });
