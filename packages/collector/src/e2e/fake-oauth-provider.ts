// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An OAuth provider with the strictness of the real ones, and a server for the
 * sign-in page, for tests that take a sign-in through a browser.
 *
 * It refuses what Google, Notion, Strava and Microsoft refuse: a redirect
 * address that is not registered, a code spent twice, exchanged for another
 * address, with the wrong client secret or without its PKCE verifier.
 */

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { networkInterfaces } from "node:os";
import { extname } from "node:path";
import { createLogger } from "@omnesis/core";
import type { AddressInfo } from "node:net";

const log = createLogger("collector:fake-provider");

export interface FakeOAuthClient {
  id: string;
  /** Absent for a public client, which must then use PKCE. */
  secret?: string;
  /** Compared whole, as Google and Notion do. */
  redirectUris: readonly string[];
}

interface IssuedCode {
  client: FakeOAuthClient;
  redirectUri: string;
  challenge?: string;
  scope: string;
}

/** A page or a token answer, independent of what serves it. */
export interface FakeAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const html = (status: number, body: string): FakeAnswer => ({
  status,
  headers: { "content-type": "text/html; charset=utf-8" },
  body: `<!doctype html><meta name="viewport" content="width=device-width"><title>Example sign-in</title>${body}`,
});
const json = (status: number, body: unknown): FakeAnswer => ({
  status,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export class FakeOAuthProvider {
  private readonly codes = new Map<string, IssuedCode>();
  /** Every authorize request that was shown, in order. */
  readonly authorizations: URL[] = [];
  /** What each token request asked and was answered. */
  readonly exchanges: Array<{ status: number; error?: string; redirectUri: string | null }> = [];

  constructor(
    private readonly clients: readonly FakeOAuthClient[],
    private readonly tokenFields: Record<string, unknown> = {},
  ) {}

  /** The consent page, whose links end the sign-in the way the provider would. */
  authorize(address: string): FakeAnswer {
    const url = new URL(address);
    const query = url.searchParams;
    const client = this.clients.find(({ id }) => id === query.get("client_id"));
    if (!client) return html(401, "<h1>Unknown client</h1>");
    const redirectUri = query.get("redirect_uri") ?? "";
    if (!client.redirectUris.includes(redirectUri)) {
      return html(400, "<h1>Error 400: redirect_uri_mismatch</h1>");
    }
    const challenge = query.get("code_challenge") ?? undefined;
    if (challenge ? query.get("code_challenge_method") !== "S256" : !client.secret) {
      return html(400, "<h1>Error 400: code_challenge required</h1>");
    }
    this.authorizations.push(url);
    const scope = query.get("scope") ?? "";
    const code = `4/${randomUUID()}`;
    this.codes.set(code, { client, redirectUri, scope, ...(challenge ? { challenge } : {}) });
    const back = (fields: Record<string, string>) => {
      const target = new URL(redirectUri);
      const state = query.get("state");
      if (state) target.searchParams.set("state", state);
      for (const [name, value] of Object.entries(fields)) target.searchParams.set(name, value);
      return escape(target.toString());
    };
    return html(
      200,
      `<style>a{display:block;font:24px sans-serif;margin:32px;padding:16px;border:1px solid}</style>` +
        `<h1>Example wants to know it is you</h1>` +
        `<a id="approve" href="${back({ code, ...(scope ? { scope } : {}) })}">Approve</a>` +
        `<a id="decline" href="${back({ error: "access_denied" })}">Decline</a>`,
    );
  }

  /** The token endpoint. Takes the form or JSON body and the headers a client sent. */
  exchange(body: string, headers: Record<string, string | undefined>): FakeAnswer {
    const fields = headers["content-type"]?.includes("json")
      ? new Map(Object.entries(JSON.parse(body) as Record<string, string>))
      : new Map(new URLSearchParams(body));
    const redirectUri = fields.get("redirect_uri") ?? null;
    const refuse = (status: number, error: string): FakeAnswer => {
      this.exchanges.push({ status, error, redirectUri });
      return json(status, { error });
    };
    const [basicId, basicSecret] = headers.authorization?.startsWith("Basic ")
      ? Buffer.from(headers.authorization.slice(6), "base64").toString().split(":")
      : [];
    const code = fields.get("code") ?? "";
    const issued = this.codes.get(code);
    this.codes.delete(code);
    if (!issued) return refuse(400, "invalid_grant");
    if (
      issued.client.id !== (basicId ?? fields.get("client_id")) ||
      issued.client.secret !== (basicSecret ?? fields.get("client_secret"))
    ) {
      return refuse(401, "invalid_client");
    }
    // Strava's token endpoint takes no redirect address; the others compare it.
    if (redirectUri !== null && redirectUri !== issued.redirectUri) {
      return refuse(400, "invalid_grant");
    }
    if (issued.challenge) {
      const verifier = fields.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier).digest("base64url") !== issued.challenge) {
        return refuse(400, "invalid_grant");
      }
    }
    this.exchanges.push({ status: 200, redirectUri });
    return json(200, {
      access_token: `access-${randomUUID()}`,
      refresh_token: `refresh-${randomUUID()}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: issued.scope,
      ...this.tokenFields,
    });
  }

  /** Spends a code the way a collector would, for a scripted one with no HTTP client. */
  spend(code: string, client: FakeOAuthClient, redirectUri: string): boolean {
    const answer = this.exchange(
      new URLSearchParams({
        code,
        redirect_uri: redirectUri,
        client_id: client.id,
        client_secret: client.secret ?? "",
      }).toString(),
      { "content-type": "application/x-www-form-urlencoded" },
    );
    return answer.status === 200;
  }
}

/** An address of this computer that is not loopback, which a catching client requires. */
export function lanAddress(): string {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) return address.address;
    }
  }
  throw new Error("this computer has no network address besides loopback");
}

export interface TestServer {
  origin: string;
  /** Paths requested, with their queries, in order. */
  requests: string[];
  close(): Promise<void>;
}

/** A certificate and its key, for a client that opens a provider's page only over HTTPS. */
export interface ServerTls {
  cert: string;
  key: string;
}

async function serve(
  host: string,
  answer: (request: { method: string; url: URL; body: string }, headers: Headers) => FakeAnswer,
  tls?: ServerTls,
): Promise<TestServer> {
  const requests: string[] = [];
  const scheme = tls ? "https" : "http";
  const listener: RequestListener = (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push(req.url ?? "/");
      const result = answer(
        {
          method: req.method ?? "GET",
          url: new URL(req.url ?? "/", `${scheme}://${req.headers.host ?? "localhost"}`),
          body: Buffer.concat(chunks).toString(),
        },
        new Headers(req.headers as Record<string, string>),
      );
      log.info(`${req.method} ${(req.url ?? "/").split("?")[0]} answered ${result.status}`);
      res.writeHead(result.status, result.headers);
      res.end(result.body);
    });
  };
  const server: Server = tls ? createSecureServer(tls, listener) : createServer(listener);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  return {
    origin: `${scheme}://${host}:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** Serves `provider` at `/authorize` and `/token` on an address that is not loopback. */
export function serveProvider(provider: FakeOAuthProvider, tls?: ServerTls): Promise<TestServer> {
  return serve(
    lanAddress(),
    ({ method, url, body }, headers) => {
      if (url.pathname === "/authorize") return provider.authorize(url.toString());
      if (url.pathname === "/token" && method === "POST") {
        return provider.exchange(body, Object.fromEntries(headers));
      }
      return html(404, "");
    },
    tls,
  );
}

const PAGE_ROOT = new URL("../../../../signin-page/public/", import.meta.url);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
};

/** A file of the sign-in page as its host serves it, with `providers` in place of the real list. */
export function signInPageFile(pathname: string, providers?: readonly string[]): FakeAnswer {
  const file = pathname === "/start" || pathname === "/return" ? `${pathname}.html` : pathname;
  if (!/^\/[a-z]+\.(html|js|css)$/.test(file)) return html(404, "");
  const headers: Record<string, string> = { "content-type": TYPES[extname(file)] ?? "" };
  for (const line of readFileSync(new URL("_headers", PAGE_ROOT), "utf8").split("\n")) {
    const header = /^\s+([A-Za-z-]+):\s*(.+)$/.exec(line);
    if (header) headers[header[1]!.toLowerCase()] = header[2]!;
  }
  const body =
    file === "/providers.js" && providers
      ? `export const PROVIDERS = ${JSON.stringify(providers)};`
      : readFileSync(new URL(`.${file}`, PAGE_ROOT), "utf8");
  return { status: 200, headers, body };
}

/** Serves the sign-in page on loopback, the only place it may be plain http. */
export function serveSignInPage(providers: readonly string[]): Promise<TestServer> {
  return serve("127.0.0.1", ({ url }) => signInPageFile(url.pathname, providers));
}
