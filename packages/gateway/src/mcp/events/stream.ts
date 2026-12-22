// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { createLogger, type Logger } from "@omnesis/core";
import * as z from "zod/v4";
import {
  decodeCursor,
  encodeCursor,
  EVENTS_ERROR,
  watchFiredArgumentsSchema,
  WATCH_FIRED_EVENT,
} from "./protocol.js";
import { headSequence, keeperEventsAfter, resolveStart } from "./store.js";
import type { HostWatchAgent } from "../../subscriptions/host-watch-agent.js";
import type { TicketRevokedReason } from "./stream-store.js";
import type { Db } from "../../data/types.js";

/**
 * `events/stream`: the MCP Events push stream.
 *
 * The client POSTs the request and reads the response as server-sent events.
 * The stream opens with `notifications/events/active`, then carries each
 * firing after the client's cursor as `notifications/events/event`, and
 * `notifications/events/heartbeat` whenever nothing else was sent for the
 * heartbeat interval, each carrying the cursor to resume from. The client
 * ends it by going away; the gateway ends it with
 * `notifications/events/terminated` and a `complete` result once the stream
 * may no longer receive — its ticket revoked, its connection gone, Watches
 * turned off — or the gateway shuts down.
 *
 * A stream refused while its access is held answers `forbidden` (-32024):
 * access can return, and the client tries again later. A ticket's stream
 * whose watch has ended (deleted, expired or removed with its connection)
 * answers `not found` (-32023) instead, and every ticket for that watch is
 * revoked: nothing will ever arrive on it again.
 *
 * The stream reads the event log on a reader handle, polling for a new head;
 * it writes only through the writer, one short op each, to record that it is
 * open, which firings it wrote out (each then counts as delivered), and that
 * it closed. No writer transaction is held while it waits.
 */

/** What a stream may receive: one keeper's firings, of one watch or all its watches. */
export interface EventStreamScope {
  grantId: string;
  agent: HostWatchAgent | null;
  /** Set for a ticket's stream: the ticket's watch and nothing else. */
  ticket: { id: string; watchId: string } | null;
}

export interface EventStreamWriter {
  openMcpEventStream(input: {
    id: string;
    grantId: string;
    ticketId: string | null;
    watchId: string | null;
    agent: HostWatchAgent | null;
    now: number;
  }): Promise<void>;
  closeMcpEventStream(input: { id: string; now: number }): Promise<void>;
  recordMcpStreamDeliveries(input: { firingIds: readonly string[]; now: number }): Promise<void>;
  revokeMcpEventTickets(input: {
    scope: { kind: "watch"; watchId: string };
    reason: TicketRevokedReason;
    now: number;
  }): Promise<number>;
}

/**
 * Whether a stream may receive now: `receive`; `held` while Watches is off or
 * the connection, its keeper or the ticket may not receive, which can change;
 * `ended` once a ticket's watch no longer stands, which cannot.
 */
export type EventStreamAccess = "receive" | "held" | "ended";

/** How often a stream looks at the log and rechecks its access; tests shorten them. */
export interface EventStreamTiming {
  pollMs: number;
  recheckMs: number;
  defaultHeartbeatMs: number;
  minHeartbeatMs: number;
  maxHeartbeatMs: number;
}

export const DEFAULT_EVENT_STREAM_TIMING: EventStreamTiming = {
  pollMs: 1_000,
  recheckMs: 5_000,
  defaultHeartbeatMs: 30_000,
  minHeartbeatMs: 5_000,
  maxHeartbeatMs: 120_000,
};

/** The timing a test gateway names through its environment, or null for the defaults. */
export function eventStreamTimingFromEnv(env: NodeJS.ProcessEnv): EventStreamTiming | null {
  const poll = Number(env["OMNESIS_TEST_MCP_EVENTS_STREAM_POLL_MS"]);
  const minHeartbeat = Number(env["OMNESIS_TEST_MCP_EVENTS_STREAM_MIN_HEARTBEAT_MS"]);
  const pollValid = Number.isInteger(poll) && poll > 0;
  const heartbeatValid = Number.isInteger(minHeartbeat) && minHeartbeat > 0;
  if (!pollValid && !heartbeatValid) return null;
  return {
    ...DEFAULT_EVENT_STREAM_TIMING,
    ...(pollValid ? { pollMs: poll, recheckMs: poll } : {}),
    ...(heartbeatValid ? { minHeartbeatMs: minHeartbeat } : {}),
  };
}

export interface EventStreamDeps {
  /** A reader handle; never written through. */
  db: Db;
  writer: EventStreamWriter;
  scope: EventStreamScope;
  /**
   * Whether the stream may still receive: the connection, its keeper, the
   * ticket and Watches are all live, and a ticket's watch still stands.
   * Asked when it opens and every `recheckMs` after.
   */
  access(): EventStreamAccess;
  /** Whether the keeper keeps this watch, for a sign-in stream narrowed to one. */
  keepsWatch(watchId: string): boolean;
  /** Fires when the gateway shuts down, ending every stream. */
  shutdown?: AbortSignal;
  timing?: EventStreamTiming;
  log?: Logger;
  now?(): number;
}

const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";
/** Most events one look at the log writes out before it looks again. */
const BATCH = 50;

const streamParams = z
  .object({
    name: z.string().min(1).max(200),
    arguments: z.unknown().optional(),
    cursor: z.string().max(64).nullable().optional(),
    maxAgeMs: z.number().int().nonnegative().optional(),
    heartbeatMs: z.number().int().positive().optional(),
    includeLifecycle: z.boolean().optional(),
    /** Also the owner's decisions on this keeper's held Answers about its firings. */
    includeAnswers: z.boolean().optional(),
  })
  .passthrough();
const anyResult = z.object({}).passthrough();

interface StreamContext extends KeeperReadContext {
  mcpReq: {
    id: string | number;
    signal: AbortSignal;
    notify(notification: { method: string; params?: Record<string, unknown> }): Promise<void>;
  };
  http?: { req?: { signal?: AbortSignal; headers?: { get(name: string): string | null } } };
}

/** Register `events/stream` on a per-request server. */
export function registerEventStreamHandler(server: McpServer, deps: EventStreamDeps): void {
  server.server.setRequestHandler(
    "events/stream",
    { params: streamParams, result: anyResult } as never,
    (async (raw: unknown, context: StreamContext) => serveEventStream(raw, context, deps)) as never,
  );
}

async function serveEventStream(
  raw: unknown,
  context: StreamContext,
  deps: EventStreamDeps,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const timing = deps.timing ?? DEFAULT_EVENT_STREAM_TIMING;
  const log = deps.log ?? createLogger("gateway").child("mcp-events");
  const parsed = streamParams.safeParse(raw ?? {});
  if (!parsed.success) throw new ProtocolError(EVENTS_ERROR.invalidParams, "Invalid params.");
  const input = parsed.data;
  const { watchId, cursor } = await admitKeeperRead(deps, input, context, log, now());
  const { scope } = deps;
  const heartbeatMs = Math.min(
    timing.maxHeartbeatMs,
    Math.max(timing.minHeartbeatMs, input.heartbeatMs ?? timing.defaultHeartbeatMs),
  );
  const subscriptionId = context.mcpReq.id;
  const meta = { [SUBSCRIPTION_ID_META]: subscriptionId };
  const done = new AbortController();
  const stop = () => done.abort();
  const signals = [context.mcpReq.signal, context.http?.req?.signal, deps.shutdown].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  for (const signal of signals) {
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  }
  const notify = async (method: string, params: Record<string, unknown>): Promise<boolean> => {
    if (done.signal.aborted) return false;
    try {
      await context.mcpReq.notify({ method, params: { ...params, _meta: meta } });
      return true;
    } catch {
      // A notification that cannot be written means the client is gone.
      stop();
      return false;
    }
  };

  const opened = now();
  let { start: position, truncated } = resolveStart(deps.db, {
    cursor,
    ...(input.maxAgeMs === undefined ? {} : { maxAgeMs: input.maxAgeMs }),
    now: opened,
  });
  const streamId = `mcpst_${randomUUID()}`;
  await deps.writer.openMcpEventStream({
    id: streamId,
    grantId: scope.grantId,
    ticketId: scope.ticket?.id ?? null,
    watchId,
    agent: scope.agent,
    now: opened,
  });
  log.info(
    `Opened push stream ${streamId} for ${scope.ticket ? `ticket ${scope.ticket.id}` : `connection ${scope.grantId}`}`,
  );
  let ended: "client" | "revoked" | "watch ended" | "shutdown" = "client";
  try {
    if (
      !(await notify("notifications/events/active", {
        cursor: encodeCursor({ sequence: position, issuedAt: opened }),
        truncated,
        heartbeatMs,
      }))
    ) {
      return complete(meta);
    }
    truncated = false;
    let lastSent = now();
    let lastCheck = now();
    let lastHead = -1;
    while (!done.signal.aborted) {
      const head = headSequence(deps.db);
      if (head !== lastHead) {
        // The keeper's events after the position, up to the head read above:
        // a batch shorter than BATCH has seen everything to that head.
        const events = keeperEventsAfter(deps.db, {
          grantId: scope.grantId,
          agent: scope.agent,
          watchId,
          after: position,
          limit: BATCH,
          includeLifecycle: input.includeLifecycle === true,
          includeAnswers: input.includeAnswers === true,
        });
        const written: string[] = [];
        for (const event of events) {
          if (event.sequence > head) break;
          const sent = await notify("notifications/events/event", {
            eventId: event.eventId,
            name: event.name,
            timestamp: new Date(event.occurredAt).toISOString(),
            data: event.data,
            cursor: encodeCursor({ sequence: event.sequence, issuedAt: now() }),
          });
          if (!sent) break;
          position = event.sequence;
          lastSent = now();
          if (event.firingId !== null) written.push(event.firingId);
        }
        if (written.length > 0) {
          await deps.writer.recordMcpStreamDeliveries({ firingIds: written, now: now() });
        }
        if (done.signal.aborted) break;
        if (events.length < BATCH) {
          position = Math.max(position, head);
          lastHead = head;
        }
      }
      if (now() - lastCheck >= timing.recheckMs) {
        lastCheck = now();
        const access = keeperReadAccess(deps, watchId, input.includeLifecycle === true);
        if (access === "ended") {
          ended = "watch ended";
          await endTicket(deps, now(), log);
          await notify("notifications/events/terminated", {
            error: { code: EVENTS_ERROR.notFound, message: "This watch has ended." },
          });
          break;
        }
        if (access === "held") {
          ended = "revoked";
          await notify("notifications/events/terminated", {
            error: {
              code: EVENTS_ERROR.forbidden,
              message: "This stream may no longer receive firings.",
            },
          });
          break;
        }
      }
      if (now() - lastSent >= heartbeatMs) {
        if (
          !(await notify("notifications/events/heartbeat", {
            cursor: encodeCursor({ sequence: position, issuedAt: now() }),
          }))
        ) {
          break;
        }
        lastSent = now();
      }
      if (lastHead === head || done.signal.aborted) await pause(timing.pollMs, done.signal);
    }
    if (ended === "client" && deps.shutdown?.aborted) {
      ended = "shutdown";
      await notifyDirect(context, "notifications/events/terminated", {
        error: { code: EVENTS_ERROR.unsupported, message: "The gateway is shutting down." },
        _meta: meta,
      });
    }
    return complete(meta);
  } finally {
    for (const signal of signals) signal.removeEventListener("abort", stop);
    try {
      await deps.writer.closeMcpEventStream({ id: streamId, now: now() });
    } catch (error) {
      log.warn(
        `Could not record push stream ${streamId} closed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    log.info(`Closed push stream ${streamId} (${ended})`);
  }
}

/** What a stream or a poll asks for: the event, which watch, and where to start. */
export interface KeeperReadRequest {
  name: string;
  arguments?: unknown;
  cursor?: string | null;
  includeLifecycle?: boolean;
}

/** The headers of the HTTP request a read arrived on, when it arrived on one. */
export interface KeeperReadContext {
  http?: { req?: { headers?: { get(name: string): string | null } } };
}

/**
 * Admit a read of a keeper's events, by push stream or poll: the event must
 * be the watch event, a ticket reads only its own watch, a sign-in read
 * narrowed to a watch must name one the keeper keeps, and the read must be
 * allowed now. Returns the watch read (null for every watch the keeper
 * keeps) and the decoded cursor; throws the refusal the client reads.
 */
export async function admitKeeperRead(
  deps: Pick<EventStreamDeps, "scope" | "access" | "keepsWatch"> & {
    writer: Pick<EventStreamWriter, "revokeMcpEventTickets">;
  },
  input: KeeperReadRequest,
  context: KeeperReadContext,
  log: Logger,
  at: number,
): Promise<{ watchId: string | null; cursor: { sequence: number; issuedAt: number } | null }> {
  // The SDK holds a 2026-07-28 request to its `Mcp-Name` header before this
  // runs. A client with no per-request envelope need not send the header, but
  // one that names another event is refused.
  const headerName = context.http?.req?.headers?.get("mcp-name");
  if (headerName !== null && headerName !== undefined && headerName !== input.name) {
    throw new ProtocolError(-32020, "The Mcp-Name header must match params.name.");
  }
  if (input.name !== WATCH_FIRED_EVENT) {
    throw new ProtocolError(EVENTS_ERROR.notFound, "Unknown event.", { kind: "event" });
  }
  const args = watchFiredArgumentsSchema.safeParse(input.arguments ?? {});
  if (!args.success) {
    throw new ProtocolError(EVENTS_ERROR.invalidParams, "Invalid event arguments.");
  }
  const { scope } = deps;
  let watchId: string | null = args.data.watchId ?? null;
  if (scope.ticket) {
    if (watchId !== null && watchId !== scope.ticket.watchId) {
      throw new ProtocolError(
        EVENTS_ERROR.forbidden,
        "This ticket receives only its own watch's firings.",
      );
    }
    watchId = scope.ticket.watchId;
  } else if (watchId !== null && !deps.keepsWatch(watchId)) {
    throw new ProtocolError(EVENTS_ERROR.notFound, "No such watch.", { kind: "watch" });
  }
  const access = keeperReadAccess(deps, watchId, input.includeLifecycle === true);
  if (access === "ended") {
    await endTicket(deps, at, log);
    throw new ProtocolError(EVENTS_ERROR.notFound, "This watch has ended.", { kind: "watch" });
  }
  if (access === "held") {
    throw new ProtocolError(EVENTS_ERROR.forbidden, "This connection may not receive firings now.");
  }
  let cursor: { sequence: number; issuedAt: number } | null = null;
  if (input.cursor !== null && input.cursor !== undefined) {
    cursor = decodeCursor(input.cursor);
    if (!cursor) throw new ProtocolError(EVENTS_ERROR.invalidParams, "Unknown cursor.");
  }
  return { watchId, cursor };
}

/**
 * Whether a read may go on: `ended` for a ticket whose watch no longer stands
 * (unless it asked for lifecycle receipts, which outlive the watch), else what
 * the connection's access says.
 */
export function keeperReadAccess(
  deps: Pick<EventStreamDeps, "scope" | "access" | "keepsWatch">,
  watchId: string | null,
  includeLifecycle: boolean,
): EventStreamAccess {
  return deps.scope.ticket && !includeLifecycle && watchId && !deps.keepsWatch(watchId)
    ? "ended"
    : deps.access();
}

/** Revoke every ticket of a ticket read's watch, which has ended. */
export async function endTicket(
  deps: Pick<EventStreamDeps, "scope"> & {
    writer: Pick<EventStreamWriter, "revokeMcpEventTickets">;
  },
  at: number,
  log: Logger,
): Promise<void> {
  const watchId = deps.scope.ticket?.watchId;
  if (!watchId) return;
  try {
    const revoked = await deps.writer.revokeMcpEventTickets({
      scope: { kind: "watch", watchId },
      reason: "watch_ended",
      now: at,
    });
    if (revoked > 0) log.info(`Revoked ${revoked} delivery tickets of ended watch ${watchId}`);
  } catch (error) {
    log.warn(
      `Could not revoke the delivery tickets of ended watch ${watchId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function complete(meta: Record<string, unknown>): Record<string, unknown> {
  return { resultType: "complete", _meta: meta };
}

async function notifyDirect(
  context: StreamContext,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  try {
    await context.mcpReq.notify({ method, params });
  } catch {
    // The client is already gone.
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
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
