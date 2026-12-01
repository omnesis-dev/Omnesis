// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

/**
 * A DNS lookup for `net`/`http`/`https` connections that always answers with
 * an address the caller already vetted, which is what closes the rebinding
 * window between validation and connection.
 *
 * Node calls a custom lookup in two shapes. The `autoSelectFamily` connect path
 * (`lookupAndConnectMultiple`, default-on since Node 20) passes `all: true` and
 * reads an array of answers back; the single-address path reads the positional
 * arguments. Answering only positionally makes the former read `undefined` as
 * the address and throw `ERR_INVALID_IP_ADDRESS`, so serve both shapes.
 *
 * The answer is always delivered on a later tick, as `dns.lookup` does. Node
 * connects as soon as the lookup answers, and a connect the kernel refuses at
 * once (`ENETUNREACH` for an IPv6 address on a host without an IPv6 route)
 * destroys the socket on the spot. Answered synchronously, that happens inside
 * `tls.connect`/`http.request` — before the request has attached its error
 * listener to the socket, and, for TLS, before `tls.connect` has finished with
 * the socket's now-null handle — so the error escapes as an uncaught exception
 * instead of reaching the request's `error` event.
 */
export function pinnedLookup(pinned: PinnedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    const all = typeof options === "object" && options.all === true;
    process.nextTick(() => {
      if (all) {
        (callback as unknown as (error: null, addresses: LookupAddress[]) => void)(null, [
          { address: pinned.address, family: pinned.family },
        ]);
        return;
      }
      callback(null, pinned.address, pinned.family);
    });
  };
}
