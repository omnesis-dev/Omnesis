// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { WATCH_FIRED_EVENT } from "../mcp/events/protocol.js";
import {
  hostWatchAgentColumns,
  hostWatchAgentSql,
  type HostWatchAgent,
} from "./host-watch-agent.js";
import type { Db } from "../data/types.js";

/**
 * Where a watch's firings go: the one route a firing takes.
 *
 * The routes are tried in order, and a firing takes the first one there is:
 *
 * - `webhook`: the keeper's own webhooks — the ones the connection registered
 *   over MCP Events, or on an agent host, the ones the agent keeping the watch
 *   registered. `host` is the receiver's host name, enough for the owner to
 *   recognise it; `suspended` when deliveries to it stopped after a day of
 *   failures, until it is subscribed again.
 * - `hook`: the hook the owner set on the connection, which takes every
 *   firing of the connection that no webhook of its keeper takes; `suspended`
 *   as for a webhook, until the owner saves the hook again.
 * - `none`: nothing receives the firing. The owner is told instead.
 */
export type WatchRoute =
  | { readonly kind: "webhook"; readonly host: string; readonly suspended: boolean }
  | { readonly kind: "hook"; readonly host: string; readonly suspended: boolean }
  | { readonly kind: "none" };

export type WatchRouteKind = WatchRoute["kind"];

/** One endpoint a firing is queued to. */
export interface WatchRouteEndpoint {
  readonly id: string;
  readonly url: string;
  readonly dialect: string;
  readonly suspended: boolean;
}

/** The route a firing takes and the endpoints it is queued to, in delivery order. */
export interface WatchRouteReceivers {
  readonly kind: WatchRouteKind;
  readonly endpoints: readonly WatchRouteEndpoint[];
}

/** Every live webhook of one connection, in the order a route prefers them. */
const LIVE_ENDPOINTS = `
  FROM mcp_event_subscriptions e
 WHERE e.access_grant_id = ?
   AND e.event_name = ?
   AND e.terminated_at IS NULL
   AND (e.refresh_before IS NULL OR e.refresh_before > ?)`;

const ROUTE_ORDER = "ORDER BY (e.suspended_at IS NOT NULL OR e.active = 0), e.created_at, e.id";

interface EndpointRow {
  id: string;
  url: string;
  dialect: string;
  suspended_at: number | null;
  active: number;
}

/**
 * The route a connection's watch takes at `now`, and every endpoint on it.
 *
 * The keeper's own webhooks come first: every live one that receives this
 * watch, a working one before a suspended one. A connection's webhook only
 * ever receives its own keeper's firings — an agent's webhook its agent's, a
 * webhook registered without an agent only the firings of watches no agent
 * keeps. When the keeper has none, the connection's hook takes the firing;
 * when there is no hook either, nothing does.
 */
export function connectionWatchReceivers(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    agent: HostWatchAgent | null | undefined;
    now: number;
    limit: number;
  },
): WatchRouteReceivers {
  const own = db
    .prepare<Array<string | number | null>, EndpointRow>(
      `SELECT e.id, e.url, e.dialect, e.suspended_at, e.active ${LIVE_ENDPOINTS}
          AND e.registered_by = 'client'
          AND ${hostWatchAgentSql("e")}
          AND (json_extract(e.arguments_json, '$.watchId') IS NULL
               OR json_extract(e.arguments_json, '$.watchId') = ?)
        ${ROUTE_ORDER}
        LIMIT ?`,
    )
    .all(
      input.grantId,
      WATCH_FIRED_EVENT,
      input.now,
      ...hostWatchAgentColumns(input.agent),
      input.watchId,
      input.limit,
    );
  if (own.length > 0) return { kind: "webhook", endpoints: own.map(endpointOf) };
  const hook = db
    .prepare<[string, string, number], EndpointRow>(
      `SELECT e.id, e.url, e.dialect, e.suspended_at, e.active ${LIVE_ENDPOINTS}
          AND e.registered_by = 'owner'
        ${ROUTE_ORDER}
        LIMIT 1`,
    )
    .get(input.grantId, WATCH_FIRED_EVENT, input.now);
  if (hook) return { kind: "hook", endpoints: [endpointOf(hook)] };
  return { kind: "none", endpoints: [] };
}

function endpointOf(row: EndpointRow): WatchRouteEndpoint {
  return {
    id: row.id,
    url: row.url,
    dialect: row.dialect,
    suspended: row.suspended_at !== null || row.active === 0,
  };
}

/**
 * The route a connection's watch takes at `now`. Several webhooks of one
 * keeper are one route: every one of them gets the firing, and the route
 * names the first.
 */
export function connectionWatchRoute(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    agent: HostWatchAgent | null | undefined;
    now: number;
  },
): WatchRoute {
  const receivers = connectionWatchReceivers(db, { ...input, limit: 1 });
  const [first] = receivers.endpoints;
  if (receivers.kind === "none" || !first) return { kind: "none" };
  return { kind: receivers.kind, host: hostOf(first.url), suspended: first.suspended };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an unreadable address";
  }
}

/** One sentence naming a route, for a tool answer or the owner. */
export function describeWatchRoute(route: WatchRoute): string {
  switch (route.kind) {
    case "webhook":
      return route.suspended
        ? `Firings go to the webhook at ${route.host}, which is suspended after a day of failed deliveries; subscribe again to resume it.`
        : `Firings go to the webhook at ${route.host}.`;
    case "hook":
      return route.suspended
        ? `Firings go to the connection's hook at ${route.host}, which is suspended after a day of failed deliveries until the owner saves it again in Omnesis.`
        : `Firings go to the connection's hook at ${route.host}, which the owner set in Omnesis.`;
    case "none":
      return "Nothing receives this watch's firings yet: subscribe to the watch.fired event, or the owner is told instead.";
  }
}
