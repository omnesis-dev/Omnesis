// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { appleAuthorizationCode, type AppleSigning } from "./apple-token.js";
import { LoginAdmission } from "./admission.js";
import { launchCookie } from "./browser-launch.js";
import { bindingOrigin } from "./gateway-binding.js";
import { RelayError } from "./tunnels.js";
import type { RelayWebLoginOptions } from "./relay-web-login.js";
import type { IncomingMessage, ServerResponse } from "node:http";

const start = "/_relay/apple/start";
const callback = "/_relay/apple/callback";
const finish = "/_relay/apple/finish";
const lifetime = 300;
const browserCookie = "__Host-omnesis-apple";
const responseCookie = "__Host-omnesis-apple-response";
const secret = () => randomBytes(32).toString("base64url");
const cookie = (name: string, value = "") =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${value ? lifetime : 0}`;
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const result = z.object({
  state: opaque,
  id_token: z.never().optional(),
  code: z.string().min(1).max(4096).optional(),
  error: z.string().optional(),
});

async function readResponse(req: IncomingMessage) {
  if (
    req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !==
    "application/x-www-form-urlencoded"
  )
    throw new RelayError(415, "Expected an Apple sign-in form");
  const deadline = setTimeout(() => req.destroy(), 5000);
  deadline.unref();
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += Buffer.byteLength(chunk);
      if (size > 24576) throw new RelayError(413, "Apple sign-in response too large");
      chunks.push(Buffer.from(chunk));
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    if (new Set(form.keys()).size !== form.size)
      throw new RelayError(400, "Ambiguous Apple sign-in response");
    return result.parse(Object.fromEntries(form));
  } finally {
    clearTimeout(deadline);
  }
}

interface Pending {
  context?: string;
  nonce: string;
  browser: string;
  timeout: NodeJS.Timeout;
  expires: number;
  response?: { ticket: string; code?: string };
}

/**
 * Apple sends the authorization code by cross-site POST. A 303 back to this host
 * brings the original SameSite=Lax browser and operation cookies. Neither the
 * POST alone nor the original browser alone can finish a sign-in. The server
 * redeems the code only after binding the two. Account authentication verifies
 * the resulting ID token with the nonce from the original sign-in request.
 */
export class AppleBrowserLogin {
  private readonly pending = new Map<string, Pending>();
  private readonly origin: string;
  private closed = false;
  constructor(
    private readonly options: {
      publicOrigin: string;
      clientId: string;
      signing: AppleSigning;
      fetch?: typeof fetch;
      accountBrowser: RelayWebLoginOptions["accountBrowser"];
    },
    private readonly admission = new LoginAdmission(),
  ) {
    this.origin = bindingOrigin(options.publicOrigin).origin;
    if (!options.clientId.trim()) throw new Error("Apple web sign-in requires a Services ID");
  }
  close(): void {
    this.closed = true;
    for (const item of this.pending.values()) clearTimeout(item.timeout);
    this.pending.clear();
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url!, this.origin);
    const path = url.pathname;
    if (![start, callback, finish].includes(path)) return false;
    if (this.closed) throw new RelayError(503, "Account sign-in is unavailable");
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader(
      "content-security-policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    const browser = this.options.accountBrowser;
    for (const [state, item] of this.pending)
      if (item.expires <= Date.now()) this.pending.delete(state);
    if (path === start && req.method === "GET") {
      req.resume();
      if (req.headers["sec-fetch-site"] !== "same-origin") {
        res.writeHead(303, { location: browser.retry(req) }).end();
        return true;
      }
      await this.admission.run(async () => {
        const { context, nonce = secret() } = await browser.begin(req);
        if (this.closed) throw new RelayError(503, "Account sign-in is unavailable");
        if (this.pending.size >= 32) throw new RelayError(429, "Too many pending Apple sign-ins");
        const state = secret(),
          binding = secret();
        const authorization = new URL("https://appleid.apple.com/auth/authorize");
        authorization.search = new URLSearchParams({
          client_id: this.options.clientId,
          redirect_uri: new URL(callback, this.origin).href,
          response_type: "code",
          response_mode: "form_post",
          state,
          nonce,
        }).toString();
        this.pending.set(state, {
          context,
          nonce,
          browser: binding,
          // Clear abandoned link sessions and codes even if nobody else signs in.
          timeout: setTimeout(() => this.pending.delete(state), lifetime * 1000).unref(),
          expires: Date.now() + lifetime * 1000,
        });
        res
          .writeHead(303, {
            location: authorization.href,
            "set-cookie": cookie(browserCookie, binding),
          })
          .end();
      }, req);
      return true;
    }
    if (path === callback && req.method === "POST" && !url.search) {
      try {
        await this.admission.run(async () => {
          const value = await readResponse(req);
          const item = this.pending.get(value.state);
          if (!item || item.response || item.expires <= Date.now())
            throw new RelayError(400, "Expired Apple sign-in");
          item.response = {
            ticket: secret(),
            code: value.error === undefined ? value.code : undefined,
          };
          res
            .writeHead(303, {
              location: finish,
              "set-cookie": cookie(responseCookie, `${value.state}.${item.response.ticket}`),
            })
            .end();
        }, req);
      } catch {
        req.resume();
        res.writeHead(303, { location: browser.failed(undefined) }).end();
      }
      return true;
    }
    if (path === finish && req.method === "GET" && !url.search) {
      let context: string | undefined;
      try {
        await this.admission.run(async () => {
          const cookies = req.headers.cookie ?? "";
          const parts = launchCookie(cookies, responseCookie)?.split(".");
          const state = parts?.length === 2 ? parts[0]! : "";
          const item = this.pending.get(state);
          if (
            !item?.response ||
            item.response.ticket !== parts?.[1] ||
            item.browser !== launchCookie(cookies, browserCookie)
          )
            throw new RelayError(403, "Apple sign-in browser mismatch");
          clearTimeout(item.timeout);
          this.pending.delete(state);
          context = item.context;
          const cleared = [cookie(browserCookie), cookie(responseCookie)];
          res.setHeader("set-cookie", cleared);
          if (!item.response.code) throw new RelayError(400, "Apple sign-in cancelled");
          const idToken = await appleAuthorizationCode({
            ...this.options.signing,
            clientId: this.options.clientId,
            code: item.response.code,
            redirectUri: new URL(callback, this.origin).href,
            fetch: this.options.fetch,
          });
          if (this.closed || item.expires <= Date.now())
            throw new RelayError(400, "Expired Apple sign-in");
          const signedIn = await browser.complete(idToken, item.nonce, context, req);
          const target = new URL(signedIn.location, this.origin);
          if (target.origin !== this.origin)
            throw new RelayError(403, "Invalid account continuation");
          res
            .writeHead(303, {
              location: target.href,
              "set-cookie": [...cleared, ...(signedIn.cookie ? [signedIn.cookie] : [])],
            })
            .end();
        }, req);
      } catch {
        res.writeHead(303, { location: browser.failed(context) }).end();
      }
      return true;
    }
    throw new RelayError(405, "Invalid Apple sign-in request");
  }
}
