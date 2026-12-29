// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { audit } from "./store-mutation-helpers.js";
import { keeperStoppedPolling, recordStoppedPollingTold } from "./store-stopped-polling.js";
import type { Db } from "../data/types.js";

/**
 * What became of a watch firing on its way to an agent, and the follow-up
 * that tells the owner about one nobody handled.
 *
 * A firing is `sending` until a receiver accepts it (`delivered_at`) or every
 * try fails (`gave_up_at`); it is `handled` once an agent got an answer about
 * it from Omnesis (`handled_at`). A firing nobody handled within
 * {@link UNHANDLED_AFTER_MS}, one that went nowhere, one Omnesis gave up
 * delivering, and one that waited on a closed push stream for
 * {@link STREAM_CLOSED_AFTER_MS} while its keeper does not poll are each taken
 * off the follow-up worklist once (`followed_up_at`). The owner is told about
 * each, except an unhandled one whose keeper polls and all but the first since
 * a keeper that used to poll stopped, and it is recorded as told
 * (`owner_told_at`, with an audit event) only once the notification was sent.
 *
 * The writers run on the writer and touch one firing, or a bounded batch. Each
 * change is written to the watch's audit trail as it happens.
 */

/** How long after firing an agent has to ask about it before the owner is told. */
export const UNHANDLED_AFTER_MS = 30 * 60_000;

/**
 * How long a firing waits undelivered for its push stream to open before the
 * owner is told: the app that reads the stream (a closed Claude Code session,
 * say) is away.
 */
export const STREAM_CLOSED_AFTER_MS = 10 * 60_000;

/**
 * How long a poll keeps a keeper's watches routed to its polls. A keeper that
 * polled within this window is expected to poll again, so its firings wait in
 * the log for it instead of going straight to the owner.
 */
export const POLL_ROUTE_WINDOW_MS = 24 * 60 * 60_000;

export type FiringDeliveryRoute = "webhook" | "plugin" | "none";

/**
 * Where a firing went, and when Omnesis sent it there. Written in the firing's
 * own transaction. The time is the gateway's clock, not the firing's event
 * time, which can be long past for data that synced late.
 */
export function stampFiringRoute(
  db: Db,
  firingId: string,
  route: FiringDeliveryRoute,
  routedAt: number,
): void {
  db.prepare(
    `UPDATE subscription_firings SET delivery_route = ?, routed_at = ?
      WHERE id = ? AND delivery_route IS NULL`,
  ).run(route, routedAt, firingId);
}

/** A receiver accepted the firing. The first acceptance counts. */
export function recordFiringDelivered(db: Db, firingId: string, now: number): void {
  const changed = db
    .prepare(
      "UPDATE subscription_firings SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL",
    )
    .run(now, firingId).changes;
  if (changed > 0) auditFiring(db, firingId, "firing_delivered", "Firing delivered", now);
}

/** Every try to deliver the firing failed, and none succeeded first. */
export function recordFiringGaveUp(db: Db, firingId: string, now: number): void {
  const changed = db
    .prepare(
      `UPDATE subscription_firings SET gave_up_at = ?
        WHERE id = ? AND gave_up_at IS NULL AND delivered_at IS NULL`,
    )
    .run(now, firingId).changes;
  if (changed > 0) {
    auditFiring(db, firingId, "firing_gave_up", "Gave up delivering the firing", now);
  }
}

/** An agent got an answer about the firing from Omnesis. The first answer counts. */
export function recordFiringHandled(db: Db, firingId: string, now: number): void {
  const changed = db
    .prepare("UPDATE subscription_firings SET handled_at = ? WHERE id = ? AND handled_at IS NULL")
    .run(now, firingId).changes;
  if (changed > 0) {
    auditFiring(db, firingId, "firing_handled", "An agent asked about the firing", now);
  }
}

function auditFiring(
  db: Db,
  firingId: string,
  eventType: string,
  title: string,
  now: number,
  payload?: Record<string, unknown>,
): void {
  const firing = db
    .prepare<[string], { subscription_id: string; revision: number }>(
      "SELECT subscription_id, revision FROM subscription_firings WHERE id = ?",
    )
    .get(firingId);
  if (!firing) return;
  audit(db, {
    subscriptionId: firing.subscription_id,
    revision: firing.revision,
    eventType,
    title,
    firingId,
    createdAt: now,
    ...(payload ? { payload } : {}),
  });
}

/**
 * One MCP event's webhook message settled. The firing is delivered when any
 * receiver accepted it, and given up on once every message for it is
 * settled without one doing so.
 */
export function recordConnectionEventSettled(
  db: Db,
  input: { eventSequence: number; delivered: boolean; now: number },
): void {
  const firing = db
    .prepare<[number], { firing_id: string }>("SELECT firing_id FROM mcp_events WHERE sequence = ?")
    .get(input.eventSequence);
  if (!firing) return;
  if (input.delivered) {
    recordFiringDelivered(db, firing.firing_id, input.now);
    return;
  }
  const open = db
    .prepare<[number], { open: number }>(
      `SELECT COUNT(*) AS open FROM mcp_event_deliveries
        WHERE event_sequence = ? AND kind = 'event'
          AND status IN ('pending', 'claimed', 'delivered')`,
    )
    .get(input.eventSequence)?.open;
  if (open === 0) recordFiringGaveUp(db, firing.firing_id, input.now);
}

/**
 * Whether firing `f`, with its log event `ev` and subscription `s`, is one its
 * keeper collects by polling: the keeper polled for the watch's firings within
 * {@link POLL_ROUTE_WINDOW_MS} before the firing was routed, or since. Measured
 * from the routing, not from now, so a keeper that checks once a day is not
 * taken for one that is away.
 */
const KEEPER_POLLS = `EXISTS (
  SELECT 1 FROM mcp_event_polls p
   WHERE p.access_grant_id = ev.access_grant_id
     AND (p.watch_id IS NULL OR p.watch_id = ev.watch_id)
     AND p.host_issuer IS s.host_issuer AND p.host_person IS s.host_person
     AND p.host_agent IS s.host_agent
     AND p.last_polled_at > f.routed_at - ${POLL_ROUTE_WINDOW_MS}
     AND (p.ticket_id IS NULL OR EXISTS (
       SELECT 1 FROM mcp_event_tickets t
        WHERE t.id = p.ticket_id AND t.revoked_at IS NULL)))`;

/**
 * Why the owner is told about a firing. `polling_stopped` is about the app
 * rather than the firing: it used to check for firings and no longer does.
 */
export type FiringFollowUpReason =
  "no_route" | "gave_up" | "unhandled" | "session_closed" | "polling_stopped";

export interface FiringFollowUp {
  firingId: string;
  subscriptionId: string;
  revision: number;
  /** The runtime's identity for the firing, from which its deep link is built. */
  indexEventKey: string;
  reason: FiringFollowUpReason;
  firedAt: number;
  /** The connection to name; set for `polling_stopped` only. */
  grantId?: string;
}

/**
 * Take the firings the owner must now hear about, and mark each followed up
 * in the same transaction, so a firing is brought to the owner at most once
 * however the sweep is interrupted. A firing withdrawn before it was handled
 * (its evidence deleted) is closed without a word.
 *
 * A firing routed to the keeper's log inbox that nobody has received is taken
 * once no stream that receives it has been open for `streamClosedMs`
 * ({@link STREAM_CLOSED_AFTER_MS} unless a test names less): one opened
 * since, or one closed less than that long ago, keeps it waiting. A keeper
 * that polls for the watch's firings ({@link POLL_ROUTE_WINDOW_MS}) is not
 * away either: its firing waits for the next poll, however long that takes,
 * and is closed without a word after {@link UNHANDLED_AFTER_MS}. Only the
 * follow-up closes; the keeper's polls still return the firing.
 *
 * A keeper that polled once and has stopped is brought to the owner as
 * `polling_stopped`, once: its later firings are closed without a word until
 * it polls again.
 */
export function claimFiringFollowUps(
  db: Db,
  input: { now: number; limit: number; streamClosedMs?: number },
): FiringFollowUp[] {
  return db.transaction((): FiringFollowUp[] => {
    const closedCutoff = input.now - (input.streamClosedMs ?? STREAM_CLOSED_AFTER_MS);
    // Streams are recorded per keeper: the subscription's keeper columns name
    // the agent whose streams receive the firing.
    const waiting = db
      .prepare<
        [number, number, number],
        {
          id: string;
          subscription_id: string;
          revision: number;
          index_event_key: string;
          fired_at: number;
        }
      >(
        `SELECT f.id, f.subscription_id, f.revision, f.index_event_key, f.fired_at
           FROM subscription_firings f
           JOIN mcp_events ev ON ev.firing_id = f.id
           JOIN subscriptions s ON s.id = f.subscription_id
          WHERE f.delivery_route = 'plugin' AND f.status <> 'blocked'
            AND f.delivered_at IS NULL AND f.handled_at IS NULL
            AND f.followed_up_at IS NULL AND f.routed_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM mcp_event_streams st
               WHERE st.access_grant_id = ev.access_grant_id
                 AND (st.watch_id IS NULL OR st.watch_id = ev.watch_id)
                 AND st.host_issuer IS s.host_issuer AND st.host_person IS s.host_person
                 AND st.host_agent IS s.host_agent
                 AND (st.closed_at IS NULL OR st.closed_at > ?))
            AND NOT ${KEEPER_POLLS}
          ORDER BY f.routed_at, f.id
          LIMIT ?`,
      )
      .all(closedCutoff, closedCutoff, input.limit);
    const rows = db
      .prepare<
        [number, number],
        {
          id: string;
          subscription_id: string;
          revision: number;
          index_event_key: string;
          status: string;
          delivery_route: FiringDeliveryRoute | null;
          gave_up_at: number | null;
          fired_at: number;
          polled: 0 | 1;
        }
      >(
        `SELECT f.id, f.subscription_id, f.revision, f.index_event_key, f.status,
                f.delivery_route, f.gave_up_at, f.fired_at,
                f.delivery_route IS 'plugin' AND EXISTS (
                  SELECT 1 FROM mcp_events ev JOIN subscriptions s ON s.id = f.subscription_id
                   WHERE ev.firing_id = f.id AND ${KEEPER_POLLS}) AS polled
           FROM subscription_firings f
          WHERE f.handled_at IS NULL AND f.followed_up_at IS NULL
            AND (f.status IN ('blocked', 'failed') OR f.delivery_route = 'none'
                 OR f.gave_up_at IS NOT NULL OR f.routed_at <= ?)
          ORDER BY f.routed_at, f.id
          LIMIT ?`,
      )
      .all(input.now - UNHANDLED_AFTER_MS, input.limit);
    const close = db.prepare("UPDATE subscription_firings SET followed_up_at = ? WHERE id = ?");
    const followUps: FiringFollowUp[] = [];
    const stopped = new Set<string>();
    const push = (followUp: FiringFollowUp): void => {
      const { reason, firingId } = followUp;
      const quiet =
        reason === "no_route" || reason === "session_closed"
          ? keeperStoppedPolling(db, firingId, POLL_ROUTE_WINDOW_MS)
          : null;
      if (!quiet) {
        followUps.push(followUp);
        return;
      }
      if (quiet.told || stopped.has(quiet.keeper)) return;
      stopped.add(quiet.keeper);
      followUps.push({ ...followUp, reason: "polling_stopped", grantId: quiet.grantId });
    };
    for (const row of waiting) {
      close.run(input.now, row.id);
      push({
        firingId: row.id,
        subscriptionId: row.subscription_id,
        revision: row.revision,
        indexEventKey: row.index_event_key,
        reason: "session_closed",
        firedAt: row.fired_at,
      });
    }
    for (const row of rows) {
      if (waiting.some((taken) => taken.id === row.id)) continue;
      close.run(input.now, row.id);
      if (row.status === "blocked") continue;
      const reason: FiringFollowUpReason =
        row.delivery_route === "none"
          ? "no_route"
          : row.gave_up_at !== null || row.status === "failed"
            ? "gave_up"
            : "unhandled";
      if (reason === "unhandled" && row.polled) continue;
      push({
        firingId: row.id,
        subscriptionId: row.subscription_id,
        revision: row.revision,
        indexEventKey: row.index_event_key,
        reason,
        firedAt: row.fired_at,
      });
    }
    return followUps;
  })();
}

/**
 * The owner's notification about a firing was sent. Recorded after the send,
 * so the trail never says the owner was told when they were not.
 */
export function recordFiringOwnerTold(
  db: Db,
  input: { firingId: string; reason: FiringFollowUpReason; now: number },
): void {
  const changed = db
    .prepare(
      "UPDATE subscription_firings SET owner_told_at = ? WHERE id = ? AND owner_told_at IS NULL",
    )
    .run(input.now, input.firingId).changes;
  if (changed > 0) {
    auditFiring(
      db,
      input.firingId,
      "firing_followed_up",
      "Told the owner about the firing",
      input.now,
      { reason: input.reason },
    );
    if (input.reason === "polling_stopped") {
      recordStoppedPollingTold(db, input.firingId, input.now);
    }
  }
}

/**
 * A firing's delivery as the owner reads it. `untracked` is a firing from
 * before delivery was recorded.
 */
export type FiringDeliveryState =
  "sending" | "delivered" | "handled" | "gave_up" | "no_route" | "untracked";

export function firingDeliveryState(row: {
  delivery_route: FiringDeliveryRoute | null;
  delivered_at: number | null;
  handled_at: number | null;
  gave_up_at: number | null;
}): FiringDeliveryState {
  if (row.handled_at !== null) return "handled";
  if (row.delivery_route === null) return "untracked";
  if (row.delivery_route === "none") return "no_route";
  if (row.gave_up_at !== null) return "gave_up";
  if (row.delivered_at !== null) return "delivered";
  return "sending";
}

/** One firing of a connection's watch and what became of it, for the owner. */
export interface FiringDeliveryView {
  /** The firing's record, which its page is addressed by. */
  firingId: string;
  subscriptionId: string;
  firedAt: number;
  state: FiringDeliveryState;
  deliveredAt: number | null;
  handledAt: number | null;
  gaveUpAt: number | null;
  /** When the owner was told nobody handled it, if they were. */
  ownerToldAt: number | null;
  /** The watch firing's own key, which the watch's firing ledger is matched by. */
  indexEventKey?: string;
}

/** A connection watch's most recent firings, newest first, through its event log. */
export function recentConnectionFiringDeliveries(
  db: Db,
  input: { grantId: string; watchId: string; limit: number },
): FiringDeliveryView[] {
  return db
    .prepare<
      [string, string, number],
      {
        id: string;
        subscription_id: string;
        index_event_key: string;
        fired_at: number;
        delivery_route: FiringDeliveryRoute | null;
        delivered_at: number | null;
        handled_at: number | null;
        gave_up_at: number | null;
        owner_told_at: number | null;
      }
    >(
      `SELECT f.id, f.subscription_id, f.index_event_key, f.fired_at, f.delivery_route, f.delivered_at,
              f.handled_at, f.gave_up_at, f.owner_told_at
         FROM mcp_events ev
         JOIN subscription_firings f ON f.id = ev.firing_id
        WHERE ev.access_grant_id = ? AND ev.watch_id = ?
        -- Newest sent first: the log's order, not the events' own times, which
        -- can be long past for data that synced late.
        ORDER BY ev.sequence DESC
        LIMIT ?`,
    )
    .all(input.grantId, input.watchId, input.limit)
    .map((row) => ({
      firingId: row.id,
      subscriptionId: row.subscription_id,
      firedAt: row.fired_at,
      state: firingDeliveryState(row),
      deliveredAt: row.delivered_at,
      handledAt: row.handled_at,
      gaveUpAt: row.gave_up_at,
      ownerToldAt: row.owner_told_at,
      indexEventKey: row.index_event_key,
    }));
}

/**
 * One connection firing's delivery as the owner reads it on the firing's own
 * page: the same state the watch page lists, the route it took, and whether
 * the app that receives it is connected. `deliveredAt` is when the app
 * received it — a push stream wrote it to a session that was connected, or a
 * webhook acknowledged it — and `handledAt` when the agent asked Omnesis
 * about it.
 */
export interface ConnectionFiringDelivery extends Omit<
  FiringDeliveryView,
  "subscriptionId" | "indexEventKey"
> {
  route: FiringDeliveryRoute;
  routedAt: number | null;
  /** The connection the watch belongs to. */
  grantId: string | null;
  /** For a push stream: whether a session that receives the watch is connected now. */
  streamOpen: boolean | null;
  /**
   * For a push stream: when a session that receives the watch was last
   * connected — now, while one is open. Null when none connected in the last
   * week, which is as long as closed sessions are remembered.
   */
  lastConnectedAt: number | null;
}

/**
 * A firing's delivery to a connection, or null for a firing no connection's
 * route took. `watchId` is the watch that fired, which the stream sessions
 * that receive it are matched by.
 */
export function connectionFiringDelivery(
  db: Db,
  input: { firingId: string; watchId: string | null; now: number },
): ConnectionFiringDelivery | null {
  const { firingId, watchId, now } = input;
  const row = db
    .prepare<
      [string],
      {
        id: string;
        fired_at: number;
        delivery_route: FiringDeliveryRoute | null;
        routed_at: number | null;
        delivered_at: number | null;
        handled_at: number | null;
        gave_up_at: number | null;
        owner_told_at: number | null;
        grant_id: string | null;
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
      }
    >(
      `SELECT f.id, f.fired_at, f.delivery_route, f.routed_at, f.delivered_at, f.handled_at,
              f.gave_up_at, f.owner_told_at, s.access_grant_id AS grant_id, s.host_issuer, s.host_person, s.host_agent
         FROM subscription_firings f
         JOIN subscriptions s ON s.id = f.subscription_id
        WHERE f.id = ?`,
    )
    .get(firingId);
  if (!row || row.delivery_route === null) return null;
  let streamOpen: boolean | null = null;
  let lastConnectedAt: number | null = null;
  if (row.delivery_route === "plugin" && row.grant_id !== null && watchId !== null) {
    ({ streamOpen, lastConnectedAt } = watchStreamPresence(db, {
      grantId: row.grant_id,
      watchId,
      host: [row.host_issuer, row.host_person, row.host_agent],
      now,
    }));
  }
  return {
    firingId: row.id,
    firedAt: row.fired_at,
    state: firingDeliveryState(row),
    deliveredAt: row.delivered_at,
    handledAt: row.handled_at,
    gaveUpAt: row.gave_up_at,
    ownerToldAt: row.owner_told_at,
    route: row.delivery_route,
    routedAt: row.routed_at,
    grantId: row.grant_id,
    streamOpen,
    lastConnectedAt,
  };
}

/**
 * Whether a push-stream session that receives a watch is connected now, and
 * when one last was: now while one is open, else when the last one closed,
 * or null when none connected in the last week, which is as long as closed
 * sessions are remembered. `host` names the agent host's agent that keeps
 * the watch, all null for a connection's own.
 */
export function watchStreamPresence(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    host: [string | null, string | null, string | null];
    now: number;
  },
): { streamOpen: boolean; lastConnectedAt: number | null } {
  const seen = db
    .prepare<
      [string, string, string | null, string | null, string | null],
      { open: number | null; closed: number | null }
    >(
      `SELECT MAX(st.closed_at IS NULL) AS open, MAX(st.closed_at) AS closed
         FROM mcp_event_streams st
        WHERE st.access_grant_id = ? AND (st.watch_id IS NULL OR st.watch_id = ?)
          AND st.host_issuer IS ? AND st.host_person IS ? AND st.host_agent IS ?`,
    )
    .get(input.grantId, input.watchId, ...input.host);
  const streamOpen = seen?.open === 1;
  return { streamOpen, lastConnectedAt: streamOpen ? input.now : (seen?.closed ?? null) };
}
