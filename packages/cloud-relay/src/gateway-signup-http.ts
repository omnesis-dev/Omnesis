// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  GATEWAY_SIGNUP_ACCESS_PATH,
  GATEWAY_SIGNUP_ACCOUNT_CREATED,
  GATEWAY_SIGNUP_FEATURES_HEADER,
  GATEWAY_SIGNUP_INVITE_PATH,
  GATEWAY_SIGNUP_PATH,
  SIGNUP_WINDOW_MARKER,
} from "./gateway-signup-contract.js";
import { readJsonBody } from "./relay-json-body.js";
import { RelayError } from "./tunnels.js";
import { brand } from "./relay-page.js";
import { serveLaunch } from "./browser-launch.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AccountBrowserOwner } from "./account-browser-contract.js";
import type { LoginAdmission } from "./admission.js";
import type { GatewaySignup } from "./gateway-signup.js";

const launch = z
  .object({
    operationId: z.string().uuid(),
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    window: z.literal(SIGNUP_WINDOW_MARKER.value).optional(),
  })
  .strict();
/**
 * The page a finished sign-up ends on. In the window a gateway's portal opened for it, which the
 * sign-up's completion address names with `SIGNUP_WINDOW_MARKER.fragment`, it closes itself; a
 * window a script opened may be closed by script. Anywhere else, or where the browser keeps the
 * window open, it stays and says what to do.
 */
function complete(nonce: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Omnesis account</title><link rel="stylesheet" href="/_relay/account/style.css"></head><body><main>${brand}<h1>You're all set</h1><p>Go back to your gateway. It will finish connecting to your Omnesis account on its own. You can close this page.</p></main><script nonce="${nonce}">if(location.hash===${JSON.stringify(SIGNUP_WINDOW_MARKER.fragment)}){history.replaceState(null,"",location.pathname);window.close()}</script></body></html>`;
}

const refusal = JSON.stringify({
  reason: "signup-closed",
  message: "This relay is not accepting new gateways.",
});

const restart =
  "To use this browser instead, go back to your gateway, press Cancel and connect again.";

/** The gateway has no relay session yet, so its owner signature and redemption secret stand in. */
export class GatewaySignupHttp {
  constructor(
    private readonly options: {
      signup: GatewaySignup;
      admission: LoginAdmission;
      ownerAdmission: LoginAdmission;
      authenticateOwner(req: IncomingMessage): Promise<AccountBrowserOwner>;
      /**
       * False where the operator chose no sign-up policy: such a relay starts no sign-up from a
       * gateway, and says nothing about who may create an account.
       */
      served?: boolean;
    },
  ) {}

  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url!, "https://relay.invalid");
    if (!url.pathname.startsWith(GATEWAY_SIGNUP_PATH + "/")) return false;
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader(
      "content-security-policy",
      "default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (url.pathname === GATEWAY_SIGNUP_ACCESS_PATH) {
      // Public: whether accounts need approval and where to ask, so a gateway can say so up front.
      if (req.method !== "GET") throw new RelayError(405, "Method not allowed");
      if (url.search) throw new RelayError(400, "Invalid signup access request");
      const access = this.options.served === false ? undefined : this.options.signup.access();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(access ? { signup: access } : {}));
      return true;
    }
    if (url.pathname === GATEWAY_SIGNUP_INVITE_PATH) {
      // A gateway asks without an Origin; this relay's own invite page asks from its origin.
      if (req.method !== "POST") throw new RelayError(405, "Method not allowed");
      if (
        url.search ||
        (req.headers.origin !== undefined && req.headers.origin !== this.options.signup.origin)
      )
        throw new RelayError(403, "Invite check refused");
      if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
        throw new RelayError(415, "JSON invite check required");
      return await this.options.admission.run(async () => {
        const status = this.options.signup.checkInvite(await readJsonBody(req, 4096));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(status));
        return true;
      }, req);
    }
    if (this.options.served === false) {
      req.resume();
      res.writeHead(403, { "content-type": "application/json" });
      res.end(refusal);
      return true;
    }
    if (req.url!.length > 2048) throw new RelayError(414, "Gateway signup URL is too large");
    const action = url.pathname.slice(GATEWAY_SIGNUP_PATH.length + 1);
    if (action === "complete") {
      if (req.method !== "GET") throw new RelayError(405, "Method not allowed");
      if (url.search) throw new RelayError(400, "Invalid gateway signup completion URL");
      const nonce = randomBytes(16).toString("base64url");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(complete(nonce));
      return true;
    }
    if (action === "begin") {
      const { signup, admission } = this.options;
      // Opening the link changes nothing; the Continue press binds the sign-up (F43).
      return serveLaunch(req, res, url, {
        admission,
        origin: signup.origin,
        path: GATEWAY_SIGNUP_PATH + "/begin",
        names: { required: ["operationId", "ticket"], optional: ["window"] },
        parse: (fields) => launch.safeParse(fields).data,
        peek: (input, cookie) => signup.peekLaunch(input.operationId, input.ticket, cookie),
        launch: (input, cookie) =>
          signup.launch(input.operationId, input.ticket, cookie, input.window !== undefined),
        restart,
      });
    }
    if (!["start", "poll", "link", "cancel"].includes(action))
      throw new RelayError(404, "Gateway signup operation not found");
    if (req.method !== "POST") throw new RelayError(405, "Method not allowed");
    if (
      url.search ||
      req.headers.origin !== undefined ||
      req.headers["sec-fetch-site"] !== undefined
    )
      throw new RelayError(403, "Use your gateway to connect");
    if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json")
      throw new RelayError(415, "JSON gateway signup request required");
    try {
      const owner = action === "link" ? await this.options.authenticateOwner(req) : undefined;
      const admission = owner ? this.options.ownerAdmission : this.options.admission;
      // Waiting on an operation already started is not a new sign-in attempt.
      return await admission[action === "poll" || action === "cancel" ? "poll" : "run"](
        async () => {
          const body = await readJsonBody(req, 8192);
          let value: unknown;
          if (action === "start") value = this.options.signup.start(body);
          else if (action === "poll")
            value = this.options.signup.poll(body, {
              // Only a gateway that asks gets the field: older ones parse the answer strictly.
              reportCreation: String(req.headers[GATEWAY_SIGNUP_FEATURES_HEADER] ?? "")
                .split(",")
                .map((feature) => feature.trim())
                .includes(GATEWAY_SIGNUP_ACCOUNT_CREATED),
            });
          else if (owner) value = await this.options.signup.link(owner, body);
          else {
            this.options.signup.cancel(body);
            value = { ok: true };
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(value));
          return true;
        },
        req,
      );
    } catch (error) {
      req.resume();
      throw error;
    }
  }
}
