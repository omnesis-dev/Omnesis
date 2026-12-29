// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "../data/types.js";

/**
 * Whether the keeper of a firing's watch is an app that checked for firings
 * itself and has stopped.
 *
 * The question is asked of the keeper, not of one watch: an app that stopped
 * checking stopped for all its watches, and the owner is told about the app
 * once, until it checks again. `mcp_event_polls` holds both sides of that:
 * when the keeper last polled, and when the owner was last told it had
 * stopped. A poll after the telling starts over.
 */

/** Poll rows `p` of the keeper of subscription `s`, through its connection's event `ev`. */
const KEEPER_ROWS = `p.access_grant_id = ev.access_grant_id
     AND p.host_issuer IS s.host_issuer AND p.host_person IS s.host_person
     AND p.host_agent IS s.host_agent
     AND (p.ticket_id IS NULL OR EXISTS (
       SELECT 1 FROM mcp_event_tickets t
        WHERE t.id = p.ticket_id AND t.revoked_at IS NULL))`;

export interface StoppedPolling {
  grantId: string;
  /** The keeper, for telling apart the agents of one connection. */
  keeper: string;
  /** Whether the owner already heard that it stopped, since its last poll. */
  told: boolean;
}

/**
 * The keeper of this firing's watch, when it polled once but not within
 * `windowMs` before the firing was routed, or since. Null for a keeper that
 * never polled, one that still does, and one that has held a push stream open
 * since its last poll: that one does not depend on polling.
 */
export function keeperStoppedPolling(
  db: Db,
  firingId: string,
  windowMs: number,
): StoppedPolling | null {
  const row = db
    .prepare<
      [string],
      {
        grant_id: string;
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
        routed_at: number | null;
        polled_at: number | null;
        told_at: number | null;
        streamed_at: number | null;
      }
    >(
      `SELECT ev.access_grant_id AS grant_id, s.host_issuer, s.host_person, s.host_agent, f.routed_at,
              (SELECT MAX(p.last_polled_at) FROM mcp_event_polls p WHERE ${KEEPER_ROWS}) AS polled_at,
              (SELECT MAX(p.stopped_told_at) FROM mcp_event_polls p WHERE ${KEEPER_ROWS}) AS told_at,
              (SELECT MAX(COALESCE(st.closed_at, ${Number.MAX_SAFE_INTEGER})) FROM mcp_event_streams st
                WHERE st.access_grant_id = ev.access_grant_id
                  AND st.host_issuer IS s.host_issuer AND st.host_person IS s.host_person
                  AND st.host_agent IS s.host_agent) AS streamed_at
         FROM subscription_firings f
         JOIN mcp_events ev ON ev.firing_id = f.id
         JOIN subscriptions s ON s.id = f.subscription_id
        WHERE f.id = ?`,
    )
    .get(firingId);
  if (!row || row.polled_at === null || row.routed_at === null) return null;
  if (row.polled_at > row.routed_at - windowMs) return null;
  if (row.streamed_at !== null && row.streamed_at > row.polled_at) return null;
  return {
    grantId: row.grant_id,
    keeper: JSON.stringify([row.grant_id, row.host_issuer, row.host_person, row.host_agent]),
    told: row.told_at !== null && row.told_at > row.polled_at,
  };
}

/** The owner was told that the keeper of this firing's watch stopped polling. */
export function recordStoppedPollingTold(db: Db, firingId: string, now: number): void {
  db.prepare(
    `UPDATE mcp_event_polls SET stopped_told_at = ?
      WHERE id IN (
        SELECT p.id FROM subscription_firings f
          JOIN mcp_events ev ON ev.firing_id = f.id
          JOIN subscriptions s ON s.id = f.subscription_id
          JOIN mcp_event_polls p ON ${KEEPER_ROWS}
         WHERE f.id = ?)`,
  ).run(now, firingId);
}

/**
 * Drop the poll rows not polled since `before`, except each keeper's latest
 * while its connection stands: that row is how the owner is told once, and not
 * at every firing, about an app that stopped checking however long ago.
 */
export function pruneEventPolls(db: Db, input: { before: number; limit: number }): number {
  return db
    .prepare(
      `DELETE FROM mcp_event_polls WHERE id IN (
         SELECT p.id FROM mcp_event_polls p
          WHERE p.last_polled_at < ?
            AND (EXISTS (SELECT 1 FROM access_grants g
                          WHERE g.id = p.access_grant_id AND g.revoked_at IS NOT NULL)
                 OR (p.ticket_id IS NOT NULL AND NOT EXISTS (
                       SELECT 1 FROM mcp_event_tickets t
                        WHERE t.id = p.ticket_id AND t.revoked_at IS NULL))
                 OR EXISTS (
                      SELECT 1 FROM mcp_event_polls newer
                       WHERE newer.access_grant_id = p.access_grant_id
                         AND newer.host_issuer IS p.host_issuer
                         AND newer.host_person IS p.host_person
                         AND newer.host_agent IS p.host_agent
                         AND (newer.ticket_id IS NULL OR EXISTS (
                               SELECT 1 FROM mcp_event_tickets t
                                WHERE t.id = newer.ticket_id AND t.revoked_at IS NULL))
                         AND (newer.last_polled_at > p.last_polled_at
                              OR (newer.last_polled_at = p.last_polled_at AND newer.id > p.id))))
          LIMIT ?)`,
    )
    .run(input.before, input.limit).changes;
}
