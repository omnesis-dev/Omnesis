// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Bringing a provider's sign-in back from the browser it happened in.
 *
 * A provider ends its sign-in by sending the browser to a redirect address.
 * For most providers that address is on `localhost`, which means the computer
 * the browser runs on, while the collector that needs the answer may be
 * another one. Two things bring it back:
 *
 *  - an application on the browser's own device listens on that address and
 *    passes the code to the gateway ({@link catchPlan}, {@link readReturn});
 *  - the browser is sent to a fixed page instead, which forwards it to the
 *    gateway it finds noted in its own storage ({@link signInPageStart}).
 *
 * Pure and free of Node, so the portal and the extension load it too. The
 * Swift and Kotlin applications implement the same rules, and
 * `wire-fixtures/sign-in-return.json` holds every implementation to them.
 */

/** The address of the page this project hosts for sign-ins that end in a plain browser tab. */
export const DEFAULT_SIGN_IN_PAGE = "https://signin.omnesis.app/return";

/** The credentials field a user fills in once the page is registered with the provider. */
export const SIGN_IN_PAGE_FIELD = "sign_in_page";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_CODE = 8_192;
const MAX_SCOPE = 4_096;

/** Where to listen for one sign-in, and what must arrive there. */
export interface CatchPlan {
  /** The host the redirect names, as the browser will write it in `Host`. */
  host: string;
  port: number;
  path: string;
  /** The value the provider hands back, which ties the redirect to this sign-in. */
  state: string;
}

/** What a request that reached the listener means for the sign-in. */
export type SignInReturn =
  | { kind: "code"; code: string; scope?: string }
  /** The provider sent the browser back with a refusal. */
  | { kind: "refused"; denied: boolean }
  /** Not this sign-in's redirect; keep listening. */
  | { kind: "ignored" };

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The one value of `name`, or null when it is absent, empty or repeated. */
function only(query: URLSearchParams, name: string): string | null {
  const values = query.getAll(name);
  return values.length === 1 && values[0] ? values[0] : null;
}

/**
 * Where the redirect of the sign-in at `authorizationUrl` can be caught on the
 * device that opens it, or null when it cannot: the redirect goes elsewhere,
 * nothing ties it to this sign-in, or the sign-in page is itself served by the
 * collector's own computer.
 */
export function catchPlan(authorizationUrl: string): CatchPlan | null {
  const page = parseUrl(authorizationUrl);
  if (!page || (page.protocol !== "https:" && page.protocol !== "http:")) return null;
  if (LOOPBACK.has(page.hostname)) return null;
  const state = only(page.searchParams, "state");
  const address = only(page.searchParams, "redirect_uri");
  const redirect = address ? parseUrl(address) : null;
  if (!state || !redirect || redirect.protocol !== "http:") return null;
  if (!LOOPBACK.has(redirect.hostname) || redirect.username || redirect.password) return null;
  const port = Number(redirect.port);
  if (!Number.isInteger(port) || port < 1024) return null;
  return { host: redirect.hostname, port, path: redirect.pathname, state };
}

/**
 * Reads one request that reached the listener of `plan`.
 *
 * `host` is the request's `Host` header. It has to name the redirect's own
 * address, which is what stops a website that resolves its name to this
 * computer from talking to the listener.
 */
export function readReturn(
  plan: CatchPlan,
  request: { method: string; host: string | undefined; target: string },
): SignInReturn {
  const ignored: SignInReturn = { kind: "ignored" };
  if (request.method !== "GET" || !request.target.startsWith("/")) return ignored;
  if (request.host?.toLowerCase() !== `${plan.host}:${plan.port}`) return ignored;
  const url = parseUrl(`http://${plan.host}:${plan.port}${request.target}`);
  if (!url || url.pathname !== plan.path) return ignored;
  if (only(url.searchParams, "state") !== plan.state) return ignored;
  const refusal = only(url.searchParams, "error");
  if (refusal) return { kind: "refused", denied: refusal === "access_denied" };
  const code = only(url.searchParams, "code");
  if (!code || code.length > MAX_CODE) return ignored;
  const scope = only(url.searchParams, "scope");
  return { kind: "code", code, ...(scope && scope.length <= MAX_SCOPE ? { scope } : {}) };
}

/**
 * Reads a redirect the browser could not open, from the address it kept.
 * For the browser extension, which sees the address and no request.
 */
export function readReturnAddress(plan: CatchPlan, address: string): SignInReturn {
  const url = parseUrl(address);
  if (!url || url.protocol !== "http:") return { kind: "ignored" };
  return readReturn(plan, {
    method: "GET",
    host: url.host,
    target: `${url.pathname}${url.search}`,
  });
}

/**
 * The page to open for a sign-in that comes back through `signInPage`, or null
 * when that address cannot be such a page. `returnTo` is the origin of the
 * gateway as this browser reaches it, or `app` for a phone application, which
 * the page then opens with `omnesis://sign-in`.
 *
 * Everything the page needs travels after `#`, which browsers never send to a
 * server: the page's host does not learn which gateway it forwards to.
 */
export function signInPageStart(
  signInPage: string,
  authorizationUrl: string,
  returnTo: string,
): string | null {
  const page = normalizeSignInPage(signInPage);
  if (!page || !(returnTo === "app" || isSafeOrigin(returnTo))) return null;
  const start = new URL("start", page);
  start.hash = new URLSearchParams({ to: returnTo, next: authorizationUrl }).toString();
  return start.toString();
}

/** `value` as the address of a sign-in page, or null. A test may serve one on loopback. */
export function normalizeSignInPage(value: string | undefined): string | null {
  const url = value ? parseUrl(value.trim()) : null;
  if (!url || url.search || url.hash || url.username || url.password) return null;
  if (!url.pathname.endsWith("/return")) return null;
  return isSafeOrigin(url.origin) ? url.toString() : null;
}

/** An origin a sign-in may pass through: https, or http that stays on this computer. */
function isSafeOrigin(origin: string): boolean {
  const url = parseUrl(origin);
  if (!url || url.origin !== origin) return false;
  return url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
}

/** Where one sign-in ends. */
export type SignInEnd =
  { via: "page"; page: string } | { via: "gateway"; redirectUri: string } | { via: "loopback" };

/**
 * Where a provider's sign-in ends, given the page its owner registered.
 *
 * A registered page is used when the client can open one, and `localhost`
 * otherwise: its owner was told to register those two and no others, and a
 * provider refuses any address it was not given. Without a page the gateway's
 * own address is used when there is one.
 */
export function signInEnd(
  session: { signInPage?: boolean; publicBaseUrl?: string },
  registeredPage: string | undefined,
): SignInEnd {
  const page = normalizeSignInPage(registeredPage);
  if (page) return session.signInPage ? { via: "page", page } : { via: "loopback" };
  if (!session.publicBaseUrl) return { via: "loopback" };
  return {
    via: "gateway",
    redirectUri: `${session.publicBaseUrl.replace(/\/+$/, "")}/oauth/callback`,
  };
}
