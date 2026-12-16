// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Socket budget for an ordinary gateway call — a read, or a write the gateway
 * settles in one transaction. Operations that run an agent turn behind the
 * request are far slower than this and pass their own budget instead.
 */
export const DEFAULT_GATEWAY_TIMEOUT_MS = 20_000;

/**
 * Socket budget for a request to the OAuth token endpoint, and for the
 * management-token re-issue that stands in for a refresh.
 *
 * Each is a write on the gateway's single writer thread, so it waits behind
 * whatever that thread is doing — tens of seconds while a restarted gateway
 * rebuilds an index — and a refresh that gives up first loses the answer to a
 * rotation the gateway goes on to make. Restated from `@omnesis/types`
 * (`OAUTH_TOKEN_REQUEST_TIMEOUT_MS`), which this published runtime cannot
 * import; `oauth-token-budget.test.ts` holds the two together.
 */
export const OAUTH_TOKEN_TIMEOUT_MS = 55_000;

/**
 * Socket budget for redeeming an agent pairing code at `POST /devices/pair`.
 *
 * The redemption creates the device and mints its three credentials in one
 * transaction on the gateway's single writer thread, so, like a token request,
 * its latency is that thread's queue and its disk flushes rather than its own
 * work: milliseconds normally, and more than twenty seconds on a heavily
 * loaded machine. A client that gives up first loses credentials the
 * gateway goes on to commit, and gets them back only by running connect again
 * with the same idempotency key. The budget is the token request's, sized to
 * outlast such a stall.
 */
export const PAIRING_REDEMPTION_TIMEOUT_MS = OAUTH_TOKEN_TIMEOUT_MS;
