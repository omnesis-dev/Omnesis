// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { recordFiringDelivered } from "../../subscriptions/store-firing-delivery.js";
import {
  hostWatchAgentColumns,
  hostWatchAgentOfColumns,
  type HostWatchAgent,
} from "../../subscriptions/host-watch-agent.js";
import { headSequence } from "./store.js";
import type { Db } from "../../data/types.js";

/**
 * The push streams (`events/stream`) clients hold open on the MCP endpoint,
 * the polls (`events/poll`, `check_watch_firings`) clients make instead, and
 * the delivery tickets that open a stream or poll for a single watch.
 *
 * A ticket is a receive-only bearer for one watch's firings, handed to the
 * connection that keeps the watch by the `get_watch_ticket` tool, for a
 * helper that cannot hold the connection's own sign-in. Only its SHA-256 is
 * stored. It opens `events/stream` or calls `events/poll` for that watch and
 * nothing else, and is refused whenever its connection, its keeper or the
 * Watches Lab feature is not live. It is revoked when its watch is deleted or ends, its connection
 * is gone, or Watches is turned off.
 *
 * The writers run on the writer and touch one row, or a bounded batch; the
 * readers run on reader handles.
 */

/** What every ticket starts with, so the endpoint can tell one from an OAuth token. */
export const TICKET_PREFIX = "omtk_";

/** Most tickets one watch holds at once; issuing another revokes the oldest. */
export const MAX_TICKETS_PER_WATCH = 4;

/** Why a ticket stopped working, as its row records it. */
export type TicketRevokedReason =
  "rotated" | "watch_removed" | "watch_ended" | "watches_off" | "connection_gone";

export function hashTicket(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Whether a bearer is shaped like a ticket: the prefix and 43 base64url characters. */
export function isTicketToken(token: string): boolean {
  return /^omtk_[A-Za-z0-9_-]{43}$/.test(token);
}

export interface IssuedEventTicket {
  ticketId: string;
  /** The bearer itself. Returned once; never stored or logged. */
  token: string;
  /** The log's head when the ticket was issued: where its first stream starts. */
  head: number;
}

/**
 * Issue a ticket for one watch a keeper keeps. A watch that already holds
 * {@link MAX_TICKETS_PER_WATCH} live tickets loses its oldest, so a client
 * that asks again never piles them up.
 */
export function issueEventTicket(
  db: Db,
  input: { grantId: string; watchId: string; agent: HostWatchAgent | null; now: number },
): IssuedEventTicket {
  return db.transaction((): IssuedEventTicket => {
    const live = db
      .prepare<[string, string], { id: string }>(
        `SELECT id FROM mcp_event_tickets
          WHERE access_grant_id = ? AND watch_id = ? AND revoked_at IS NULL
          ORDER BY created_at DESC, id DESC`,
      )
      .all(input.grantId, input.watchId);
    const revoke = db.prepare(
      `UPDATE mcp_event_tickets SET revoked_at = ?, revoked_reason = 'rotated'
        WHERE id = ? AND revoked_at IS NULL`,
    );
    for (const row of live.slice(MAX_TICKETS_PER_WATCH - 1)) revoke.run(input.now, row.id);
    const token = `${TICKET_PREFIX}${randomBytes(32).toString("base64url")}`;
    const ticketId = `mcptk_${randomUUID()}`;
    db.prepare(
      `INSERT INTO mcp_event_tickets
         (id, token_hash, access_grant_id, watch_id, host_issuer, host_person, host_agent, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ticketId,
      hashTicket(token),
      input.grantId,
      input.watchId,
      ...hostWatchAgentColumns(input.agent),
      input.now,
    );
    return { ticketId, token, head: headSequence(db) };
  })();
}

/**
 * Revoke tickets: one watch's, one connection's, or every one. Returns how
 * many it revoked. A stream a revoked ticket opened ends at its next check.
 */
export function revokeEventTickets(
  db: Db,
  input: {
    scope:
      | { kind: "watch"; watchId: string }
      | { kind: "connection"; grantId: string }
      | { kind: "all" };
    reason: TicketRevokedReason;
    now: number;
  },
): number {
  const set = "UPDATE mcp_event_tickets SET revoked_at = ?, revoked_reason = ?";
  switch (input.scope.kind) {
    case "watch":
      return db
        .prepare(`${set} WHERE watch_id = ? AND revoked_at IS NULL`)
        .run(input.now, input.reason, input.scope.watchId).changes;
    case "connection":
      return db
        .prepare(`${set} WHERE access_grant_id = ? AND revoked_at IS NULL`)
        .run(input.now, input.reason, input.scope.grantId).changes;
    case "all":
      return db.prepare(`${set} WHERE revoked_at IS NULL`).run(input.now, input.reason).changes;
  }
}

/** One open stream, as it is recorded while a client holds it. */
export interface EventStreamRecord {
  id: string;
  grantId: string;
  ticketId: string | null;
  watchId: string | null;
  agent: HostWatchAgent | null;
}

export function openEventStream(db: Db, input: EventStreamRecord & { now: number }): void {
  db.prepare(
    `INSERT INTO mcp_event_streams
       (id, access_grant_id, ticket_id, watch_id, host_issuer, host_person, host_agent, opened_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.grantId,
    input.ticketId,
    input.watchId,
    ...hostWatchAgentColumns(input.agent),
    input.now,
  );
}

export function closeEventStream(db: Db, input: { id: string; now: number }): void {
  db.prepare("UPDATE mcp_event_streams SET closed_at = ? WHERE id = ? AND closed_at IS NULL").run(
    input.now,
    input.id,
  );
}

/**
 * Close every stream still recorded open. A gateway that starts runs it: no
 * stream outlives the process that served it.
 */
export function closeAllEventStreams(db: Db, now: number): number {
  return db.prepare("UPDATE mcp_event_streams SET closed_at = ? WHERE closed_at IS NULL").run(now)
    .changes;
}

/** Firings a stream wrote out: each counts as delivered, the first time. */
export function recordStreamDeliveries(
  db: Db,
  input: { firingIds: readonly string[]; now: number },
): void {
  db.transaction(() => {
    for (const firingId of input.firingIds.slice(0, 100)) {
      recordFiringDelivered(db, firingId, input.now);
    }
  })();
}

/**
 * Who polls for firings: a keeper with the connection's sign-in, or one
 * delivery ticket for its watch. One row per poller holds when it last polled.
 */
export interface EventPoller {
  grantId: string;
  agent: HostWatchAgent | null;
  /** Set for a ticket's poll: the ticket and its watch. */
  ticket: { id: string; watchId: string } | null;
  /**
   * The one watch a sign-in poll asked about; absent or null when it asked
   * about every watch the keeper keeps. A ticket's poll is for its own watch.
   */
  watchId?: string | null;
}

/** The watch a poll counts for, or null for every watch of its keeper. */
function polledWatchId(poller: EventPoller): string | null {
  return poller.ticket?.watchId ?? poller.watchId ?? null;
}

/**
 * How stale a poller's recorded time may get before a poll writes it again.
 * A poll whose time is fresher and that returned no new firing writes nothing.
 */
export const POLL_RECORD_INTERVAL_MS = 5 * 60_000;

function pollerId(poller: EventPoller): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        poller.grantId,
        poller.ticket?.id ?? null,
        polledWatchId(poller),
        ...hostWatchAgentColumns(poller.agent),
      ]),
      "utf8",
    )
    .digest("hex");
  return `mcppl_${digest.slice(0, 32)}`;
}

/**
 * When a poller last polled, as recorded; null for one that never has. A
 * reader, which a poll asks before it decides whether to write.
 */
export function eventPollerLastPolledAt(db: Db, poller: EventPoller): number | null {
  return (
    db
      .prepare<[string], { last_polled_at: number }>(
        "SELECT last_polled_at FROM mcp_event_polls WHERE id = ?",
      )
      .get(pollerId(poller))?.last_polled_at ?? null
  );
}

/**
 * Record a poll: when the poller polled, and the firings it returned, each
 * delivered the first time. One short writer op per poll that needs it.
 */
export function recordEventPoll(
  db: Db,
  input: { poller: EventPoller; firingIds: readonly string[]; now: number },
): void {
  const { poller } = input;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO mcp_event_polls
         (id, access_grant_id, ticket_id, watch_id, host_issuer, host_person, host_agent, last_polled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_polled_at = MAX(last_polled_at, excluded.last_polled_at)`,
    ).run(
      pollerId(poller),
      poller.grantId,
      poller.ticket?.id ?? null,
      polledWatchId(poller),
      ...hostWatchAgentColumns(poller.agent),
      input.now,
    );
    for (const firingId of input.firingIds.slice(0, 100)) {
      recordFiringDelivered(db, firingId, input.now);
    }
  })();
}

/** A ticket as the endpoint reads it at use. */
export interface EventTicket {
  id: string;
  grantId: string;
  principalId: string;
  watchId: string;
  agent: HostWatchAgent | null;
  revoked: boolean;
}

interface TicketRow {
  id: string;
  access_grant_id: string;
  principal_id: string;
  watch_id: string;
  host_issuer: string | null;
  host_person: string | null;
  host_agent: string | null;
  revoked_at: number | null;
}

const TICKET_SELECT = `
  SELECT t.id, t.access_grant_id, g.principal_id, t.watch_id,
         t.host_issuer, t.host_person, t.host_agent, t.revoked_at
    FROM mcp_event_tickets t
    JOIN access_grants g ON g.id = t.access_grant_id`;

/** The ticket a bearer names, revoked or not; null for one nobody issued. */
export function findEventTicket(db: Db, token: string): EventTicket | null {
  if (!isTicketToken(token)) return null;
  const row = db
    .prepare<[string], TicketRow>(`${TICKET_SELECT} WHERE t.token_hash = ?`)
    .get(hashTicket(token));
  return row ? ticketOf(row) : null;
}

/** A ticket by its id, revoked or not; null for one that is not stored. */
export function eventTicketById(db: Db, ticketId: string): EventTicket | null {
  const row = db.prepare<[string], TicketRow>(`${TICKET_SELECT} WHERE t.id = ?`).get(ticketId);
  return row ? ticketOf(row) : null;
}

function ticketOf(row: TicketRow): EventTicket {
  return {
    id: row.id,
    grantId: row.access_grant_id,
    principalId: row.principal_id,
    watchId: row.watch_id,
    agent: hostWatchAgentOfColumns(row),
    revoked: row.revoked_at !== null,
  };
}

/** Whether a ticket is still unrevoked. */
export function eventTicketUnrevoked(db: Db, ticketId: string): boolean {
  return (
    db
      .prepare<[string], { present: number }>(
        "SELECT 1 AS present FROM mcp_event_tickets WHERE id = ? AND revoked_at IS NULL",
      )
      .get(ticketId) !== undefined
  );
}

/** A watch that holds live tickets, and the keeper they were issued to. */
export interface TicketHolder {
  watchId: string;
  grantId: string;
  agent: HostWatchAgent | null;
}

/**
 * Every watch that holds a live ticket, with its keeper: what the reconcile
 * pass checks for tickets whose watch has ended. A watch holds at most
 * {@link MAX_TICKETS_PER_WATCH} live tickets, so this is bounded by the
 * number of watches.
 */
export function liveTicketHolders(db: Db): TicketHolder[] {
  return db
    .prepare<
      [],
      {
        watch_id: string;
        access_grant_id: string;
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
      }
    >(
      `SELECT DISTINCT watch_id, access_grant_id, host_issuer, host_person, host_agent
         FROM mcp_event_tickets WHERE revoked_at IS NULL`,
    )
    .all()
    .map((row) => ({
      watchId: row.watch_id,
      grantId: row.access_grant_id,
      agent: hostWatchAgentOfColumns(row),
    }));
}
