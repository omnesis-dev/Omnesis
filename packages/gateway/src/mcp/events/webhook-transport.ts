// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import {
  allPubliclyRoutable,
  defaultPublicFetchDependencies,
  type ResolvedAddress,
} from "../../access/public-json-fetch.js";
import { pinnedLookup } from "../../pinned-lookup.js";
import type { CallbackFailure } from "./protocol.js";

/**
 * POSTing to a callback URL a client named.
 *
 * The URL is the client's choice, so every request crosses the same SSRF
 * boundary the gateway uses for other client-named documents: HTTPS only,
 * every DNS answer publicly routable, the connection pinned to the vetted
 * address so a rebinding answer cannot change it, and redirects never
 * followed. The check runs on every request, not only at subscribe time.
 *
 * Origins listed in `trustedOrigins` skip the address check and may use plain
 * HTTP. That list comes from the operator's environment and exists for test
 * receivers on loopback; nothing a client sends can add to it.
 *
 * An address the owner typed — a connection's hook — is the owner's choice,
 * not a client's, so it may name a private, loopback or tailnet address. It
 * is still pinned to the address it resolved to, redirects are still never
 * followed, and plain HTTP is allowed only when every address it resolves to
 * is private, loopback or link-local, so a hook's payload never crosses the internet
 * unencrypted.
 */

export const WEBHOOK_TIMEOUT_MS = 10_000;
/** How long a callback host's name may take to resolve. */
const DNS_TIMEOUT_MS = 3_000;

// This is a positive local-network allowlist, not the complement of the
// public-fetch SSRF policy: special ranges such as NAT64 can still reach
// public hosts. BlockList also checks mapped IPv6 against IPv4 subnet rules.
const privateHttpAddresses = new BlockList();
for (const [network, prefix] of [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  privateHttpAddresses.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
] as const) {
  privateHttpAddresses.addSubnet(network, prefix, "ipv6");
}

function allPrivateHttpAddresses(addresses: readonly ResolvedAddress[]): boolean {
  return (
    addresses.length > 0 &&
    addresses.every(
      ({ address, family }) =>
        isIP(address) === family &&
        privateHttpAddresses.check(address, family === 4 ? "ipv4" : "ipv6"),
    )
  );
}

class DeadlineError extends Error {}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new DeadlineError("deadline")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
const MAX_RESPONSE_BYTES = 64 * 1024;

export type WebhookPostResult =
  | { ok: true; status: number; body: Buffer }
  | {
      ok: false;
      failure: CallbackFailure;
      status?: number;
      retryAfterMs?: number;
      /**
       * Whether the request may have reached the receiver: false only when it
       * never left — the address was refused or did not resolve, or the
       * connection or its TLS handshake failed before anything was written.
       * Absent counts as sent.
       */
      requestSent?: boolean;
    };

/** Whose address a POST goes to. */
export interface WebhookAddressOptions {
  /** The owner typed this address, as a connection's hook, rather than a client naming it. */
  ownerEntered?: boolean;
  /** Fresh authority check after DNS, immediately before creating a request. */
  authorizeSend?: () => boolean;
}

export interface WebhookTransport {
  post(
    url: string,
    headers: Record<string, string>,
    body: string,
    options?: WebhookAddressOptions,
  ): Promise<WebhookPostResult>;
  /** Whether a URL may be registered at all, before anything is sent to it. */
  acceptsUrl(url: string, options?: WebhookAddressOptions): boolean;
}

export interface WebhookTransportOptions {
  trustedOrigins?: ReadonlySet<string>;
  resolve?: (hostname: string) => Promise<ResolvedAddress[]>;
  timeoutMs?: number;
}

/** The trusted origins named by `OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS`. */
export function trustedCallbackOriginsFromEnv(
  value: string | undefined = process.env["OMNESIS_MCP_EVENTS_TRUSTED_CALLBACK_ORIGINS"],
): Set<string> {
  const origins = new Set<string>();
  for (const entry of (value ?? "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // An unparseable entry trusts nothing.
    }
  }
  return origins;
}

export function createWebhookTransport(options: WebhookTransportOptions = {}): WebhookTransport {
  const trusted = options.trustedOrigins ?? new Set<string>();
  const resolve = options.resolve ?? defaultPublicFetchDependencies.resolve;
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;

  const parse = (value: string, ownerEntered: boolean): URL | null => {
    try {
      const url = new URL(value);
      if (url.username || url.password || url.hash) return null;
      if (url.protocol === "https:") return url;
      if (url.protocol === "http:" && (ownerEntered || trusted.has(url.origin))) return url;
      return null;
    } catch {
      return null;
    }
  };

  return {
    acceptsUrl: (value, options) => parse(value, options?.ownerEntered === true) !== null,
    async post(value, headers, body, options) {
      const ownerEntered = options?.ownerEntered === true;
      const url = parse(value, ownerEntered);
      if (!url) return { ok: false, failure: "connection_refused", requestSent: false };
      let addresses: ResolvedAddress[];
      try {
        addresses = await withDeadline(resolve(url.hostname), DNS_TIMEOUT_MS);
      } catch (error) {
        return {
          ok: false,
          failure: error instanceof DeadlineError ? "timeout" : "connection_refused",
          requestSent: false,
        };
      }
      if (ownerEntered) {
        if (
          url.protocol === "http:" &&
          !trusted.has(url.origin) &&
          !allPrivateHttpAddresses(addresses)
        ) {
          return { ok: false, failure: "connection_refused", requestSent: false };
        }
      } else if (!trusted.has(url.origin) && !allPubliclyRoutable(addresses)) {
        return { ok: false, failure: "connection_refused", requestSent: false };
      }
      const address = addresses[0];
      if (!address) return { ok: false, failure: "connection_refused", requestSent: false };
      if (options?.authorizeSend && !options.authorizeSend()) {
        return { ok: false, failure: "connection_refused", requestSent: false };
      }
      return send(url, address, headers, body, timeoutMs);
    },
  };
}

function send(
  url: URL,
  address: ResolvedAddress,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<WebhookPostResult> {
  return new Promise((resolve) => {
    let settled = false;
    // Set once a connection is up (and, for HTTPS, its handshake done): from
    // then on the request may have been written. A reused connection is up
    // already.
    let connected = false;
    const finish = (result: WebhookPostResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(result);
    };
    const payload = Buffer.from(body, "utf8");
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
          "Content-Length": String(payload.byteLength),
          "User-Agent": "Omnesis",
        },
        lookup: pinnedLookup(address),
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.byteLength;
          if (size <= MAX_RESPONSE_BYTES) chunks.push(chunk);
        });
        response.once("error", () =>
          finish({ ok: false, failure: "connection_refused", status, requestSent: true }),
        );
        response.on("end", () => {
          if (status >= 200 && status < 300) {
            finish({ ok: true, status, body: Buffer.concat(chunks) });
          } else {
            // A redirect is a failure: following it could reach an address
            // the check above never saw.
            const retryAfterMs =
              status === 429 || status === 503
                ? parseRetryAfter(response.headers["retry-after"], Date.now())
                : null;
            finish({
              ok: false,
              failure: status >= 500 ? "http_5xx" : "http_4xx",
              status,
              requestSent: true,
              ...(retryAfterMs === null ? {} : { retryAfterMs }),
            });
          }
        });
      },
    );
    req.once("socket", (socket) => {
      const ready = url.protocol === "https:" ? "secureConnect" : "connect";
      if (!socket.connecting) connected = true;
      else socket.once(ready, () => (connected = true));
    });
    const deadline = setTimeout(() => {
      req.destroy();
      finish({ ok: false, failure: "timeout", requestSent: connected });
    }, timeoutMs);
    req.once("error", (error: NodeJS.ErrnoException) =>
      finish({ ok: false, failure: classify(error), requestSent: connected }),
    );
    req.end(payload);
  });
}

/**
 * The wait a `Retry-After` header asks for, in milliseconds: either delay
 * seconds or an HTTP date. Null when absent or unreadable.
 */
export function parseRetryAfter(value: string | string[] | undefined, now: number): number | null {
  const header = Array.isArray(value) ? value[0] : value;
  if (header === undefined) return null;
  const trimmed = header.trim();
  if (/^\d+$/u.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

function classify(error: NodeJS.ErrnoException): CallbackFailure {
  const code = error.code ?? "";
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return "timeout";
  if (
    code.startsWith("ERR_TLS") ||
    code.startsWith("ERR_SSL") ||
    code.includes("CERT") ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT"
  ) {
    return "tls_error";
  }
  return "connection_refused";
}
