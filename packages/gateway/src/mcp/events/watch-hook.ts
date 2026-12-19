// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { appendAudit } from "../../access/store-helpers.js";
import { cancelOpenWebhookDeliveries, SECRET_ROTATION_GRACE_MS } from "./store.js";
import { claudeTaskTriggerId } from "./claude-task.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import type { SubscriptionApprovalDestination } from "@omnesis/types";
import type { Db } from "../../data/types.js";
import type { ApprovalDecisionAuthority } from "../../privacy/approval-authority.js";

/**
 * A watch's own hook: the one address a watch's firings go to before any other
 * route — before its agent's webhooks and the connection's hook.
 *
 * Two formats:
 *
 * - `signed`: a Standard Webhooks POST to an address the owner typed, for
 *   Make, n8n or a script. Owner-entered, so a private or Tailscale address is
 *   accepted. A 2xx answer is the firing handled: the owner set the receiver
 *   up, and nothing more is expected of it.
 * - `claude_task`: a Claude scheduled task's API trigger, fired with the
 *   task's bearer token and a message naming the firing. The owner sets it,
 *   or an agent supplies it with `create_watch`, in which case it waits for
 *   the owner to confirm it (`awaiting_owner`) and is no route until then.
 *   The firing is handled once the connection allowed to ask (`ask_grant_id`)
 *   asks Omnesis about it.
 *
 * A hook is a row of `mcp_event_subscriptions` carrying the watch's id, so the
 * outbox retries and suspends it like every endpoint; who supplied it is the
 * row's `credential_id`, `owner` or `agent`. Its signing secret or task token
 * is stored in the gateway database like every webhook secret, encrypted at
 * rest with it, and handed out at most once: a signing secret when it is made
 * or rotated, a token never.
 *
 * Writers run on the writer and touch one watch's rows.
 */

export type WatchHookFormat = "signed" | "claude_task";

/** The hook as the owner reads it. Never its secret or token. */
export interface WatchHook {
  id: string;
  watchId: string;
  format: WatchHookFormat;
  url: string;
  host: string;
  /** A Claude task's trigger id; null for a signed webhook. */
  triggerId: string | null;
  /** Whether the owner set it, or an agent supplied it with `create_watch`. */
  suppliedBy: "owner" | "agent";
  /** An agent's task the owner has not confirmed: it receives nothing yet. */
  awaitingOwner: boolean;
  /** For a Claude task, the connection that may ask about the watch's firings. */
  askGrantId: string | null;
  createdAt: number;
  /** When a signed hook's secret was last rotated, or null for the one it was made with. */
  secretRotatedAt: number | null;
  /** Whether a signed hook's previous secret still signs beside the current one. */
  previousSecretSigning: boolean;
  /** Whether deliveries are suspended after a day of failures. Saving it again resumes them. */
  suspended: boolean;
  lastDeliveryAt: number | null;
  lastError: string | null;
}

interface HookRow {
  id: string;
  access_grant_id: string;
  watch_id: string;
  hook_format: WatchHookFormat;
  credential_id: string;
  url: string;
  previous_secret: string | null;
  secret_rotated_at: number | null;
  suspended_at: number | null;
  active: number;
  awaiting_owner: number;
  ask_grant_id: string | null;
  last_delivery_at: number | null;
  last_error: string | null;
  created_at: number;
}

/** A new signing secret in the `whsec_` form Standard Webhooks receivers read. */
export function newWatchHookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64")}`;
}

function liveHookRow(db: Db, watchId: string): HookRow | undefined {
  return db
    .prepare<[string], HookRow>(
      `SELECT id, access_grant_id, watch_id, hook_format, credential_id, url, previous_secret,
              secret_rotated_at, suspended_at, active, awaiting_owner, ask_grant_id,
              last_delivery_at, last_error, created_at
         FROM mcp_event_subscriptions
        WHERE watch_id = ? AND terminated_at IS NULL`,
    )
    .get(watchId);
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "an unreadable address";
  }
}

function hookOfRow(row: HookRow, now: number): WatchHook {
  const triggerId =
    row.hook_format === "claude_task"
      ? (claudeTaskTriggerId(row.url, originOf(row.url)) ?? null)
      : null;
  return {
    id: row.id,
    watchId: row.watch_id,
    format: row.hook_format,
    url: row.url,
    host: hostOf(row.url),
    triggerId,
    suppliedBy: row.credential_id === "agent" ? "agent" : "owner",
    awaitingOwner: row.awaiting_owner === 1,
    askGrantId: row.ask_grant_id,
    createdAt: row.created_at,
    secretRotatedAt: row.secret_rotated_at,
    previousSecretSigning:
      row.hook_format === "signed" &&
      row.previous_secret !== null &&
      row.secret_rotated_at !== null &&
      row.secret_rotated_at > now - SECRET_ROTATION_GRACE_MS,
    suspended: row.suspended_at !== null || row.active === 0,
    lastDeliveryAt: row.last_delivery_at,
    lastError: row.last_error,
  };
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** The watch's live hook, or null when it has none. A read. */
export function getWatchHook(db: Db, watchId: string, now: number): WatchHook | null {
  const row = liveHookRow(db, watchId);
  return row ? hookOfRow(row, now) : null;
}

/** The connection a watch's event log belongs to, when it is still live. */
function liveGrantPrincipal(db: Db, grantId: string, now: number): string | null {
  return (
    db
      .prepare<[string, number], { principal_id: string }>(
        `SELECT g.principal_id FROM access_grants g
           JOIN access_principals p ON p.id = g.principal_id
          WHERE g.id = ? AND g.revoked_at IS NULL AND p.revoked_at IS NULL
            AND (g.expires_at IS NULL OR g.expires_at > ?)`,
      )
      .get(grantId, now)?.principal_id ?? null
  );
}

function insertHook(
  db: Db,
  input: {
    grantId: string;
    principalId: string;
    watchId: string;
    format: WatchHookFormat;
    url: string;
    secret: string;
    purpose: string | null;
    askGrantId: string | null;
    suppliedBy: "owner" | "agent";
    now: number;
  },
): string {
  const id = `whook_${randomBytes(16).toString("hex")}`;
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
       active, watch_id, hook_format, ask_grant_id, awaiting_owner, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'owner', ?, ?, ?, ?, 'mcp', ?, ?, NULL, 1, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.grantId,
    input.principalId,
    input.suppliedBy,
    WATCH_FIRED_EVENT,
    JSON.stringify({ watchId: input.watchId, purpose: input.purpose }),
    input.url,
    input.secret,
    head,
    input.now,
    input.watchId,
    input.format,
    input.askGrantId,
    input.suppliedBy === "agent" ? 1 : 0,
    input.now,
    input.now,
  );
  return id;
}

function terminate(db: Db, row: { id: string }, reason: string, now: number): void {
  db.prepare(
    `UPDATE mcp_event_subscriptions
        SET terminated_at = ?, terminated_reason = ?, updated_at = ?
      WHERE id = ?`,
  ).run(now, reason, now, row.id);
  cancelOpenWebhookDeliveries(db, {
    subscriptionId: row.id,
    now,
    lastError: null,
    eventsOnly: true,
  });
}

/** What an audit entry about a hook names: never its secret or token. */
function auditDetail(watchId: string, hookId: string, format: WatchHookFormat, url: string) {
  const triggerId = format === "claude_task" ? claudeTaskTriggerId(url, originOf(url)) : null;
  return {
    hookId,
    watchId,
    format,
    host: hostOf(url),
    ...(triggerId ? { triggerId } : {}),
  };
}

export type SetWatchHookResult =
  | {
      outcome: "saved";
      hook: WatchHook;
      /** A signed hook's new signing secret, present only when this call made one. */
      secret?: string;
    }
  | { outcome: "not_found" };

/**
 * Save the watch's hook as the owner sets it.
 *
 * A signed hook keeps its secret when it moves to another address, and takes
 * `secret` when it is made, when it replaces a Claude task, or with `rotate`
 * — then the old secret keeps signing for {@link SECRET_ROTATION_GRACE_MS}.
 * A Claude task always takes the token it is given. Saving resumes delivery a
 * failure streak suspended, and makes an agent's task the owner's.
 *
 * `not_found` when the watch's connection is no longer live.
 */
export function setWatchHook(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    format: WatchHookFormat;
    url: string;
    /** The signing secret to use when one is made, or the Claude task's token. */
    secret: string;
    rotate: boolean;
    purpose: string | null;
    /** For a Claude task: the connection that may ask about its firings. */
    askGrantId: string | null;
    actorTokenId: string | null;
    now: number;
  },
): SetWatchHookResult {
  return db.transaction((): SetWatchHookResult => {
    const principalId = liveGrantPrincipal(db, input.grantId, input.now);
    if (principalId === null) return { outcome: "not_found" };
    const askGrantId = input.format === "claude_task" ? input.askGrantId : null;
    const existing = liveHookRow(db, input.watchId);
    let secret: string | undefined;
    let eventType: string;
    if (
      !existing ||
      existing.hook_format !== input.format ||
      existing.access_grant_id !== input.grantId
    ) {
      if (existing) terminate(db, existing, "replaced by the owner", input.now);
      insertHook(db, {
        grantId: input.grantId,
        principalId,
        watchId: input.watchId,
        format: input.format,
        url: input.url,
        secret: input.secret,
        purpose: input.purpose,
        askGrantId,
        suppliedBy: "owner",
        now: input.now,
      });
      if (input.format === "signed") secret = input.secret;
      eventType = "watch-hook-set";
    } else {
      // A signed hook's secret changes only on rotation; a task's token is
      // whatever the owner entered last.
      const replaceSecret = input.format === "claude_task" || input.rotate;
      const keepPrevious = input.format === "signed" && input.rotate;
      if (input.format === "signed" && input.rotate) secret = input.secret;
      db.prepare(
        `UPDATE mcp_event_subscriptions
            SET url = ?,
                previous_secret = CASE WHEN ? THEN secret ELSE previous_secret END,
                secret_rotated_at = CASE WHEN ? THEN ? ELSE secret_rotated_at END,
                secret = CASE WHEN ? THEN ? ELSE secret END,
                arguments_json = ?, ask_grant_id = ?, credential_id = 'owner', awaiting_owner = 0,
                active = 1, suspended_at = NULL, failed_since = NULL, last_failure_at = NULL,
                updated_at = ?
          WHERE id = ?`,
      ).run(
        input.url,
        keepPrevious ? 1 : 0,
        keepPrevious ? 1 : 0,
        input.now,
        replaceSecret ? 1 : 0,
        input.secret,
        JSON.stringify({ watchId: input.watchId, purpose: input.purpose }),
        askGrantId,
        input.now,
        existing.id,
      );
      eventType = keepPrevious ? "watch-hook-rotated" : "watch-hook-updated";
    }
    const hook = hookOfRow(liveHookRow(db, input.watchId)!, input.now);
    appendAudit(db, {
      eventType,
      principalId,
      grantId: input.grantId,
      actorTokenId: input.actorTokenId,
      detail: auditDetail(input.watchId, hook.id, hook.format, hook.url),
      now: input.now,
    });
    return { outcome: "saved", hook, ...(secret === undefined ? {} : { secret }) };
  })();
}

export type ProposeWatchHookResult =
  | { outcome: "proposed"; hook: WatchHook }
  /** The watch already has a hook; an agent's task never replaces one. */
  | { outcome: "exists"; hook: WatchHook }
  | { outcome: "not_found" };

/**
 * Record a Claude task an agent supplied with `create_watch`, waiting for the
 * owner to confirm it. Until then it receives nothing. The connection that
 * keeps the watch is the one that may ask about its firings unless the owner
 * picks another when confirming.
 */
export function proposeWatchHook(
  db: Db,
  input: {
    grantId: string;
    watchId: string;
    url: string;
    token: string;
    purpose: string | null;
    now: number;
  },
): ProposeWatchHookResult {
  return db.transaction((): ProposeWatchHookResult => {
    const principalId = liveGrantPrincipal(db, input.grantId, input.now);
    if (principalId === null) return { outcome: "not_found" };
    const existing = liveHookRow(db, input.watchId);
    if (existing) return { outcome: "exists", hook: hookOfRow(existing, input.now) };
    const id = insertHook(db, {
      grantId: input.grantId,
      principalId,
      watchId: input.watchId,
      format: "claude_task",
      url: input.url,
      secret: input.token,
      purpose: input.purpose,
      askGrantId: input.grantId,
      suppliedBy: "agent",
      now: input.now,
    });
    appendAudit(db, {
      eventType: "watch-hook-proposed",
      principalId,
      grantId: input.grantId,
      detail: auditDetail(input.watchId, id, "claude_task", input.url),
      now: input.now,
    });
    return { outcome: "proposed", hook: hookOfRow(liveHookRow(db, input.watchId)!, input.now) };
  })();
}

/**
 * The owner confirms the Claude task an agent supplied, choosing the
 * connection that may ask about the watch's firings. From then on it is the
 * watch's first route. Null when the watch has no task waiting.
 */
export function confirmWatchHook(
  db: Db,
  input: {
    watchId: string;
    askGrantId: string;
    /** When set, only this task is confirmed: a replaced one is left waiting. */
    hookId?: string;
    actorTokenId: string | null;
    /** Where the owner confirmed it, when not in their own Omnesis app. */
    authority?: ApprovalDecisionAuthority;
    now: number;
  },
): WatchHook | null {
  return db.transaction((): WatchHook | null => {
    const existing = liveHookRow(db, input.watchId);
    if (!existing || existing.awaiting_owner !== 1) return null;
    if (input.hookId !== undefined && existing.id !== input.hookId) return null;
    db.prepare(
      `UPDATE mcp_event_subscriptions
          SET awaiting_owner = 0, ask_grant_id = ?, updated_at = ?
        WHERE id = ?`,
    ).run(input.askGrantId, input.now, existing.id);
    const principal = db
      .prepare<[string], { principal_id: string }>(
        "SELECT principal_id FROM access_grants WHERE id = ?",
      )
      .get(existing.access_grant_id);
    appendAudit(db, {
      eventType: "watch-hook-confirmed",
      ...(principal ? { principalId: principal.principal_id } : {}),
      grantId: existing.access_grant_id,
      actorTokenId: input.actorTokenId,
      detail: {
        ...auditDetail(input.watchId, existing.id, existing.hook_format, existing.url),
        askGrantId: input.askGrantId,
        ...(input.authority ? { authority: input.authority } : {}),
      },
      now: input.now,
    });
    return hookOfRow(liveHookRow(db, input.watchId)!, input.now);
  })();
}

/**
 * Remove the watch's hook, an agent's unconfirmed task included; its queued
 * messages are cancelled. Returns whether there was one.
 */
export function removeWatchHook(
  db: Db,
  input: {
    watchId: string;
    reason: string;
    /** When set, only this task, and only while it waits for the owner, is removed. */
    awaitingHookId?: string;
    actorTokenId: string | null;
    /** Where the owner declined it, when not in their own Omnesis app. */
    authority?: ApprovalDecisionAuthority;
    now: number;
  },
): boolean {
  return db.transaction((): boolean => {
    const existing = liveHookRow(db, input.watchId);
    if (!existing) return false;
    if (
      input.awaitingHookId !== undefined &&
      (existing.id !== input.awaitingHookId || existing.awaiting_owner !== 1)
    )
      return false;
    terminate(db, existing, input.reason, input.now);
    const principal = db
      .prepare<[string], { principal_id: string }>(
        "SELECT principal_id FROM access_grants WHERE id = ?",
      )
      .get(existing.access_grant_id);
    appendAudit(db, {
      eventType: "watch-hook-removed",
      ...(principal ? { principalId: principal.principal_id } : {}),
      grantId: existing.access_grant_id,
      actorTokenId: input.actorTokenId,
      detail: {
        ...auditDetail(input.watchId, existing.id, existing.hook_format, existing.url),
        ...(input.authority ? { authority: input.authority } : {}),
      },
      now: input.now,
    });
    return true;
  })();
}

/**
 * Whether `grantId` may ask about the firings of `watchId` through the watch's
 * confirmed Claude task. A read, made inside the firing authority check.
 */
export function claudeTaskAllowsAsk(db: Db, watchId: string, grantId: string): boolean {
  return (
    db
      .prepare<[string, string], { present: number }>(
        `SELECT 1 AS present FROM mcp_event_subscriptions
          WHERE watch_id = ? AND terminated_at IS NULL AND hook_format = 'claude_task'
            AND awaiting_owner = 0 AND ask_grant_id = ?`,
      )
      .get(watchId, grantId) !== undefined
  );
}

/** A connection the owner may allow to ask about a Claude task's firings. */
export interface AskConnectionChoice {
  grantId: string;
  name: string;
}

/** Most connections offered as the one allowed to ask. */
const ASK_CHOICES_LIMIT = 100;

const LIVE_ASK_CONNECTIONS = `
         FROM access_grants g
         JOIN access_principals p ON p.id = g.principal_id
        WHERE p.kind = 'interactive' AND p.revoked_at IS NULL AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at > ?)`;

/** The live connections the owner may pick as the one allowed to ask, by name. A read. */
export function askConnectionChoices(db: Db, now: number): AskConnectionChoice[] {
  return db
    .prepare<[number, number], { grant_id: string; name: string }>(
      `SELECT g.id AS grant_id, p.name ${LIVE_ASK_CONNECTIONS}
        ORDER BY p.name COLLATE NOCASE, g.id
        LIMIT ?`,
    )
    .all(now, ASK_CHOICES_LIMIT)
    .map((row) => ({ grantId: row.grant_id, name: row.name }));
}

/** One live connection the owner may name as the one allowed to ask, or null. A read. */
function askConnection(db: Db, grantId: string, now: number): AskConnectionChoice | null {
  const row = db
    .prepare<[number, string], { grant_id: string; name: string }>(
      `SELECT g.id AS grant_id, p.name ${LIVE_ASK_CONNECTIONS} AND g.id = ?`,
    )
    .get(now, grantId);
  return row ? { grantId: row.grant_id, name: row.name } : null;
}

/**
 * A watch's Claude task as its approval shows it: the trigger id and the
 * connection allowed to ask, never the token. Null when the watch has no task.
 */
export function watchHookApprovalDestination(
  db: Db,
  watchId: string,
  now: number,
): SubscriptionApprovalDestination | null {
  const hook = getWatchHook(db, watchId, now);
  if (!hook || hook.format !== "claude_task" || hook.triggerId === null) return null;
  return {
    kind: "claude_task",
    watchId,
    triggerId: hook.triggerId,
    hookId: hook.id,
    awaitingOwner: hook.awaitingOwner,
    askGrantId: hook.askGrantId,
    askConnectionName:
      hook.askGrantId === null ? null : (askConnection(db, hook.askGrantId, now)?.name ?? null),
  };
}

/** Most agent-supplied tasks read for the approval hook in one pass. */
const AWAITING_TASKS_LIMIT = 500;

/** Watches whose agent-supplied Claude task waits for the owner, oldest first. A read. */
export function watchesWithTaskAwaitingOwner(db: Db): string[] {
  return db
    .prepare<[number], { watch_id: string }>(
      `SELECT watch_id FROM mcp_event_subscriptions
        WHERE terminated_at IS NULL AND awaiting_owner = 1 AND watch_id IS NOT NULL
        ORDER BY created_at, id
        LIMIT ?`,
    )
    .all(AWAITING_TASKS_LIMIT)
    .map((row) => row.watch_id);
}

/** The name of the connection a watch's hook belongs to, when it is still live. A read. */
export function watchHookConnectionName(db: Db, watchId: string, now: number): string | null {
  const row = liveHookRow(db, watchId);
  return row ? (askConnection(db, row.access_grant_id, now)?.name ?? null) : null;
}

/** Whether a connection may be named as the one allowed to ask: a live one. */
export function isAskConnection(db: Db, grantId: string, now: number): boolean {
  return askConnection(db, grantId, now) !== null;
}
