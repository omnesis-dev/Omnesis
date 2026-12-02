// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a connected app may still own watches.
 *
 * A connection is an MCP client holding an access grant, with no paired
 * device. It may keep watches while its grant and the principal behind it are
 * live and the grant's Answer rule has watches on: the event a firing
 * produces says only that the watch fired, and the connection learns what it
 * saw by asking Answer about the firing.
 *
 * Two questions, and they decide different things. Whether the grant itself is
 * live — not revoked, not expired, its principal not revoked — decides whether
 * the connection exists at all: once it does not, what it held is retired. Whether
 * it may own watches *right now* also asks for Answer with watches on, and an
 * operator editing a level can turn watches off and on again; a connection
 * without them keeps its watches held and its firings refused until they
 * return.
 *
 * One SQL spelling for each, for every reader and writer that asks, so the
 * firing path, the revocation sweep and the service cannot disagree. Every use
 * is a fresh check at the moment it matters — access is revoked in the access
 * store, which tells nobody, so nothing here caches the answer.
 */

import type { Db } from "../data/types.js";

/**
 * The condition that the access grant named by `grantColumn` and its principal
 * are live at the instant bound to the one `?` parameter it contains.
 */
export function connectionGrantLiveSql(grantColumn: string): string {
  return `EXISTS (
    SELECT 1 FROM access_grants cg
      JOIN access_principals cp ON cp.id = cg.principal_id
     WHERE cg.id = ${grantColumn}
       AND cg.revoked_at IS NULL
       AND (cg.expires_at IS NULL OR cg.expires_at > ?)
       AND cp.revoked_at IS NULL
  )`;
}

/**
 * The condition that the access grant named by `grantColumn` may own watches
 * at the instant bound to the one `?` parameter it contains: it is live, and
 * its Answer rule has watches on.
 */
export function connectionWatchAuthoritySql(grantColumn: string): string {
  return `EXISTS (
    SELECT 1 FROM access_grants cg
      JOIN access_principals cp ON cp.id = cg.principal_id
     WHERE cg.id = ${grantColumn}
       AND cg.revoked_at IS NULL
       AND (cg.expires_at IS NULL OR cg.expires_at > ?)
       AND cp.revoked_at IS NULL
       AND EXISTS (SELECT 1 FROM access_grant_capabilities ca
                    WHERE ca.grant_id = cg.id AND ca.capability = 'answer'
                      AND ca.watches <> 'off')
  )`;
}

/** A connection that may own watches right now. */
export interface WatchConnection {
  readonly grantId: string;
  readonly principalId: string;
  /** The grant's display name, for an operator reading an approval. */
  readonly name: string;
}

/** The connection behind `grantId` when it may own watches at `now`, else null. */
export function liveWatchConnection(db: Db, grantId: string, now: number): WatchConnection | null {
  const row = db
    .prepare<[string, number], { id: string; principal_id: string; name: string }>(
      `SELECT g.id, g.principal_id, g.name FROM access_grants g
        WHERE g.id = ? AND ${connectionWatchAuthoritySql("g.id")}`,
    )
    .get(grantId, now);
  return row ? { grantId: row.id, principalId: row.principal_id, name: row.name } : null;
}

/**
 * Whether the grant behind `grantId` and its principal are live at `now`,
 * whatever its rules grant. False once the connection is gone for good.
 */
export function connectionGrantLive(db: Db, grantId: string, now: number): boolean {
  // The grant id fills the column slot, so it is bound before the instant.
  return (
    db
      .prepare<[string, number], { live: number }>(
        `SELECT 1 AS live WHERE ${connectionGrantLiveSql("?")}`,
      )
      .get(grantId, now) !== undefined
  );
}

/**
 * Who approves the connection's watches, as its Answer rule says: `policy`
 * lets the privacy policy decide each one, `ask` brings every one to the
 * owner. Null when the grant has no Answer rule with watches on.
 */
export function connectionWatchApproval(db: Db, grantId: string): "policy" | "ask" | null {
  const row = db
    .prepare<[string], { watches: string }>(
      `SELECT watches FROM access_grant_capabilities
        WHERE grant_id = ? AND capability = 'answer'`,
    )
    .get(grantId);
  return row?.watches === "policy" || row?.watches === "ask" ? row.watches : null;
}
