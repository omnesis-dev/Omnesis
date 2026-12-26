// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomBytes } from "node:crypto";

/**
 * A fresh PKCE pair (RFC 7636, S256). The challenge goes into the authorize
 * URL and the verifier only into the token request, so a code seen in between
 * cannot be exchanged by whoever saw it.
 */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}
