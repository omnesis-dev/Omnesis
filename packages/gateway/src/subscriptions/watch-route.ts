// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { WATCH_FIRED_EVENT } from "../mcp/events/protocol.js";
import type { Db } from "../data/types.js";

/**
 * Where a watch's firings go: the one route a firing takes.
 *
 * - `webhook`: the connection registered an MCP Events webhook that receives
 *   this watch's firings. `host` is the receiver's host name, enough for the
 *   owner to recognise it; `suspended` when deliveries to it stopped after a
 *   day of failures, until the connection subscribes again.
 * - `none`: nothing receives the firing. The owner is told instead.
 */
export type WatchRoute =
  | { readonly kind: "webhook"; readonly host: string; readonly suspended: boolean }
  | { readonly kind: "none" };

export type WatchRouteKind = WatchRoute["kind"];

/**
 * The route a connection's watch takes at `now`: its earliest live webhook
 * that receives this watch, a working one before a suspended one, or none.
 * Several webhooks of one connection are one route: every one of them gets
 * the firing, and the route names the first.
 */
export function connectionWatchRoute(
  db: Db,
  input: { grantId: string; watchId: string; now: number },
): WatchRoute {
  const row = db
    .prepare<
      [string, string, number, string],
      { url: string; suspended_at: number | null; active: number }
    >(
      `SELECT url, suspended_at, active FROM mcp_event_subscriptions
        WHERE access_grant_id = ?
          AND event_name = ?
          AND terminated_at IS NULL
          AND (refresh_before IS NULL OR refresh_before > ?)
          AND (json_extract(arguments_json, '$.watchId') IS NULL
               OR json_extract(arguments_json, '$.watchId') = ?)
        ORDER BY (suspended_at IS NOT NULL OR active = 0), created_at, id
        LIMIT 1`,
    )
    .get(input.grantId, WATCH_FIRED_EVENT, input.now, input.watchId);
  if (!row) return { kind: "none" };
  return {
    kind: "webhook",
    host: hostOf(row.url),
    suspended: row.suspended_at !== null || row.active === 0,
  };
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
    case "none":
      return "Nothing receives this watch's firings yet: subscribe to the watch.fired event, or the owner is told instead.";
  }
}
