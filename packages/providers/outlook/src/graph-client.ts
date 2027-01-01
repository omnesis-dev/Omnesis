// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import { createLogger, retry } from "@omnesis/core";
import { readBoundedResponseBytes } from "@omnesis/source-sdk";
import { SyncError, isTransientSyncError } from "@omnesis/types";

const log = createLogger("provider:outlook:graph");

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const GRAPH_HOST = "graph.microsoft.com";
const GRAPH_PATH_PREFIX = "/v1.0";
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1_000;

export class DeltaExpiredError extends Error {
  constructor(message?: string) {
    super(message ?? "Delta token expired (410 Gone)");
    this.name = "DeltaExpiredError";
  }
}

/**
 * Raised either for a Graph 401 response or for a refresh token MSAL can no
 * longer redeem silently (`MicrosoftProvider.getAccessToken`). Both mean the
 * account's credential itself is dead, never that one particular request or
 * resource was unreadable.
 */
export class AuthError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message ?? "Authentication failed (401)", options);
    this.name = "AuthError";
  }
}

/**
 * Where a Graph request gets its bearer token. Asked before every request, and
 * once more with `forceRefresh` when Graph answers 401 — a token the issuer has
 * since replaced (the credential broker rotating a grant other software shares)
 * is renewed rather than read as a dead credential. A source that cannot renew
 * returns the same token again, and the 401 stands.
 */
export type GraphAccessToken = (opts?: { forceRefresh?: boolean }) => Promise<string>;

/**
 * One Microsoft account backs Outlook Email, Calendar, and OneDrive alike —
 * they read through the same access token (see `SCOPES` in `provider.ts`) —
 * so an `AuthError` from any of them means every sibling source sharing that
 * account is equally unable to sync until the operator re-authenticates.
 * Each source's `sync()` entry point converts an escaping `AuthError` with
 * this before it reaches the collector, so the host can park every source on
 * the account instead of letting each one spend a request rediscovering the
 * same dead credential.
 */
export function toConnectionAuthError(error: AuthError): SyncError {
  return new SyncError("auth", error.message, { scope: "connection", cause: error });
}

/**
 * Whether a refused request says something about the one item it asked for,
 * such as that it is gone, rather than about the account or the service.
 */
export function isAboutOneItem(error: unknown): boolean {
  return !(
    error instanceof AuthError ||
    error instanceof DeltaExpiredError ||
    isTransientSyncError(error) ||
    (error instanceof Error && error.name === "AbortError")
  );
}

/**
 * Internal retry signal — thrown for the 429/500/502/503/504 statuses
 * Graph emits transiently. The `@omnesis/core` retry primitive
 * inspects the error class to decide whether to retry, and reads the
 * (optional) parsed `Retry-After` to override the exponential
 * default. After the retry budget is exhausted, the transient classification
 * reaches the source so it retains its page for a later attempt.
 */
class TransientGraphError extends SyncError {
  constructor(
    public readonly status: number,
    retryAfterMs: number | undefined,
  ) {
    super("transient", `Graph API ${status} (transient)`, { retryAfterMs });
    this.name = "TransientGraphError";
  }
}

/** Classify failures of fetch itself without treating unrelated exceptions as network errors. */
async function fetchGraphResponse(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
    ) {
      throw new SyncError("transient", "Graph API request could not reach a response", {
        cause: error,
      });
    }
    throw error;
  }
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

/**
 * Parse a Graph `Retry-After` header. Microsoft Graph emits the value
 * either as integer seconds (`"30"`) or — less commonly — an HTTP-date
 * (`"Wed, 21 Oct 2026 07:28:00 GMT"`). Returns milliseconds, or
 * undefined if absent / unparseable so the caller can fall back to
 * exponential backoff.
 */
function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function isGraphApiUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.hostname === GRAPH_HOST &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname === GRAPH_PATH_PREFIX || url.pathname.startsWith(`${GRAPH_PATH_PREFIX}/`))
  );
}

function resolveGraphUrl(path: string): string {
  if (path.startsWith("/")) return `${GRAPH_BASE}${path}`;

  let url: URL;
  try {
    url = new URL(path);
  } catch {
    throw new Error(
      "Graph URL must be either a relative API path beginning with '/' or an absolute https://graph.microsoft.com/v1.0 URL.",
    );
  }

  if (!isGraphApiUrl(url)) {
    throw new Error(
      "Refusing to send a Graph API bearer token to a non-Graph URL. Expected https://graph.microsoft.com/v1.0/...",
    );
  }
  return url.toString();
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** How long a Graph request may go on. */
export interface GraphRequestOptions {
  /** Ends the request, and the wait before it is sent again, when aborted. */
  signal?: AbortSignal;
  /** The longest one attempt may take, its body included. */
  timeoutMs?: number;
}

/** The signal one attempt runs under; undefined when nothing limits it. */
function attemptSignal({ signal, timeoutMs }: GraphRequestOptions): AbortSignal | undefined {
  const limits = [
    ...(signal ? [signal] : []),
    ...(timeoutMs !== undefined ? [AbortSignal.timeout(timeoutMs)] : []),
  ];
  return limits.length > 1 ? AbortSignal.any(limits) : limits[0];
}

/**
 * Thin wrapper around fetch for Microsoft Graph API v1.0.
 *
 * Handles bearer token injection, 429 retry, 410 delta expiry, 401 auth
 * errors, **and 502/503/504 from Graph's gateway tier** with the same
 * `Retry-After`-aware backoff path. Previously every non-429 status was
 * fatal — a transient 503 during an Outlook delta walk would kill the
 * entire sync cycle and lose the per-folder progress.
 */
export class GraphClient {
  constructor(private getAccessToken: GraphAccessToken) {}

  async get<T>(
    path: string,
    params?: Record<string, string>,
    headers?: Record<string, string>,
    options: GraphRequestOptions = {},
  ): Promise<T> {
    const url = new URL(resolveGraphUrl(path));
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        url.searchParams.set(k, v);
      }
    }
    const urlString = url.toString();

    return this.request(urlString, (res) => res.json() as Promise<T>, {
      headers,
      ...options,
    });
  }

  /**
   * Download raw bytes from Graph (e.g. `/me/drive/items/{id}/content`, which
   * 302-redirects to a short-lived pre-authed download URL). The first request
   * is still constrained to Graph; a cross-origin download redirect is followed
   * without the Graph bearer token attached.
   * A byte limit applies while reading the final response, including a
   * redirected download; exceeding it cancels the body and returns null.
   */
  getBytes(path: string): Promise<Uint8Array>;
  getBytes(
    path: string,
    maxBytes: number,
    options?: GraphRequestOptions,
  ): Promise<Uint8Array | null>;
  async getBytes(
    path: string,
    maxBytes?: number,
    options: GraphRequestOptions = {},
  ): Promise<Uint8Array | null> {
    const urlString = resolveGraphUrl(path);
    return this.request(
      urlString,
      async (res) => {
        try {
          return maxBytes === undefined
            ? new Uint8Array(await res.arrayBuffer())
            : await readBoundedResponseBytes(res, maxBytes);
        } catch (error) {
          if (error instanceof SyncError || error instanceof RangeError) throw error;
          // An incomplete response is not an unreadable file. The source must
          // retry this page instead of recording its fingerprint and moving on.
          throw new SyncError("transient", "Graph download body was interrupted", { cause: error });
        }
      },
      { allowUnauthenticatedRedirect: true, ...options },
    );
  }

  private async request<T>(
    urlString: string,
    parse: (res: Response) => Promise<T>,
    opts: GraphRequestOptions & {
      allowUnauthenticatedRedirect?: boolean;
      headers?: Record<string, string>;
    } = {},
  ): Promise<T> {
    return retry<T>(
      async () => {
        opts.signal?.throwIfAborted();
        const signal = attemptSignal(opts);
        const send = (token: string) =>
          fetchGraphResponse(urlString, {
            headers: {
              Authorization: `Bearer ${token}`,
              ...opts.headers,
            },
            ...(signal ? { signal } : {}),
            redirect: opts.allowUnauthenticatedRedirect ? "manual" : "follow",
          });
        const token = await this.getAccessToken();
        let res = await send(token);
        if (res.status === 401) {
          // Once, and only with a token that differs from the one refused:
          // the same token again means nothing upstream renewed it, and the
          // 401 below is the answer.
          const renewed = await this.getAccessToken({ forceRefresh: true });
          if (renewed !== token) res = await send(renewed);
        }

        if (res.ok) return parse(res);

        if (opts.allowUnauthenticatedRedirect && isRedirect(res.status)) {
          const location = res.headers.get("Location");
          if (!location) throw new Error(`Graph API redirect ${res.status} without Location`);
          const redirectUrl = new URL(location, urlString);
          if (isGraphApiUrl(redirectUrl)) {
            return this.request(redirectUrl.toString(), parse, opts);
          }

          const redirected = await fetchGraphResponse(redirectUrl.toString(), {
            redirect: "follow",
            ...(signal ? { signal } : {}),
          });
          if (redirected.ok) return parse(redirected);
          if (isTransientStatus(redirected.status)) {
            throw new TransientGraphError(
              redirected.status,
              parseRetryAfter(redirected.headers.get("Retry-After")),
            );
          }
          const body = await redirected.text().catch(() => "");
          throw new Error(`Graph download redirect error ${redirected.status}: ${body}`);
        }

        // 410 / 401 are non-retryable signals consumed by callers
        // (delta-token re-bootstrap; auth subprocess re-token). Throw
        // a typed error so `shouldRetry` immediately rejects them.
        if (res.status === 410) throw new DeltaExpiredError();
        if (res.status === 401) throw new AuthError();

        if (isTransientStatus(res.status)) {
          throw new TransientGraphError(
            res.status,
            parseRetryAfter(res.headers.get("Retry-After")),
          );
        }

        const body = await res.text().catch(() => "");
        throw new Error(`Graph API error ${res.status}: ${body}`);
      },
      {
        // `MAX_RETRIES = 3` previously meant 3 retries after the first
        // try — i.e. 4 attempts total. The core primitive counts the
        // first try as attempt 1, so `maxAttempts = MAX_RETRIES + 1`
        // preserves the budget exactly.
        maxAttempts: MAX_RETRIES + 1,
        baseBackoffMs: BASE_BACKOFF_MS,
        ...(opts.signal ? { sleep: (ms) => delay(ms, undefined, { signal: opts.signal }) } : {}),
        shouldRetry: (err) => err instanceof TransientGraphError,
        computeBackoff: (err, _attempt, defaultMs) =>
          err instanceof TransientGraphError && err.retryAfterMs !== undefined
            ? err.retryAfterMs
            : defaultMs,
        onRetry: (err, attempt, delayMs) => {
          if (err instanceof TransientGraphError) {
            log.warn(
              `Graph ${err.status} on ${urlString}, retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt}/${MAX_RETRIES})`,
            );
          }
        },
      },
    );
  }
}
