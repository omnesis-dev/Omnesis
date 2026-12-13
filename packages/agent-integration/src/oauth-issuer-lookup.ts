// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import dns from "node:dns";
import type { LookupFunction } from "node:net";

/** Resolve an OAuth issuer independently of a gateway's callback-DNS routing. */
export const lookupOAuthIssuer: LookupFunction = (hostname, options, callback) => {
  dns.promises.lookup(hostname, options).then(
    (result) => {
      if (Array.isArray(result)) callback(null, result);
      else callback(null, result.address, result.family);
    },
    (error: unknown) => {
      callback(
        error instanceof Error ? error : new Error("OAuth issuer hostname lookup failed"),
        "",
        0,
      );
    },
  );
};
