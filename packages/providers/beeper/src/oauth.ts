// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * OAuth 2 Authorization Code with PKCE against the authorization server
 * Beeper Desktop serves beside its API. Beeper Server serves the same endpoints
 * and registers a client, but has no screen to approve a request on, so its
 * sign-in never comes here. A public client registers itself for exactly
 * the redirect one sign-in uses, the user approves it in Beeper, and the code
 * is exchanged for a bearer token.
 *
 * Two things differ from most OAuth servers, both stated by Beeper's OpenAPI
 * document. Only the `authorization_code` grant exists: Beeper issues no
 * refresh token, so a token that lapses or is removed from Beeper's approved
 * connections is replaced by signing in again. And the only scope asked for is
 * `read`; `write` (send, edit, react, archive) is never requested. The user
 * can grant it all the same on Beeper's approval page: the token response
 * names the scope actually granted, and sign-in tells the operator when that
 * is more than was asked for.
 *
 * Every endpoint is read from `GET /v1/info` at sign-in, so a moved endpoint
 * costs a sign-in rather than a release.
 */

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { BeeperServerInfo } from "./types.js";

/** The whole of what Omnesis asks Beeper for. */
export const BEEPER_SCOPE = "read";

export type OAuthEndpoints = BeeperServerInfo["endpoints"]["oauth"];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function sameServer(a: URL, b: URL): boolean {
  if (a.protocol !== b.protocol || a.port !== b.port) return false;
  return (
    a.hostname === b.hostname || (LOOPBACK_HOSTS.has(a.hostname) && LOOPBACK_HOSTS.has(b.hostname))
  );
}

/**
 * The endpoints a sign-in uses. What `/v1/info` reports is used only when it
 * points back at the server that reported it; anything else falls back to the
 * paths Beeper's OpenAPI document gives. A code and its verifier are never
 * sent to an address the API's own server did not serve.
 */
export function resolveEndpoints(
  baseUrl: string,
  reported: OAuthEndpoints,
): { endpoints: OAuthEndpoints; trusted: boolean } {
  const base = new URL(baseUrl);
  const trusted = Object.values(reported).every((value) => {
    try {
      return sameServer(new URL(value), base);
    } catch {
      return false;
    }
  });
  if (trusted) return { endpoints: reported, trusted };
  return {
    endpoints: {
      authorization_endpoint: `${base.origin}/oauth/authorize`,
      token_endpoint: `${base.origin}/oauth/token`,
      registration_endpoint: `${base.origin}/oauth/register`,
    },
    trusted,
  };
}

const registrationSchema = z.object({ client_id: z.string().min(1) });

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
});

export interface TokenSet {
  accessToken: string;
  /** Epoch ms the access token lapses, when the server said. */
  expiresAt?: number;
  scope?: string;
}

/** Why an OAuth exchange failed, in the terms a caller acts on. */
export class OAuthError extends Error {
  constructor(
    readonly reason: "refused" | "unavailable" | "invalid",
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

export interface OAuthDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Register a public client for one redirect URI (RFC 7591). */
export async function registerClient(
  endpoints: OAuthEndpoints,
  redirectUri: string,
  deps: OAuthDeps = {},
): Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchImpl(endpoints.registration_endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_name: "Omnesis",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: BEEPER_SCOPE,
      }),
    });
  } catch (err) {
    throw new OAuthError("unavailable", `Beeper client registration failed: ${describe(err)}`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new OAuthError(
      res.status >= 500 ? "unavailable" : "invalid",
      `Beeper refused the client registration (HTTP ${res.status})`,
      res.status,
    );
  }
  const parsed = registrationSchema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) throw new OAuthError("invalid", "Beeper's registration named no client id");
  return parsed.data.client_id;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function buildAuthorizeUrl(
  endpoints: OAuthEndpoints,
  params: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(endpoints.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("scope", BEEPER_SCOPE);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeCode(
  endpoints: OAuthEndpoints,
  params: { clientId: string; code: string; redirectUri: string; verifier: string },
  deps: OAuthDeps = {},
): Promise<TokenSet> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  let res: Response;
  try {
    res = await fetchImpl(endpoints.token_endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: params.code,
        redirect_uri: params.redirectUri,
        client_id: params.clientId,
        code_verifier: params.verifier,
      }).toString(),
    });
  } catch (err) {
    throw new OAuthError(
      "unavailable",
      `Beeper's token endpoint could not be reached: ${describe(err)}`,
    );
  }
  if (!res.ok) {
    const code = oauthErrorCode(await res.text().catch(() => ""));
    const refused = res.status === 400 || res.status === 401;
    throw new OAuthError(
      refused ? "refused" : res.status >= 500 || res.status === 429 ? "unavailable" : "invalid",
      `Beeper's token endpoint answered HTTP ${res.status}: ${code}`,
      res.status,
    );
  }
  const parsed = tokenResponseSchema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) {
    throw new OAuthError("invalid", "Beeper's token endpoint sent no access token");
  }
  return {
    accessToken: parsed.data.access_token,
    expiresAt:
      parsed.data.expires_in !== undefined ? now() + parsed.data.expires_in * 1000 : undefined,
    scope: parsed.data.scope,
  };
}

/** Only the OAuth `error` code of a failure body: descriptions can echo request values. */
function oauthErrorCode(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string" && /^[\w.-]{1,60}$/.test(parsed.error)) {
      return parsed.error;
    }
  } catch {
    // not JSON
  }
  return "unrecognised error body";
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
