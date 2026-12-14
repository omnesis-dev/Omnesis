// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";
import { readBoundedJson } from "./google-credentials.js";

export interface AppleSigning {
  teamId: string;
  keyId: string;
  /** Apple Developer private key in PKCS#8 PEM format. */
  privateKey: string;
}

const issuer = "https://appleid.apple.com";
const result = z.object({
  id_token: z.string().min(1).max(16384),
  error: z.never().optional(),
});

/**
 * Exchange a single-use authorization code with Apple. Only the ID token leaves
 * this function. The caller must verify its signature, audience and original
 * nonce before accepting any claims. Access and refresh tokens are discarded.
 */
export async function appleAuthorizationCode(
  options: AppleSigning & {
    clientId: string;
    code: string;
    redirectUri?: string;
    fetch?: typeof fetch;
  },
): Promise<string> {
  try {
    const key = await importPKCS8(options.privateKey, "ES256");
    const issued = Math.floor(Date.now() / 1000);
    const secret = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: options.keyId })
      .setIssuer(options.teamId)
      .setAudience(issuer)
      .setSubject(options.clientId)
      .setIssuedAt(issued)
      .setExpirationTime(issued + 300)
      .sign(key);
    const response = await (options.fetch ?? fetch)(issuer + "/auth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: options.code,
        client_id: options.clientId,
        client_secret: secret,
        ...(options.redirectUri === undefined ? {} : { redirect_uri: options.redirectUri }),
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Apple refused the authorization code");
    }
    return result.parse(await readBoundedJson(response, 32768)).id_token;
  } catch {
    // Do not propagate cryptography, HTTP or parser exceptions containing secrets.
    throw new Error("Apple authorization code exchange failed");
  }
}
