// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { createLogger, type Logger } from "@omnesis/core";
import * as z from "zod/v4";
import { hostWatchAgentColumns, hostWatchAgentSql } from "../../subscriptions/host-watch-agent.js";
import { encodeCursor, EVENTS_ERROR, WATCH_FIRED_EVENT } from "./protocol.js";
import { headSequence, keeperEventsAfter, resolveStart } from "./store.js";
import {
  admitKeeperRead,
  DEFAULT_EVENT_STREAM_TIMING,
  endTicket,
  keeperReadAccess,
  type EventStreamAccess,
  type EventStreamScope,
  type EventStreamTiming,
  type KeeperReadContext,
} from "./stream.js";
import {
  eventPollerLastPolledAt,
  POLL_RECORD_INTERVAL_MS,
  type EventPoller,
  type TicketRevokedReason,
} from "./stream-store.js";
import type { Db } from "../../data/types.js";

/**
 * Polling for a keeper's firings, for a client Omnesis cannot push to.
 *
 * `events/poll` is the MCP Events poll: the client sends its cursor and gets
 * the firings after it, oldest first, with the cursor to send next. A cron
 * job holding the connection's sign-in or a delivery ticket calls it without
 * any model in the loop, and wakes its agent only when a firing came back.
 * `waitMs` holds the request open until a firing arrives or the wait ends,
 * so a script that polls in a loop hears of one within a second or so.
 *
 * `check_watch_firings` is the same inbox for a model that checks in on its
 * own schedule: it keeps no cursor, and lists the firings of the keeper's
 * watches nobody has asked Omnesis about yet. Asking about one with
 * `ask_omnesis` takes it off the list.
 *
 * Either one is a poll. The poll's time is recorded on the writer, at most
 * every {@link POLL_RECORD_INTERVAL_MS} unless it returned new firings, which
 * are then delivered: a keeper that polls is a route for its firings, so they
 * wait in the log for its next poll instead of going straight to the owner.
 * The log itself is read on a reader handle, and no writer transaction is
 * held while a poll waits.
 */

export interface EventPollWriter {
  recordMcpEventPoll(input: {
    poller: EventPoller;
    firingIds: readonly string[];
    now: number;
  }): Promise<void>;
  revokeMcpEventTickets(input: {
    scope: { kind: "watch"; watchId: string };
    reason: TicketRevokedReason;
    now: number;
  }): Promise<number>;
}

export interface EventPollDeps {
  /** A reader handle; never written through. */
  db: Db;
  writer: EventPollWriter;
  scope: EventStreamScope;
  /** Whether the poller may receive now; as for a push stream. */
  access(): EventStreamAccess;
  /** Whether the keeper keeps this watch and it has not ended. */
  keepsWatch(watchId: string): boolean;
  /** Fires when the gateway shuts down, ending every wait. */
  shutdown?: AbortSignal;
  /** How often a waiting poll looks at the log and rechecks access. */
  timing?: EventStreamTiming;
  log?: Logger;
  now?(): number;
}

/** Most events one poll returns. */
export const MAX_POLL_EVENTS = 100;
const DEFAULT_POLL_EVENTS = 50;
/** The longest a poll waits for a firing before it answers with none. */
export const MAX_POLL_WAIT_MS = 60_000;

const pollParams = z
  .object({
    name: z.string().min(1).max(200),
    arguments: z.unknown().optional(),
    cursor: z.string().max(64).nullable().optional(),
    maxAgeMs: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(MAX_POLL_EVENTS).optional(),
    waitMs: z.number().int().nonnegative().optional(),
    includeLifecycle: z.boolean().optional(),
    includeAnswers: z.boolean().optional(),
  })
  .passthrough();
const anyResult = z.object({}).passthrough();

interface PollContext extends KeeperReadContext {
  mcpReq: { signal: AbortSignal };
  http?: { req?: { signal?: AbortSignal; headers?: { get(name: string): string | null } } };
}

/** Register `events/poll` on a per-request server. */
export function registerEventPollHandler(server: McpServer, deps: EventPollDeps): void {
  server.server.setRequestHandler(
    "events/poll",
    { params: pollParams, result: anyResult } as never,
    (async (raw: unknown, context: PollContext) => serveEventPoll(raw, context, deps)) as never,
  );
}

/**
 * Record a poll on the writer when it must be: it returned firings not yet
 * delivered, which become delivered, or its recorded time is older than
 * {@link POLL_RECORD_INTERVAL_MS}. Any other poll writes nothing. `watchId`
 * is the one watch a sign-in poll asked about, null for every watch.
 */
async function recordPoll(
  deps: Pick<EventPollDeps, "db" | "writer" | "scope">,
  returned: readonly string[],
  watchId: string | null,
  at: number,
): Promise<void> {
  const poller: EventPoller = {
    grantId: deps.scope.grantId,
    agent: deps.scope.agent,
    ticket: deps.scope.ticket,
    watchId,
  };
  const firingIds = undeliveredFirings(deps.db, returned);
  if (firingIds.length === 0) {
    const last = eventPollerLastPolledAt(deps.db, poller);
    if (last !== null && at - last < POLL_RECORD_INTERVAL_MS) return;
  }
  await deps.writer.recordMcpEventPoll({ poller, firingIds, now: at });
}

async function serveEventPoll(
  raw: unknown,
  context: PollContext,
  deps: EventPollDeps,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const timing = deps.timing ?? DEFAULT_EVENT_STREAM_TIMING;
  const log = deps.log ?? createLogger("gateway").child("mcp-events");
  const parsed = pollParams.safeParse(raw ?? {});
  if (!parsed.success) throw new ProtocolError(EVENTS_ERROR.invalidParams, "Invalid params.");
  const input = parsed.data;
  const { watchId, cursor } = await admitKeeperRead(deps, input, context, log, now());
  const limit = input.limit ?? DEFAULT_POLL_EVENTS;
  const includeLifecycle = input.includeLifecycle === true;
  const waitMs = Math.min(input.waitMs ?? 0, MAX_POLL_WAIT_MS);
  const started = now();
  let { start: position, truncated } = resolveStart(deps.db, {
    cursor,
    ...(input.maxAgeMs === undefined ? {} : { maxAgeMs: input.maxAgeMs }),
    now: started,
  });

  const done = new AbortController();
  const stop = () => done.abort();
  const signals = [context.mcpReq.signal, context.http?.req?.signal, deps.shutdown].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  for (const signal of signals) {
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  }
  try {
    let lastCheck = started;
    for (;;) {
      const head = headSequence(deps.db);
      const events = keeperEventsAfter(deps.db, {
        grantId: deps.scope.grantId,
        agent: deps.scope.agent,
        watchId,
        after: position,
        limit,
        includeLifecycle,
        includeAnswers: input.includeAnswers === true,
      }).filter((event) => event.sequence <= head);
      const hasMore = events.length === limit;
      const last = events.at(-1);
      // A batch shorter than the limit has seen everything up to the head.
      position = hasMore && last ? last.sequence : Math.max(position, head);
      if (events.length > 0 || waitMs === 0 || now() - started >= waitMs || done.signal.aborted) {
        const at = now();
        // A client gone before the answer received nothing.
        if (!context.mcpReq.signal.aborted && context.http?.req?.signal?.aborted !== true) {
          await recordPoll(
            deps,
            events.flatMap((event) => (event.firingId === null ? [] : [event.firingId])),
            watchId,
            at,
          );
        }
        return {
          events: events.map((event) => ({
            eventId: event.eventId,
            name: event.name,
            timestamp: new Date(event.occurredAt).toISOString(),
            data: event.data,
            cursor: encodeCursor({ sequence: event.sequence, issuedAt: at }),
          })),
          cursor: encodeCursor({ sequence: position, issuedAt: at }),
          truncated,
          hasMore,
        };
      }
      truncated = false;
      if (now() - lastCheck >= timing.recheckMs) {
        lastCheck = now();
        const access = keeperReadAccess(deps, watchId, includeLifecycle);
        if (access === "ended") await endTicket(deps, now(), log);
        if (access !== "receive") {
          throw new ProtocolError(
            access === "ended" ? EVENTS_ERROR.notFound : EVENTS_ERROR.forbidden,
            access === "ended"
              ? "This watch has ended."
              : "This connection may not receive firings now.",
            access === "ended" ? { kind: "watch" } : undefined,
          );
        }
      }
      await pause(Math.min(timing.pollMs, Math.max(0, waitMs - (now() - started))), done.signal);
    }
  } finally {
    for (const signal of signals) signal.removeEventListener("abort", stop);
  }
}

/** One firing as `check_watch_firings` lists it: the event's own payload. */
export interface PendingFiring {
  watchId: string;
  firingId: string;
  firedAt: string;
  condition: string;
  label: string | null;
  matchCount: number;
  prefer?: string;
  /** Whether an earlier check or delivery already handed this firing over. */
  seenBefore: boolean;
}

/** How far back `check_watch_firings` looks for firings nobody asked about. */
export const PENDING_FIRINGS_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Most firings one check lists. */
export const MAX_PENDING_FIRINGS = 20;

/**
 * The keeper's firings nobody has asked Omnesis about, oldest first, from the
 * last {@link PENDING_FIRINGS_WINDOW_MS}: what `check_watch_firings` lists.
 * Firings of a watch that no longer stands, and withdrawn ones, are left out.
 * Records the check as a poll, delivering what it lists for the first time.
 * Throws a refusal the agent reads when the keeper may not receive now.
 */
export async function checkKeeperFirings(
  deps: Pick<EventPollDeps, "db" | "writer" | "scope" | "access" | "keepsWatch" | "now">,
  options: { watchId?: string } = {},
): Promise<{ firings: PendingFiring[]; more: boolean }> {
  const now = deps.now ?? Date.now;
  if (deps.access() !== "receive") throw new KeeperFiringsUnavailable();
  const at = now();
  const rows = deps.db
    .prepare<
      Array<string | number | null>,
      { firing_id: string; data_json: string; delivered_at: number | null; watch_id: string }
    >(
      `SELECT e.firing_id, e.data_json, f.delivered_at, e.watch_id
         FROM mcp_events e
         JOIN subscription_firings f ON f.id = e.firing_id
         JOIN subscriptions s ON s.id = e.subscription_id
        WHERE e.access_grant_id = ? AND e.event_name = ? AND e.created_at > ?
          AND (? IS NULL OR e.watch_id = ?)
          AND f.handled_at IS NULL AND f.status <> 'blocked'
          AND ${hostWatchAgentSql("s")}
        ORDER BY e.sequence
        LIMIT ?`,
    )
    .all(
      deps.scope.grantId,
      WATCH_FIRED_EVENT,
      at - PENDING_FIRINGS_WINDOW_MS,
      options.watchId ?? null,
      options.watchId ?? null,
      ...hostWatchAgentColumns(deps.scope.agent),
      // A few spare rows, so firings of ended watches dropped below do not
      // hide that more are waiting.
      MAX_PENDING_FIRINGS * 2 + 1,
    );
  const standing = rows.filter((row) => deps.keepsWatch(row.watch_id));
  const listed = standing.slice(0, MAX_PENDING_FIRINGS);
  const firings = listed.map((row): PendingFiring => {
    const data = JSON.parse(row.data_json) as Record<string, unknown>;
    return {
      watchId: row.watch_id,
      firingId: row.firing_id,
      firedAt: typeof data["firedAt"] === "string" ? data["firedAt"] : "",
      condition: typeof data["condition"] === "string" ? data["condition"] : "",
      label: typeof data["label"] === "string" ? data["label"] : null,
      matchCount: typeof data["matchCount"] === "number" ? data["matchCount"] : 0,
      ...(typeof data["prefer"] === "string" ? { prefer: data["prefer"] } : {}),
      seenBefore: row.delivered_at !== null,
    };
  });
  await recordPoll(
    deps,
    firings.filter((firing) => !firing.seenBefore).map((firing) => firing.firingId),
    options.watchId ?? null,
    at,
  );
  return { firings, more: standing.length > MAX_PENDING_FIRINGS };
}

/** The keeper may not receive firings now: Watches is off, or its access is held. */
export class KeeperFiringsUnavailable extends Error {
  constructor() {
    super("This connection may not receive watch firings now.");
    this.name = "KeeperFiringsUnavailable";
  }
}

/** Which of these firings no receiver has taken yet. A reader. */
function undeliveredFirings(db: Db, firingIds: readonly string[]): string[] {
  if (firingIds.length === 0) return [];
  const ids = firingIds.slice(0, MAX_POLL_EVENTS);
  return db
    .prepare<string[], { id: string }>(
      `SELECT id FROM subscription_firings
        WHERE id IN (${ids.map(() => "?").join(", ")}) AND delivered_at IS NULL`,
    )
    .all(...ids)
    .map((row) => row.id);
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    timer.unref?.();
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
