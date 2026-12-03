// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { audit } from "./store-mutation-helpers.js";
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
 * {@link STREAM_CLOSED_AFTER_MS} are each taken off the follow-up worklist once
 * (`followed_up_at`), and recorded as told (`owner_told_at`, with an audit
 * event) only once the owner's notification was sent.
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

/** Why the owner is told about a firing. */
export type FiringFollowUpReason = "no_route" | "gave_up" | "unhandled" | "session_closed";

export interface FiringFollowUp {
  firingId: string;
  subscriptionId: string;
  revision: number;
  /** The runtime's identity for the firing, from which its deep link is built. */
  indexEventKey: string;
  reason: FiringFollowUpReason;
  firedAt: number;
}

/**
 * Take the firings the owner must now hear about, and mark each followed up
 * in the same transaction, so a firing is brought to the owner at most once
 * however the sweep is interrupted. A firing withdrawn before it was handled
 * (its evidence deleted) is closed without a word.
 *
 * A firing routed to a push stream that nobody has received is taken once no
 * stream that receives it has been open for `streamClosedMs`
 * ({@link STREAM_CLOSED_AFTER_MS} unless a test names less): one opened
 * since, or one closed less than that long ago, keeps it waiting.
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
        }
      >(
        `SELECT id, subscription_id, revision, index_event_key, status, delivery_route, gave_up_at, fired_at
           FROM subscription_firings
          WHERE handled_at IS NULL AND followed_up_at IS NULL
            AND (status IN ('blocked', 'failed') OR delivery_route = 'none'
                 OR gave_up_at IS NOT NULL OR routed_at <= ?)
          ORDER BY routed_at, id
          LIMIT ?`,
      )
      .all(input.now - UNHANDLED_AFTER_MS, input.limit);
    const close = db.prepare("UPDATE subscription_firings SET followed_up_at = ? WHERE id = ?");
    const followUps: FiringFollowUp[] = [];
    for (const row of waiting) {
      close.run(input.now, row.id);
      followUps.push({
        firingId: row.id,
        subscriptionId: row.subscription_id,
        revision: row.revision,
        indexEventKey: row.index_event_key,
        reason: "session_closed",
        firedAt: row.fired_at,
      });
    }
    for (const row of rows) {
      if (followUps.some((taken) => taken.firingId === row.id)) continue;
      close.run(input.now, row.id);
      if (row.status === "blocked") continue;
      const reason: FiringFollowUpReason =
        row.delivery_route === "none"
          ? "no_route"
          : row.gave_up_at !== null || row.status === "failed"
            ? "gave_up"
            : "unhandled";
      followUps.push({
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
        fired_at: number;
        delivery_route: FiringDeliveryRoute | null;
        delivered_at: number | null;
        handled_at: number | null;
        gave_up_at: number | null;
        owner_told_at: number | null;
      }
    >(
      `SELECT f.id, f.subscription_id, f.fired_at, f.delivery_route, f.delivered_at,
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
    }));
}
