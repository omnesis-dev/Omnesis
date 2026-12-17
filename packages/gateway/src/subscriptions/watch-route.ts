// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { WATCH_FIRED_EVENT } from "../mcp/events/protocol.js";
import { POLL_ROUTE_WINDOW_MS } from "./store-firing-delivery.js";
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
 * - `watch_hook`: the watch's own hook, which the owner set on the watch or
 *   confirmed when an agent supplied it: a signed webhook, or a Claude
 *   scheduled task. `suspended` as for a webhook, until the owner saves the
 *   hook again.
 * - `webhook`: the keeper's own webhooks — the ones the connection registered
 *   over MCP Events, or on an agent host, the ones the agent keeping the watch
 *   registered. `host` is the receiver's host name, enough for the owner to
 *   recognise it; `suspended` when deliveries to it stopped after a day of
 *   failures, until it is subscribed again.
 * - `stream`, opened with the connection's sign-in: an MCP Events push
 *   stream (`events/stream`) the keeper holds open now. Like a webhook, it is
 *   the keeper's own choice, and a route only while it is open.
 * - `hook`: the hook the owner set on the connection, which takes every
 *   firing of the connection that no webhook or open sign-in stream of its
 *   keeper takes; `suspended` as for a webhook, until the owner saves the
 *   hook again.
 * - `stream`, with a delivery ticket whose stream is open now.
 * - `poll`: the keeper polls for its firings (`events/poll` or the
 *   `check_watch_firings` tool), with its sign-in or a live ticket for the
 *   watch, and did so within {@link POLL_ROUTE_WINDOW_MS}. The firing waits in
 *   the log for its next poll.
 * - `stream`, with a delivery ticket whose stream is closed: a live ticket for
 *   the watch is a route whether its stream is open or not, since the app
 *   that holds it reconnects and resumes, and the firing waits in the log
 *   until it does.
 * - `none`: nothing receives the firing. The owner is told instead.
 *
 * A ticket and a poll rank below the owner's hook: a ticket goes to any
 * client that asks for one, and neither may take firings from a hook the
 * owner chose.
 *
 * `open` on a stream route says whether a stream that receives the watch is
 * open now.
 */
export type WatchRoute =
  | {
      readonly kind: "watch_hook";
      readonly format: "signed" | "claude_task";
      readonly host: string;
      readonly suspended: boolean;
    }
  | { readonly kind: "webhook"; readonly host: string; readonly suspended: boolean }
  | { readonly kind: "stream"; readonly open: boolean }
  | { readonly kind: "hook"; readonly host: string; readonly suspended: boolean }
  | { readonly kind: "poll" }
  | { readonly kind: "none" };

export type WatchRouteKind = WatchRoute["kind"];

/** One endpoint a firing is queued to. */
export interface WatchRouteEndpoint {
  readonly id: string;
  readonly url: string;
  readonly dialect: string;
  readonly suspended: boolean;
  /** How a watch hook is sent; null for every other endpoint. */
  readonly hookFormat: "signed" | "claude_task" | null;
}

/**
 * The route a firing takes and the endpoints it is queued to, in delivery
 * order. A stream or poll route has no endpoints: its readers pull from the log.
 */
export interface WatchRouteReceivers {
  readonly kind: WatchRouteKind;
  readonly endpoints: readonly WatchRouteEndpoint[];
  /** For a stream route, whether a stream that receives the watch is open now. */
  readonly streamOpen?: boolean;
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
  hook_format: "signed" | "claude_task" | null;
}

const ENDPOINT_COLUMNS = "e.id, e.url, e.dialect, e.suspended_at, e.active, e.hook_format";

/**
 * The route a connection's watch takes at `now`, and every endpoint on it.
 *
 * The watch's own hook comes first, once it is confirmed and while it is not
 * suspended. Then the keeper's
 * own webhooks: every live one that receives this
 * watch, a working one before a suspended one. A connection's webhook only
 * ever receives its own keeper's firings — an agent's webhook its agent's, a
 * webhook registered without an agent only the firings of watches no agent
 * keeps. Then a push stream the keeper opened with its sign-in and holds
 * open. When the keeper has none of these, the connection's hook takes the
 * firing; without a hook, a ticket's open stream, then the keeper's recent
 * polls, then a live ticket whose stream is closed; with none, nothing does.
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
  const watchHook = db
    .prepare<[string, string, number, string], EndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} ${LIVE_ENDPOINTS}
          AND e.watch_id = ? AND e.awaiting_owner = 0
          AND e.active = 1 AND e.suspended_at IS NULL
        LIMIT 1`,
    )
    .get(input.grantId, WATCH_FIRED_EVENT, input.now, input.watchId);
  if (watchHook) return { kind: "watch_hook", endpoints: [endpointOf(watchHook)] };
  const own = db
    .prepare<Array<string | number | null>, EndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} ${LIVE_ENDPOINTS}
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
  const stream = streamReceivers(db, input);
  if (stream.signInOpen) return { kind: "stream", endpoints: [], streamOpen: true };
  const hook = db
    .prepare<[string, string, number], EndpointRow>(
      `SELECT ${ENDPOINT_COLUMNS} ${LIVE_ENDPOINTS}
          AND e.registered_by = 'owner' AND e.watch_id IS NULL
        ${ROUTE_ORDER}
        LIMIT 1`,
    )
    .get(input.grantId, WATCH_FIRED_EVENT, input.now);
  if (hook) return { kind: "hook", endpoints: [endpointOf(hook)] };
  if (stream.ticket && stream.ticketOpen)
    return { kind: "stream", endpoints: [], streamOpen: true };
  if (keeperPolled(db, input)) return { kind: "poll", endpoints: [] };
  if (stream.ticket) return { kind: "stream", endpoints: [], streamOpen: false };
  return { kind: "none", endpoints: [] };
}

/**
 * Whether the keeper polled for the watch's firings within
 * {@link POLL_ROUTE_WINDOW_MS}: with its sign-in, for every watch it keeps or
 * for this one, or with a ticket for this watch that is still live.
 */
function keeperPolled(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    agent: HostWatchAgent | null | undefined;
    now: number;
  },
): boolean {
  return (
    db
      .prepare<Array<string | number | null>, { present: number }>(
        `SELECT 1 AS present FROM mcp_event_polls p
          WHERE p.access_grant_id = ? AND p.last_polled_at > ?
            AND (p.watch_id IS NULL OR p.watch_id = ?)
            AND ${hostWatchAgentSql("p")}
            AND (p.ticket_id IS NULL OR EXISTS (
              SELECT 1 FROM mcp_event_tickets t WHERE t.id = p.ticket_id AND t.revoked_at IS NULL))
          LIMIT 1`,
      )
      .get(
        input.grantId,
        input.now - POLL_ROUTE_WINDOW_MS,
        input.watchId,
        ...hostWatchAgentColumns(input.agent),
      ) !== undefined
  );
}

/**
 * The keeper's push streams for the watch: whether one opened with the
 * connection's sign-in, for this watch or all the keeper's, is open; whether
 * the keeper holds a live delivery ticket for it; and whether a stream opened
 * with one of its tickets is open.
 */
function streamReceivers(
  db: Db,
  input: { grantId: string; watchId: string; agent: HostWatchAgent | null | undefined },
): { signInOpen: boolean; ticket: boolean; ticketOpen: boolean } {
  const keeper = hostWatchAgentColumns(input.agent);
  const ticket =
    db
      .prepare<Array<string | null>, { present: number }>(
        `SELECT 1 AS present FROM mcp_event_tickets t
          WHERE t.access_grant_id = ? AND t.watch_id = ? AND t.revoked_at IS NULL
            AND ${hostWatchAgentSql("t")}
          LIMIT 1`,
      )
      .get(input.grantId, input.watchId, ...keeper) !== undefined;
  const open = db
    .prepare<Array<string | null>, { signIn: number | null; ticket: number | null }>(
      `SELECT MAX(st.ticket_id IS NULL) AS signIn, MAX(st.ticket_id IS NOT NULL) AS ticket
         FROM mcp_event_streams st
        WHERE st.access_grant_id = ? AND st.closed_at IS NULL
          AND (st.watch_id IS NULL OR st.watch_id = ?)
          AND ${hostWatchAgentSql("st")}`,
    )
    .get(input.grantId, input.watchId, ...keeper);
  return { signInOpen: open?.signIn === 1, ticket, ticketOpen: open?.ticket === 1 };
}

function endpointOf(row: EndpointRow): WatchRouteEndpoint {
  return {
    id: row.id,
    url: row.url,
    dialect: row.dialect,
    suspended: row.suspended_at !== null || row.active === 0,
    hookFormat: row.hook_format,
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
  if (receivers.kind === "stream") return { kind: "stream", open: receivers.streamOpen ?? false };
  if (receivers.kind === "poll") return { kind: "poll" };
  const [first] = receivers.endpoints;
  if (receivers.kind === "none" || !first) return { kind: "none" };
  if (receivers.kind === "watch_hook") {
    return {
      kind: "watch_hook",
      format: first.hookFormat ?? "signed",
      host: hostOf(first.url),
      suspended: first.suspended,
    };
  }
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
    case "watch_hook": {
      const what =
        route.format === "claude_task"
          ? "the Claude scheduled task the owner confirmed for this watch"
          : `the hook at ${route.host} the owner set on this watch`;
      return route.suspended
        ? `Firings go to ${what}, which is suspended after a day of failed deliveries until the owner saves it again in Omnesis.`
        : `Firings go to ${what}.`;
    }
    case "webhook":
      return route.suspended
        ? `Firings go to the webhook at ${route.host}, which is suspended after a day of failed deliveries; subscribe again to resume it.`
        : `Firings go to the webhook at ${route.host}.`;
    case "stream":
      return route.open
        ? "Firings go to the app's push stream (MCP Events events/stream), which is open."
        : "Firings go to the app's push stream (MCP Events events/stream), which is closed now; they wait until it reconnects, and the owner is told about one that waits 10 minutes.";
    case "hook":
      return route.suspended
        ? `Firings go to the connection's hook at ${route.host}, which is suspended after a day of failed deliveries until the owner saves it again in Omnesis.`
        : `Firings go to the connection's hook at ${route.host}, which the owner set in Omnesis.`;
    case "poll":
      return "Firings wait in Omnesis for the app's next check (check_watch_firings or MCP Events events/poll); the owner is told about one nobody asks about within 30 minutes.";
    case "none":
      return "Nothing receives this watch's firings yet, so the owner is told about each one instead.";
  }
}
