// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { appendAudit } from "../../access/store-helpers.js";
import { cancelOpenWebhookDeliveries, SECRET_ROTATION_GRACE_MS } from "./store.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import type { Db } from "../../data/types.js";

/**
 * The hook the owner sets on a connection: an address the owner typed where
 * the connection's host receives watch firings, and the signing secret
 * Omnesis made for it.
 *
 * It is a row of `mcp_event_subscriptions` marked `registered_by = 'owner'`,
 * so the outbox that signs, sends, retries and suspends an app's webhooks
 * sends to it the same way, with the same Standard Webhooks signatures. It
 * receives every firing of the connection that no webhook of the watch's
 * keeper takes (see `connectionWatchReceivers`). It never lapses; the owner
 * removes it.
 *
 * The secret is stored in the gateway database like every webhook secret,
 * encrypted at rest with it, and handed out exactly once: when the hook is
 * made and when it is rotated. A rotated secret's predecessor keeps signing
 * beside it for {@link SECRET_ROTATION_GRACE_MS}, so a host can switch over
 * without a gap.
 */

/** The hook as the owner reads it. Never its secret. */
export interface ConnectionHook {
  id: string;
  url: string;
  host: string;
  createdAt: number;
  /** When its secret was last rotated, or null for the one it was made with. */
  secretRotatedAt: number | null;
  /** Whether the previous secret still signs beside the current one. */
  previousSecretSigning: boolean;
  /** Whether deliveries are suspended after a day of failures. Saving it again resumes them. */
  suspended: boolean;
  lastDeliveryAt: number | null;
  lastError: string | null;
}

export type SetConnectionHookResult =
  | {
      outcome: "saved";
      hook: ConnectionHook;
      /** The new signing secret, present only when one was made by this call. */
      secret?: string;
    }
  | { outcome: "not_found" };

interface HookRow {
  id: string;
  url: string;
  previous_secret: string | null;
  secret_rotated_at: number | null;
  suspended_at: number | null;
  active: number;
  last_delivery_at: number | null;
  last_error: string | null;
  created_at: number;
}

/** A new signing secret in the `whsec_` form Standard Webhooks receivers read. */
export function newConnectionHookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

function liveHookRow(db: Db, grantId: string): HookRow | undefined {
  return db
    .prepare<[string], HookRow>(
      `SELECT id, url, previous_secret, secret_rotated_at, suspended_at, active,
              last_delivery_at, last_error, created_at
         FROM mcp_event_subscriptions
        WHERE access_grant_id = ? AND registered_by = 'owner' AND watch_id IS NULL
          AND terminated_at IS NULL`,
    )
    .get(grantId);
}

function hookOfRow(row: HookRow, now: number): ConnectionHook {
  let host: string;
  try {
    host = new URL(row.url).host;
  } catch {
    host = "an unreadable address";
  }
  return {
    id: row.id,
    url: row.url,
    host,
    createdAt: row.created_at,
    secretRotatedAt: row.secret_rotated_at,
    previousSecretSigning:
      row.previous_secret !== null &&
      row.secret_rotated_at !== null &&
      row.secret_rotated_at > now - SECRET_ROTATION_GRACE_MS,
    suspended: row.suspended_at !== null || row.active === 0,
    lastDeliveryAt: row.last_delivery_at,
    lastError: row.last_error,
  };
}

/** The connection's live hook, or null when the owner set none. A read. */
export function getConnectionHook(db: Db, grantId: string, now: number): ConnectionHook | null {
  const row = liveHookRow(db, grantId);
  return row ? hookOfRow(row, now) : null;
}

/**
 * Save the connection's hook at `url`. A connection without one gets it with
 * `secret`, which the result hands back; one that has it keeps its secret,
 * moves to `url` and has suspended delivery resumed. With `rotate`, the hook
 * takes `secret` and its old secret keeps signing for the grace period.
 *
 * `not_found` when the grant is not a live connection's.
 */
export function setConnectionHook(
  db: Db,
  input: {
    grantId: string;
    url: string;
    secret: string;
    rotate: boolean;
    actorTokenId: string | null;
    now: number;
  },
): SetConnectionHookResult {
  return db.transaction((): SetConnectionHookResult => {
    const grant = db
      .prepare<[string, number], { principal_id: string }>(
        `SELECT g.principal_id FROM access_grants g
           JOIN access_principals p ON p.id = g.principal_id
          WHERE g.id = ? AND g.revoked_at IS NULL AND p.revoked_at IS NULL
            AND (g.expires_at IS NULL OR g.expires_at > ?)`,
      )
      .get(input.grantId, input.now);
    if (!grant) return { outcome: "not_found" };
    const existing = liveHookRow(db, input.grantId);
    let secret: string | undefined;
    let id: string;
    if (!existing) {
      id = `hook_${randomBytes(16).toString("hex")}`;
      secret = input.secret;
      const head =
        db
          .prepare<[string], { head: number | null }>(
            "SELECT MAX(sequence) AS head FROM mcp_events WHERE access_grant_id = ?",
          )
          .get(input.grantId)?.head ?? 0;
      db.prepare(
        `INSERT INTO mcp_event_subscriptions (
           id, access_grant_id, principal_id, credential_id, registered_by, event_name,
           arguments_json, url, secret, dialect, start_sequence, verified_at, refresh_before,
           active, created_at, updated_at
         ) VALUES (?, ?, ?, 'owner', 'owner', ?, '{}', ?, ?, 'mcp', ?, ?, NULL, 1, ?, ?)`,
      ).run(
        id,
        input.grantId,
        grant.principal_id,
        WATCH_FIRED_EVENT,
        input.url,
        input.secret,
        head,
        input.now,
        input.now,
        input.now,
      );
    } else {
      id = existing.id;
      if (input.rotate) secret = input.secret;
      db.prepare(
        `UPDATE mcp_event_subscriptions
            SET url = ?,
                previous_secret = CASE WHEN ? THEN secret ELSE previous_secret END,
                secret_rotated_at = CASE WHEN ? THEN ? ELSE secret_rotated_at END,
                secret = CASE WHEN ? THEN ? ELSE secret END,
                active = 1, suspended_at = NULL, failed_since = NULL, last_failure_at = NULL,
                updated_at = ?
          WHERE id = ?`,
      ).run(
        input.url,
        input.rotate ? 1 : 0,
        input.rotate ? 1 : 0,
        input.now,
        input.rotate ? 1 : 0,
        input.secret,
        input.now,
        id,
      );
    }
    appendAudit(db, {
      eventType: !existing
        ? "connection-hook-set"
        : input.rotate
          ? "connection-hook-rotated"
          : "connection-hook-updated",
      principalId: grant.principal_id,
      grantId: input.grantId,
      actorTokenId: input.actorTokenId,
      detail: { hookId: id, host: hostOf(input.url) },
      now: input.now,
    });
    const hook = hookOfRow(liveHookRow(db, input.grantId)!, input.now);
    return { outcome: "saved", hook, ...(secret === undefined ? {} : { secret }) };
  })();
}

/** Remove the connection's hook; its queued messages are cancelled. Returns whether there was one. */
export function removeConnectionHook(
  db: Db,
  input: { grantId: string; actorTokenId: string | null; now: number },
): boolean {
  return db.transaction((): boolean => {
    const existing = liveHookRow(db, input.grantId);
    if (!existing) return false;
    db.prepare(
      `UPDATE mcp_event_subscriptions
          SET terminated_at = ?, terminated_reason = 'removed by the owner', updated_at = ?
        WHERE id = ?`,
    ).run(input.now, input.now, existing.id);
    cancelOpenWebhookDeliveries(db, {
      subscriptionId: existing.id,
      now: input.now,
      lastError: null,
      eventsOnly: true,
    });
    const principal = db
      .prepare<[string], { principal_id: string }>(
        "SELECT principal_id FROM access_grants WHERE id = ?",
      )
      .get(input.grantId);
    appendAudit(db, {
      eventType: "connection-hook-removed",
      ...(principal ? { principalId: principal.principal_id } : {}),
      grantId: input.grantId,
      actorTokenId: input.actorTokenId,
      detail: { hookId: existing.id, host: hostOf(existing.url) },
      now: input.now,
    });
    return true;
  })();
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an unreadable address";
  }
}
