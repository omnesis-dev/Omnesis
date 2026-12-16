// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";

import {
  recordConnectionEventSettled,
  recordFiringHandled,
} from "../../subscriptions/store-firing-delivery.js";
import {
  hostWatchAgentColumns,
  hostWatchAgentOfColumns,
  hostWatchAgentSql,
  sameHostWatchAgent,
  watchKeeperLive,
  type HostWatchAgent,
} from "../../subscriptions/host-watch-agent.js";
import { connectionWatchReceivers } from "../../subscriptions/watch-route.js";
import { ANSWER_DECIDED_EVENT } from "./answer-decided.js";
import { WATCH_LIFECYCLE_EVENT, watchLifecycleEventData } from "./lifecycle.js";
import { EVENTS_ERROR, WATCH_FIRED_EVENT } from "./protocol.js";
import { newWebhookMessageId } from "./webhook-signing.js";
import type { Db } from "../../data/types.js";
import type { CallbackFailure, EventsDialect } from "./protocol.js";

/**
 * Persistence for MCP Events: one connection's event log, the webhooks it
 * registered, and the webhook outbox.
 *
 * Positions are the log's global `sequence`. A cursor carries a position and
 * the time it was issued, so a cursor older than the log's retention can be
 * recognised as a gap without remembering what was pruned.
 *
 * Every function that writes runs on the writer; the readers run anywhere.
 * Each writer op touches a bounded number of rows.
 */

/** How long the log keeps an event. A cursor older than this has a gap. */
export const MCP_EVENT_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** The default webhook lifetime when the client suggests none. */
export const DEFAULT_WEBHOOK_TTL_MS = 24 * 60 * 60_000;
/** The shortest lifetime granted, to keep refresh traffic sane. */
export const MIN_WEBHOOK_TTL_MS = 5 * 60_000;
/** The longest finite lifetime granted. */
export const MAX_WEBHOOK_TTL_MS = 7 * 24 * 60 * 60_000;
/** Live webhooks one connection may hold. */
export const MAX_WEBHOOKS_PER_CONNECTION = 20;
/** How long a verified (connection, url) pair skips the challenge. */
export const VERIFICATION_REUSE_MS = 24 * 60 * 60_000;
/** Most events replayed into a new webhook from a supplied cursor. */
const MAX_REPLAY_EVENTS = 500;
/** How long a claimed delivery is held before another drain may take it. */
const CLAIM_MS = 60_000;
/** Hold permission changes off the due index without spending delivery retries. */
const AUTHORITY_HOLD_RETRY_MS = 60_000;
/** Attempts per message, and the window they are spread over. */
export const MAX_DELIVERY_ATTEMPTS = 5;
export const DELIVERY_RETRY_WINDOW_MS = 15 * 60_000;
/** Continuous failure after which delivery to a webhook is suspended. */
export const SUSPEND_AFTER_MS = 24 * 60 * 60_000;
/** Suspension after which a webhook with no expiry is dropped. */
export const DROP_SUSPENDED_AFTER_MS = 7 * 24 * 60 * 60_000;
/** How long an old secret keeps signing after rotation. */
export const SECRET_ROTATION_GRACE_MS = 24 * 60 * 60_000;
/**
 * The waits between the tries of one message to a watch's own hook: eight
 * tries over about a day (the waits sum to 23 h 36 min). A hook the owner set
 * up is worth more patience than an agent's webhook, which an agent refreshes
 * and re-subscribes; a receiver that is down overnight still gets the firing.
 */
export const WATCH_HOOK_RETRY_DELAYS_MS: readonly number[] = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  5 * 60 * 60_000,
  8 * 60 * 60_000,
  8 * 60 * 60_000,
];

/**
 * The timing the outbox settles by. The defaults are the constants above; a
 * test gateway shortens them at start so a day of failures fits in a test.
 */
export interface WebhookDeliveryTiming {
  suspendAfterMs: number;
  watchHookRetryDelaysMs: readonly number[];
}

export const DEFAULT_WEBHOOK_DELIVERY_TIMING: WebhookDeliveryTiming = {
  suspendAfterMs: SUSPEND_AFTER_MS,
  watchHookRetryDelaysMs: WATCH_HOOK_RETRY_DELAYS_MS,
};

/**
 * The timing a test gateway names at start, or null for the defaults:
 * `OMNESIS_TEST_MCP_EVENTS_SUSPEND_AFTER_MS` and
 * `OMNESIS_TEST_MCP_EVENTS_HOOK_RETRY_DELAYS_MS`, a comma-separated list of
 * delays. A value that does not parse is ignored.
 */
export function webhookDeliveryTimingFromEnv(env: NodeJS.ProcessEnv): WebhookDeliveryTiming | null {
  const suspendRaw = env.OMNESIS_TEST_MCP_EVENTS_SUSPEND_AFTER_MS?.trim();
  const delaysRaw = env.OMNESIS_TEST_MCP_EVENTS_HOOK_RETRY_DELAYS_MS?.trim();
  const suspend = suspendRaw ? Number(suspendRaw) : Number.NaN;
  const delays = delaysRaw ? delaysRaw.split(",").map((part) => Number(part.trim())) : [];
  const delaysValid = delays.length > 0 && delays.every((d) => Number.isInteger(d) && d >= 0);
  const suspendValid = Number.isInteger(suspend) && suspend > 0;
  if (!suspendValid && !delaysValid) return null;
  return {
    suspendAfterMs: suspendValid ? suspend : SUSPEND_AFTER_MS,
    watchHookRetryDelaysMs: delaysValid ? delays : WATCH_HOOK_RETRY_DELAYS_MS,
  };
}

export interface Position {
  sequence: number;
  issuedAt: number;
}

export interface McpEventRow {
  sequence: number;
  eventId: string;
  firingId: string | null;
  name: string;
  watchId: string;
  occurredAt: number;
  data: Record<string, unknown>;
}

/** Whether an access grant and its principal can still act. */
export function grantIsLive(db: Db, grantId: string, now: number): boolean {
  return (
    db
      .prepare<[string, number], { present: number }>(
        `SELECT 1 AS present
           FROM access_grants g
           JOIN access_principals p ON p.id = g.principal_id
          WHERE g.id = ? AND g.revoked_at IS NULL AND p.revoked_at IS NULL
            AND (g.expires_at IS NULL OR g.expires_at > ?)`,
      )
      .get(grantId, now) !== undefined
  );
}

/** The newest position in the log, or 0 for an empty log. */
export function headSequence(db: Db): number {
  return (
    db.prepare<[], { head: number | null }>("SELECT MAX(sequence) AS head FROM mcp_events").get()
      ?.head ?? 0
  );
}

/** The newest position whose event is older than a cutoff. */
function sequenceBefore(db: Db, cutoff: number): number {
  return (
    db
      .prepare<[number], { sequence: number | null }>(
        "SELECT MAX(sequence) AS sequence FROM mcp_events WHERE created_at < ?",
      )
      .get(cutoff)?.sequence ?? 0
  );
}

/**
 * Where a subscriber resumes, from its cursor and replay floor. A cursor
 * issued before the retention horizon, or one the `maxAgeMs` floor overtakes,
 * starts later than asked and says so. A cursor past the log's head — one
 * kept across a restore from an older backup — starts at the head, so the
 * firings the restored log numbers next are not skipped.
 */
export function resolveStart(
  db: Db,
  input: { cursor: Position | null; maxAgeMs?: number; now: number },
): { start: number; truncated: boolean } {
  const head = headSequence(db);
  if (input.cursor === null) return { start: head, truncated: false };
  let start = Math.min(input.cursor.sequence, head);
  let truncated = false;
  if (input.cursor.issuedAt < input.now - MCP_EVENT_RETENTION_MS) {
    start = Math.max(start, sequenceBefore(db, input.now - MCP_EVENT_RETENTION_MS));
    truncated = true;
  }
  if (input.maxAgeMs !== undefined) {
    const floor = sequenceBefore(db, input.now - input.maxAgeMs);
    if (floor > start) {
      start = floor;
      truncated = true;
    }
  }
  return { start, truncated };
}

/**
 * A connection's events after a position, kept for exactly one keeper: the
 * three host parameters name an agent host's agent, or are null for the
 * watches no agent keeps. An event whose record is gone reads as one no
 * agent kept.
 */
const EVENT_SELECT = `
  SELECT e.sequence, e.event_id, e.firing_id, e.event_name, e.watch_id, e.occurred_at, e.data_json
    FROM mcp_events e
    LEFT JOIN subscription_firings f ON f.id = e.firing_id
    LEFT JOIN subscriptions s ON s.id = e.subscription_id
   WHERE e.access_grant_id = ?
     AND (e.event_name = ? OR (? = 1 AND e.event_name = '${WATCH_LIFECYCLE_EVENT}')
       OR (? = 1 AND e.event_name = '${ANSWER_DECIDED_EVENT}'))
     AND e.sequence > ?
     AND (? IS NULL OR e.watch_id = ?)
     AND ((e.firing_id IS NOT NULL AND ${hostWatchAgentSql("s")})
       OR (e.firing_id IS NULL AND ${hostWatchAgentSql("e")}))
     AND (e.firing_id IS NULL OR f.status <> 'blocked')`;

interface EventRow {
  sequence: number;
  event_id: string;
  firing_id: string | null;
  event_name: string;
  watch_id: string;
  occurred_at: number;
  data_json: string;
}

function toEvent(row: EventRow): McpEventRow {
  const data: unknown = JSON.parse(row.data_json);
  return {
    sequence: row.sequence,
    eventId: row.event_id,
    firingId: row.firing_id,
    name: row.event_name,
    watchId: row.watch_id,
    occurredAt: row.occurred_at,
    data:
      row.event_name === WATCH_LIFECYCLE_EVENT
        ? watchLifecycleEventData(data)
        : (data as Record<string, unknown>),
  };
}

/**
 * One keeper's events after a position, oldest first: the watch's alone when
 * `watchId` is set, else every watch the keeper keeps. What a push stream
 * reads; a reader query, bounded by `limit`.
 */
export function keeperEventsAfter(
  db: Db,
  input: {
    grantId: string;
    agent: HostWatchAgent | null;
    watchId: string | null;
    after: number;
    limit: number;
    includeLifecycle?: boolean;
    /** Also the owner's decisions on Answers the keeper held about its firings. */
    includeAnswers?: boolean;
  },
): McpEventRow[] {
  return db
    .prepare<Array<string | number | null>, EventRow>(`${EVENT_SELECT} ORDER BY e.sequence LIMIT ?`)
    .all(
      input.grantId,
      WATCH_FIRED_EVENT,
      input.includeLifecycle ? 1 : 0,
      input.includeAnswers ? 1 : 0,
      input.after,
      input.watchId,
      input.watchId,
      ...hostWatchAgentColumns(input.agent),
      ...hostWatchAgentColumns(input.agent),
      input.limit,
    )
    .map(toEvent);
}

/** Whether this connection proved it controls `url` recently enough to skip the challenge. */
export function recentlyVerified(db: Db, grantId: string, url: string, now: number): boolean {
  return (
    db
      .prepare<[string, string, number], { present: number }>(
        `SELECT 1 AS present FROM mcp_event_subscriptions
          WHERE access_grant_id = ? AND url = ? AND verified_at > ?
          LIMIT 1`,
      )
      .get(grantId, url, now - VERIFICATION_REUSE_MS) !== undefined
  );
}

interface SubscriptionRow {
  id: string;
  access_grant_id: string;
  host_issuer: string | null;
  host_person: string | null;
  host_agent: string | null;
  registered_by: "client" | "owner";
  event_name: string;
  arguments_json: string;
  url: string;
  secret: string;
  dialect: EventsDialect;
  start_sequence: number;
  refresh_before: number | null;
  active: number;
  last_delivery_at: number | null;
  last_error: string | null;
  failed_since: number | null;
  terminated_at: number | null;
  terminated_reason: string | null;
}

export interface WebhookSubscribeInput {
  id: string;
  grantId: string;
  principalId: string;
  credentialId: string;
  /** The agent host's agent registering it, whose firings alone it receives. */
  agent: HostWatchAgent | null;
  name: string;
  argumentsJson: string;
  watchId: string | null;
  url: string;
  secret: string;
  dialect: EventsDialect;
  cursor: Position | null;
  maxAgeMs?: number;
  /** Undefined asks for the default, null for no expiry. */
  ttlMs: number | null | undefined;
  verifiedAt: number;
  now: number;
}

export interface DeliveryStatus {
  active: boolean;
  lastDeliveryAt: number | null;
  lastError: string | null;
  failedSince?: number;
}

export type WebhookSubscribeResult =
  | {
      outcome: "subscribed";
      id: string;
      refreshBefore: number | null;
      watermark: number;
      truncated: boolean;
      /** Present on a refresh of a live subscription. */
      deliveryStatus?: DeliveryStatus;
    }
  | { outcome: "forbidden" }
  | { outcome: "limit" };

function grantedExpiry(ttlMs: number | null | undefined, now: number): number | null {
  if (ttlMs === null) return null;
  const ttl = Math.min(
    Math.max(ttlMs ?? DEFAULT_WEBHOOK_TTL_MS, MIN_WEBHOOK_TTL_MS),
    MAX_WEBHOOK_TTL_MS,
  );
  return now + ttl;
}

function isLive(row: SubscriptionRow, now: number): boolean {
  return row.terminated_at === null && (row.refresh_before === null || row.refresh_before > now);
}

/**
 * Register or refresh one webhook. A refresh of a live subscription keeps its
 * position and reactivates suspended delivery; anything else starts from the
 * supplied cursor and enqueues the events after it.
 */
export function subscribeWebhook(db: Db, input: WebhookSubscribeInput): WebhookSubscribeResult {
  return db.transaction((): WebhookSubscribeResult => {
    if (!grantIsLive(db, input.grantId, input.now)) return { outcome: "forbidden" };
    const existing = db
      .prepare<[string], SubscriptionRow>("SELECT * FROM mcp_event_subscriptions WHERE id = ?")
      .get(input.id);
    const refreshBefore = grantedExpiry(input.ttlMs, input.now);

    if (
      existing &&
      existing.access_grant_id === input.grantId &&
      existing.registered_by === "client" &&
      sameHostWatchAgent(hostWatchAgentOfColumns(existing), input.agent) &&
      isLive(existing, input.now)
    ) {
      const rotated = existing.secret !== input.secret;
      db.prepare(
        `UPDATE mcp_event_subscriptions
            SET secret = ?, previous_secret = CASE WHEN ? THEN secret ELSE previous_secret END,
                secret_rotated_at = CASE WHEN ? THEN ? ELSE secret_rotated_at END,
                dialect = ?, credential_id = ?, refresh_before = ?, active = 1,
                failed_since = CASE WHEN active = 0 THEN NULL ELSE failed_since END,
                last_failure_at = CASE WHEN active = 0 THEN NULL ELSE last_failure_at END,
                suspended_at = NULL,
                verified_at = MAX(verified_at, ?), updated_at = ?
          WHERE id = ?`,
      ).run(
        input.secret,
        rotated ? 1 : 0,
        rotated ? 1 : 0,
        input.now,
        input.dialect,
        input.credentialId,
        refreshBefore,
        input.verifiedAt,
        input.now,
        input.id,
      );
      return {
        outcome: "subscribed",
        id: input.id,
        refreshBefore,
        watermark: watermarkOf(db, input.id, input.grantId),
        truncated: false,
        deliveryStatus: {
          active: existing.active === 1,
          lastDeliveryAt: existing.last_delivery_at,
          lastError: existing.last_error,
          ...(existing.failed_since === null ? {} : { failedSince: existing.failed_since }),
        },
      };
    }

    const live =
      db
        .prepare<[string, number], { count: number }>(
          `SELECT COUNT(*) AS count FROM mcp_event_subscriptions
            WHERE access_grant_id = ? AND registered_by = 'client' AND terminated_at IS NULL
              AND (refresh_before IS NULL OR refresh_before > ?)`,
        )
        .get(input.grantId, input.now)?.count ?? 0;
    if (live >= MAX_WEBHOOKS_PER_CONNECTION) return { outcome: "limit" };

    const resolved = resolveStart(db, input);
    // Replay is bounded. When more events follow the cursor than one replay
    // carries, delivery starts at the newest of them and says it skipped some.
    const newest = db
      .prepare<Array<string | number | null>, EventRow>(
        `${EVENT_SELECT} ORDER BY e.sequence DESC LIMIT ?`,
      )
      .all(
        input.grantId,
        input.name,
        0,
        0,
        resolved.start,
        input.watchId,
        input.watchId,
        ...hostWatchAgentColumns(input.agent),
        ...hostWatchAgentColumns(input.agent),
        MAX_REPLAY_EVENTS + 1,
      );
    const overflow = newest.length > MAX_REPLAY_EVENTS;
    const replay = newest.slice(0, MAX_REPLAY_EVENTS).reverse();
    const start = overflow ? newest[MAX_REPLAY_EVENTS]!.sequence : resolved.start;
    const truncated = resolved.truncated || overflow;
    if (existing) {
      db.prepare("DELETE FROM mcp_event_subscriptions WHERE id = ?").run(input.id);
    }
    db.prepare(
      `INSERT INTO mcp_event_subscriptions (
         id, access_grant_id, principal_id, credential_id, host_issuer, host_person, host_agent,
         event_name, arguments_json, url,
         secret, dialect, start_sequence, verified_at, refresh_before, active,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      input.id,
      input.grantId,
      input.principalId,
      input.credentialId,
      ...hostWatchAgentColumns(input.agent),
      input.name,
      input.argumentsJson,
      input.url,
      input.secret,
      input.dialect,
      start,
      input.verifiedAt,
      refreshBefore,
      input.now,
      input.now,
    );
    const enqueue = db.prepare(
      `INSERT OR IGNORE INTO mcp_event_deliveries (
         id, event_subscription_id, event_sequence, kind, webhook_id, status,
         next_attempt_at, created_at
       ) VALUES (?, ?, ?, 'event', ?, 'pending', ?, ?)`,
    );
    for (const event of replay) {
      enqueue.run(
        newWebhookMessageId(),
        input.id,
        event.sequence,
        input.dialect === "chatgpt" ? event.event_id : newWebhookMessageId(),
        input.now,
        input.now,
      );
    }
    return {
      outcome: "subscribed",
      id: input.id,
      refreshBefore,
      watermark: watermarkOf(db, input.id, input.grantId),
      truncated,
    };
  })();
}

/**
 * The safe-to-persist position for a webhook: everything at or before it has
 * been acknowledged or given up on.
 */
export function watermarkOf(db: Db, subscriptionId: string, grantId: string): number {
  const pending = db
    .prepare<[string], { sequence: number | null }>(
      `SELECT MIN(event_sequence) AS sequence FROM mcp_event_deliveries
        WHERE event_subscription_id = ? AND kind = 'event' AND status IN ('pending', 'claimed')`,
    )
    .get(subscriptionId)?.sequence;
  if (pending !== null && pending !== undefined) return pending - 1;
  const start =
    db
      .prepare<[string], { start_sequence: number }>(
        "SELECT start_sequence FROM mcp_event_subscriptions WHERE id = ?",
      )
      .get(subscriptionId)?.start_sequence ?? 0;
  const head =
    db
      .prepare<[string], { head: number | null }>(
        "SELECT MAX(sequence) AS head FROM mcp_events WHERE access_grant_id = ?",
      )
      .get(grantId)?.head ?? 0;
  return Math.max(start, head);
}

/** End a webhook the client unsubscribed. Returns whether one matched. */
export function unsubscribeWebhook(
  db: Db,
  input: { id: string; grantId: string; now: number },
): boolean {
  return db.transaction((): boolean => {
    const changed = db
      .prepare(
        `UPDATE mcp_event_subscriptions
            SET terminated_at = ?, terminated_reason = 'unsubscribed', updated_at = ?
          WHERE id = ? AND access_grant_id = ? AND registered_by = 'client'
            AND terminated_at IS NULL`,
      )
      .run(input.now, input.now, input.id, input.grantId).changes;
    if (changed === 0) return false;
    cancelPending(db, input.id, input.now);
    return true;
  })();
}

function cancelPending(db: Db, subscriptionId: string, now: number): void {
  cancelOpenWebhookDeliveries(db, { subscriptionId, now, lastError: null, eventsOnly: true });
}

/**
 * Cancel a webhook's open messages, and settle each firing they carried: a
 * firing with no message left open and none accepted is given up on, so the
 * owner hears why it went undelivered.
 */
export function cancelOpenWebhookDeliveries(
  db: Db,
  input: { subscriptionId: string; now: number; lastError: string | null; eventsOnly: boolean },
): void {
  const kindFilter = input.eventsOnly ? "AND kind = 'event'" : "";
  const sequences = db
    .prepare<[string], { event_sequence: number }>(
      `SELECT DISTINCT event_sequence FROM mcp_event_deliveries
        WHERE event_subscription_id = ? AND kind = 'event' AND status IN ('pending', 'claimed')`,
    )
    .all(input.subscriptionId)
    .map((row) => row.event_sequence);
  db.prepare(
    `UPDATE mcp_event_deliveries SET status = 'cancelled', settled_at = ?, last_error = ?
      WHERE event_subscription_id = ? ${kindFilter} AND status IN ('pending', 'claimed')`,
  ).run(input.now, input.lastError, input.subscriptionId);
  for (const eventSequence of sequences) {
    recordConnectionEventSettled(db, { eventSequence, delivered: false, now: input.now });
  }
}

/** What a watch's own hook needs to send a firing, beside the endpoint itself. */
export interface WatchHookTarget {
  format: "signed" | "claude_task";
  watchId: string;
  /** The watch's purpose, which a Claude task's message names. */
  purpose: string | null;
  /** A Claude task's bearer token; absent for a signed hook. */
  token?: string;
}

/** A message ready to sign and POST. */
export interface ClaimedWebhookDelivery {
  deliveryId: string;
  subscriptionId: string;
  url: string;
  /** Whether the owner typed this address, as a hook, rather than an app or a Claude task naming it. */
  ownerEntered: boolean;
  /** The signing secrets; empty for a Claude task, which is sent its token instead. */
  secrets: string[];
  /** Set when the endpoint is a watch's own hook. */
  hook: WatchHookTarget | null;
  dialect: EventsDialect;
  webhookId: string;
  attempts: number;
  /** The body, minus the cursor the sender adds at send time. */
  message:
    | { kind: "event"; event: McpEventRow; cursor: number }
    | { kind: "control"; body: Record<string, unknown> };
}

/** A logged event remains held while its keeper lacks current Watch authority. */
function eventKeeperLive(db: Db, grantId: string, sequence: number, now: number): boolean {
  const keeper = db
    .prepare<
      [number, string, string],
      {
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
      }
    >(
      `SELECT s.host_issuer, s.host_person, s.host_agent
        FROM mcp_events e JOIN subscriptions s ON s.id = e.subscription_id
        LEFT JOIN subscription_firings f ON f.id = e.firing_id
       WHERE e.sequence = ? AND e.access_grant_id = ? AND s.access_grant_id = ?
         AND f.status <> 'blocked'`,
    )
    .get(sequence, grantId, grantId);
  return keeper !== undefined && watchKeeperLive(db, grantId, hostWatchAgentOfColumns(keeper), now);
}

/** Reader-side recheck at the network boundary, after a claim and DNS resolution. */
export function webhookDeliveryMaySend(
  db: Db,
  delivery: ClaimedWebhookDelivery,
  now: number,
): boolean {
  const row = db
    .prepare<
      [string, number],
      {
        kind: string;
        event_sequence: number | null;
        access_grant_id: string;
        active: number;
        terminated_at: number | null;
        refresh_before: number | null;
        url: string;
      }
    >(
      `SELECT d.kind, d.event_sequence, s.access_grant_id, s.active, s.terminated_at, s.refresh_before, s.url
        FROM mcp_event_deliveries d JOIN mcp_event_subscriptions s ON s.id = d.event_subscription_id
       WHERE d.id = ? AND d.status = 'claimed' AND d.attempts = ?`,
    )
    .get(delivery.deliveryId, delivery.attempts);
  if (!row) return false;
  // Termination envelopes contain no firing and must reach a revoked connection.
  if (row.kind === "terminated") return true;
  return (
    row.url === delivery.url &&
    row.active === 1 &&
    row.terminated_at === null &&
    (row.refresh_before === null || row.refresh_before > now) &&
    row.event_sequence !== null &&
    eventKeeperLive(db, row.access_grant_id, row.event_sequence, now)
  );
}

/**
 * Claim due messages. Expires lapsed webhooks first, and holds back messages
 * for a suspended webhook, a lapsed grant, or a firing whose evidence was
 * deleted since it was logged (those are cancelled).
 */
export function claimWebhookDeliveries(
  db: Db,
  input: { now: number; limit: number },
): ClaimedWebhookDelivery[] {
  return db.transaction((): ClaimedWebhookDelivery[] => {
    expireLapsed(db, input.now);
    db.prepare(
      `UPDATE mcp_event_deliveries SET status = 'cancelled', settled_at = ?, last_error = 'firing withdrawn'
        WHERE status IN ('pending', 'claimed') AND kind = 'event'
          AND EXISTS (
            SELECT 1 FROM mcp_events e
              LEFT JOIN subscription_firings f ON f.id = e.firing_id
             WHERE e.sequence = mcp_event_deliveries.event_sequence AND f.status = 'blocked')`,
    ).run(input.now);
    dropLongSuspended(db, input.now);
    const rows = db
      .prepare<
        [number, number, number],
        {
          id: string;
          event_subscription_id: string;
          event_sequence: number | null;
          kind: "event" | "terminated";
          webhook_id: string;
          control_json: string | null;
          attempts: number;
          url: string;
          secret: string;
          previous_secret: string | null;
          secret_rotated_at: number | null;
          dialect: EventsDialect;
          access_grant_id: string;
          registered_by: "client" | "owner";
          watch_id: string | null;
          hook_format: "signed" | "claude_task" | null;
          arguments_json: string;
        }
      >(
        `SELECT d.id, d.event_subscription_id, d.event_sequence, d.kind, d.webhook_id,
                d.control_json, d.attempts, s.url, s.secret, s.previous_secret,
                s.secret_rotated_at, s.dialect, s.access_grant_id, s.registered_by,
                s.watch_id, s.hook_format, s.arguments_json
           FROM mcp_event_deliveries d
           JOIN mcp_event_subscriptions s ON s.id = d.event_subscription_id
          WHERE ((d.status = 'pending' AND d.next_attempt_at <= ?)
              OR (d.status = 'claimed' AND d.claim_expires_at <= ?))
            AND (d.kind = 'terminated' OR (s.terminated_at IS NULL AND s.active = 1))
          ORDER BY d.next_attempt_at, d.event_sequence
          LIMIT ?`,
      )
      .all(input.now, input.now, input.limit);
    const claim = db.prepare(
      `UPDATE mcp_event_deliveries
          SET status = 'claimed', claim_expires_at = ?, attempts = attempts + 1,
              first_attempt_at = COALESCE(first_attempt_at, ?)
        WHERE id = ?`,
    );
    const claimed: ClaimedWebhookDelivery[] = [];
    for (const row of rows) {
      if (
        row.kind === "event" &&
        (row.event_sequence === null ||
          !eventKeeperLive(db, row.access_grant_id, row.event_sequence, input.now))
      ) {
        // The bounded due query must move past held rows, or one full batch
        // can prevent every other connection from ever being considered.
        db.prepare(
          `UPDATE mcp_event_deliveries SET status = 'pending', claim_expires_at = NULL,
            next_attempt_at = ?, first_attempt_at = NULL, last_error = 'access held' WHERE id = ?`,
        ).run(input.now + AUTHORITY_HOLD_RETRY_MS, row.id);
        continue;
      }
      const hook = watchHookOf(row);
      const secrets = hook?.format === "claude_task" ? [] : signingSecrets(row, input.now);
      let message: ClaimedWebhookDelivery["message"];
      if (row.kind === "event") {
        const event = db
          .prepare<[number], EventRow>(
            `SELECT sequence, event_id, event_name, watch_id, occurred_at, data_json
               FROM mcp_events WHERE sequence = ?`,
          )
          .get(row.event_sequence!);
        if (!event) continue;
        message = {
          kind: "event",
          event: toEvent(event),
          cursor: watermarkOf(db, row.event_subscription_id, row.access_grant_id),
        };
      } else {
        message = {
          kind: "control",
          body: JSON.parse(row.control_json ?? "{}") as Record<string, unknown>,
        };
      }
      claim.run(input.now + CLAIM_MS, input.now, row.id);
      claimed.push({
        deliveryId: row.id,
        subscriptionId: row.event_subscription_id,
        url: row.url,
        ownerEntered: row.registered_by === "owner" && hook?.format !== "claude_task",
        secrets,
        hook,
        dialect: row.dialect,
        webhookId: row.webhook_id,
        attempts: row.attempts + 1,
        message,
      });
    }
    return claimed;
  })();
}

/** A webhook a delivery test goes to, read as the outbox would send to it. */
export interface WebhookTestTarget {
  subscriptionId: string;
  url: string;
  /** Whether the owner typed this address, as a hook. */
  ownerEntered: boolean;
  secrets: string[];
  /** Set when the endpoint is a watch's own hook. */
  hook: WatchHookTarget | null;
  /** The safe-to-persist position the test carries, so a receiver that stores it skips nothing. */
  cursor: number;
}

/**
 * The webhooks on the route `watchId`'s firings take now that are taking
 * deliveries: the keeper's own working webhooks, or the connection's working
 * hook. A read: the test itself is sent off the writer and leaves no row
 * behind.
 */
export function webhookTestTargets(
  db: Db,
  input: { grantId: string; agent: HostWatchAgent | null; watchId: string; now: number },
): WebhookTestTarget[] {
  const route = connectionWatchReceivers(db, { ...input, limit: 5 });
  return route.endpoints
    .filter((endpoint) => !endpoint.suspended)
    .flatMap((endpoint) => {
      const target = webhookTestTarget(db, endpoint.id, input.grantId, input.now);
      return target ? [target] : [];
    });
}

/** One live webhook read as a delivery test target, or null when it is gone. */
export function webhookTestTarget(
  db: Db,
  subscriptionId: string,
  grantId: string,
  now: number,
): WebhookTestTarget | null {
  const row = db
    .prepare<
      [string, string],
      {
        id: string;
        url: string;
        secret: string;
        previous_secret: string | null;
        secret_rotated_at: number | null;
        registered_by: "client" | "owner";
        watch_id: string | null;
        hook_format: "signed" | "claude_task" | null;
        arguments_json: string;
      }
    >(
      `SELECT id, url, secret, previous_secret, secret_rotated_at, registered_by,
              watch_id, hook_format, arguments_json
         FROM mcp_event_subscriptions
        WHERE id = ? AND access_grant_id = ? AND terminated_at IS NULL`,
    )
    .get(subscriptionId, grantId);
  if (!row) return null;
  const hook = watchHookOf(row);
  return {
    subscriptionId: row.id,
    url: row.url,
    ownerEntered: row.registered_by === "owner" && hook?.format !== "claude_task",
    secrets: hook?.format === "claude_task" ? [] : signingSecrets(row, now),
    hook,
    cursor: watermarkOf(db, row.id, grantId),
  };
}

/** A row read as a watch hook, or null for every other endpoint. */
function watchHookOf(row: {
  secret: string;
  watch_id: string | null;
  hook_format: "signed" | "claude_task" | null;
  arguments_json: string;
}): WatchHookTarget | null {
  if (row.watch_id === null || row.hook_format === null) return null;
  let purpose: string | null = null;
  try {
    const parsed = JSON.parse(row.arguments_json) as { purpose?: unknown };
    if (typeof parsed.purpose === "string") purpose = parsed.purpose;
  } catch {
    // A row whose arguments are unreadable names no purpose.
  }
  return {
    format: row.hook_format,
    watchId: row.watch_id,
    purpose,
    ...(row.hook_format === "claude_task" ? { token: row.secret } : {}),
  };
}

/** The secrets a message is signed with: the current one, and the old one during its grace. */
function signingSecrets(
  row: { secret: string; previous_secret: string | null; secret_rotated_at: number | null },
  now: number,
): string[] {
  const secrets = [row.secret];
  if (
    row.previous_secret !== null &&
    row.secret_rotated_at !== null &&
    row.secret_rotated_at > now - SECRET_ROTATION_GRACE_MS
  ) {
    secrets.push(row.previous_secret);
  }
  return secrets;
}

/** Webhooks past their granted lifetime end quietly; the client stopped refreshing. */
function expireLapsed(db: Db, now: number): void {
  const lapsed = db
    .prepare<[number], { id: string }>(
      `SELECT id FROM mcp_event_subscriptions
        WHERE terminated_at IS NULL AND refresh_before IS NOT NULL AND refresh_before <= ?
        LIMIT 100`,
    )
    .all(now);
  for (const { id } of lapsed) {
    db.prepare(
      `UPDATE mcp_event_subscriptions
          SET terminated_at = ?, terminated_reason = 'expired', updated_at = ?
        WHERE id = ?`,
    ).run(now, now, id);
    cancelPending(db, id, now);
  }
}

/**
 * A webhook with no expiry has no refresh to lapse, so one that stays
 * suspended for a week is dropped here, with a `terminated` envelope where
 * the dialect has one.
 */
function dropLongSuspended(db: Db, now: number): void {
  const stale = db
    .prepare<[number], { id: string; dialect: EventsDialect }>(
      `SELECT id, dialect FROM mcp_event_subscriptions
        WHERE suspended_at IS NOT NULL AND suspended_at <= ? AND terminated_at IS NULL
          AND refresh_before IS NULL AND registered_by = 'client'
        LIMIT 100`,
    )
    .all(now - DROP_SUSPENDED_AFTER_MS);
  const terminate = db.prepare(
    `UPDATE mcp_event_subscriptions
        SET terminated_at = ?, terminated_reason = 'delivery failing', updated_at = ?
      WHERE id = ?`,
  );
  const envelope = db.prepare(
    `INSERT INTO mcp_event_deliveries (
       id, event_subscription_id, event_sequence, kind, webhook_id, control_json, status,
       next_attempt_at, created_at
     ) VALUES (?, ?, NULL, 'terminated', ?, ?, 'pending', ?, ?)`,
  );
  for (const { id, dialect } of stale) {
    terminate.run(now, now, id);
    cancelPending(db, id, now);
    if (dialect === "mcp") {
      envelope.run(
        newWebhookMessageId(),
        id,
        newWebhookMessageId("terminated"),
        JSON.stringify({
          type: "terminated",
          error: {
            code: EVENTS_ERROR.unsupported,
            message: "Unsupported",
            data: { reason: "delivery_failing" },
          },
        }),
        now,
        now,
      );
    }
  }
}

export type WebhookAttemptOutcome =
  | { kind: "held" }
  | { kind: "delivered" }
  | {
      kind: "failed";
      failure: CallbackFailure;
      status?: number;
      retryAfterMs?: number;
      /**
       * False when the request never left: the address did not resolve, the
       * connection or its TLS handshake failed, before anything was sent.
       * Absent when that is not known, which counts as sent.
       */
      requestSent?: boolean;
    };

/**
 * How long to wait before the next try of a message that failed on its
 * `attempts`-th try: exponential backoff, or the receiver's own `Retry-After`
 * when it sent one, kept between the planned delay and twice it so a receiver
 * can slow the retries down but neither hurry them nor stall them.
 */
export function retryDelay(attempts: number, retryAfterMs?: number): number {
  const planned = Math.min(30_000 * 2 ** (attempts - 1), 5 * 60_000);
  if (retryAfterMs === undefined) return planned;
  return Math.min(Math.max(retryAfterMs, planned), planned * 2);
}

/**
 * How long to wait before the next try of a message to a watch's hook that
 * failed on its `attempts`-th try: the hook schedule's wait, or the
 * receiver's `Retry-After`, kept between that wait and twice it as
 * {@link retryDelay} keeps it.
 */
export function watchHookRetryDelay(
  attempts: number,
  retryAfterMs: number | undefined,
  delays: readonly number[] = WATCH_HOOK_RETRY_DELAYS_MS,
): number {
  const planned = delays[Math.min(attempts, delays.length) - 1] ?? delays[delays.length - 1] ?? 0;
  if (retryAfterMs === undefined) return planned;
  return Math.min(Math.max(retryAfterMs, planned), planned * 2);
}

/**
 * Whether a failed try to fire a Claude task is tried again: only a 429,
 * which asks for exactly that, or a request that never left. Any other
 * failure may have started the task already, and firing it twice would run
 * it twice, so the firing is given up on and the owner told.
 */
export function claudeTaskRetries(outcome: Extract<WebhookAttemptOutcome, { kind: "failed" }>) {
  return outcome.status === 429 || outcome.requestSent === false;
}

/** A hook whose deliveries a settle just suspended, so its owner can be told. */
export interface SuspendedWebhook {
  subscriptionId: string;
  /** The watch, when the endpoint is a watch's own hook. */
  watchId: string | null;
}

/** Record what one POST did: acknowledged, retried later, or given up on. */
export function settleWebhookDelivery(
  db: Db,
  input: {
    deliveryId: string;
    /** The attempt this outcome belongs to; a settle for an older claim is ignored. */
    attempts: number;
    outcome: WebhookAttemptOutcome;
    now: number;
    timing?: WebhookDeliveryTiming;
  },
): { suspended: SuspendedWebhook | null } {
  const timing = input.timing ?? DEFAULT_WEBHOOK_DELIVERY_TIMING;
  return db.transaction((): { suspended: SuspendedWebhook | null } => {
    const row = db
      .prepare<
        [string, number],
        {
          event_subscription_id: string;
          event_sequence: number | null;
          attempts: number;
          first_attempt_at: number | null;
          kind: string;
          access_grant_id: string;
          watch_id: string | null;
          hook_format: "signed" | "claude_task" | null;
        }
      >(
        `SELECT d.event_subscription_id, d.event_sequence, d.attempts, d.first_attempt_at, d.kind,
                s.access_grant_id, s.watch_id, s.hook_format
           FROM mcp_event_deliveries d
           JOIN mcp_event_subscriptions s ON s.id = d.event_subscription_id
          WHERE d.id = ? AND d.status = 'claimed' AND d.attempts = ?`,
      )
      .get(input.deliveryId, input.attempts);
    if (!row) return { suspended: null };
    if (input.outcome.kind === "held") {
      // The outbox ID has no foreign-key dependents or public receiver role.
      // Retire it to fence stale ACKs while refunding this unsent attempt;
      // webhook_id remains the receiver's unchanged deduplication identity.
      db.prepare(
        `UPDATE mcp_event_deliveries SET id = ?, status = 'pending', claim_expires_at = NULL,
          attempts = attempts - 1, next_attempt_at = ?, first_attempt_at = NULL,
          last_error = 'access held' WHERE id = ?`,
      ).run(`mcpdel_${randomUUID()}`, input.now + AUTHORITY_HOLD_RETRY_MS, input.deliveryId);
      return { suspended: null };
    }
    const hookFormat = row.watch_id === null ? null : row.hook_format;
    if (input.outcome.kind === "delivered") {
      db.prepare(
        "UPDATE mcp_event_deliveries SET status = 'delivered', settled_at = ?, last_error = NULL WHERE id = ?",
      ).run(input.now, input.deliveryId);
      if (row.event_sequence !== null) {
        recordConnectionEventSettled(db, {
          eventSequence: row.event_sequence,
          delivered: true,
          now: input.now,
        });
        // A signed hook is one the owner set up, so its 2xx is the firing
        // handled; nothing more is expected of the receiver.
        if (hookFormat === "signed") {
          const firing = db
            .prepare<[number], { firing_id: string }>(
              "SELECT firing_id FROM mcp_events WHERE sequence = ?",
            )
            .get(row.event_sequence);
          if (firing) recordFiringHandled(db, firing.firing_id, input.now);
        }
      }
      db.prepare(
        `UPDATE mcp_event_subscriptions
            SET last_delivery_at = ?, last_error = NULL, failed_since = NULL,
                last_failure_at = NULL, updated_at = ?
          WHERE id = ?`,
      ).run(input.now, input.now, row.event_subscription_id);
      return { suspended: null };
    }
    const { failure, status } = input.outcome;
    const refusedOnPurpose = status === 410 || status === 413;
    const notRetried =
      refusedOnPurpose || (hookFormat === "claude_task" && !claudeTaskRetries(input.outcome));
    const exhausted =
      hookFormat !== null
        ? row.attempts > timing.watchHookRetryDelaysMs.length
        : row.attempts >= MAX_DELIVERY_ATTEMPTS ||
          input.now - (row.first_attempt_at ?? input.now) >= DELIVERY_RETRY_WINDOW_MS;
    if (notRetried || exhausted || row.kind === "terminated") {
      db.prepare(
        "UPDATE mcp_event_deliveries SET status = 'abandoned', settled_at = ?, last_error = ? WHERE id = ?",
      ).run(input.now, failure, input.deliveryId);
      if (row.event_sequence !== null) {
        recordConnectionEventSettled(db, {
          eventSequence: row.event_sequence,
          delivered: false,
          now: input.now,
        });
      }
    } else {
      const backoff =
        hookFormat !== null
          ? watchHookRetryDelay(
              row.attempts,
              input.outcome.retryAfterMs,
              timing.watchHookRetryDelaysMs,
            )
          : retryDelay(row.attempts, input.outcome.retryAfterMs);
      db.prepare(
        `UPDATE mcp_event_deliveries
            SET status = 'pending', next_attempt_at = ?, claim_expires_at = NULL, last_error = ?
          WHERE id = ?`,
      ).run(input.now + backoff, failure, input.deliveryId);
    }
    // The endpoint refusing one message on purpose (410, 413) says nothing
    // about whether it is healthy.
    if (refusedOnPurpose) return { suspended: null };
    // A failure streak is failures no more than a day apart. A webhook whose
    // streak has lasted a day stops being tried until the client refreshes it.
    db.prepare(
      `UPDATE mcp_event_subscriptions
          SET last_error = ?,
              failed_since = CASE
                WHEN last_failure_at IS NULL OR last_failure_at < ? THEN ?
                ELSE failed_since END,
              last_failure_at = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      failure,
      input.now - timing.suspendAfterMs,
      input.now,
      input.now,
      input.now,
      row.event_subscription_id,
    );
    const suspended = db
      .prepare(
        `UPDATE mcp_event_subscriptions SET active = 0, suspended_at = ?, updated_at = ?
          WHERE id = ? AND active = 1 AND failed_since <= ?`,
      )
      .run(
        input.now,
        input.now,
        row.event_subscription_id,
        input.now - timing.suspendAfterMs,
      ).changes;
    if (suspended > 0 && row.watch_id !== null) {
      // A watch's own hook takes no new firings while suspended (they go to
      // the watch's next route), and what it still held is given up on now,
      // so saving the hook again never sends a backlog in one burst.
      cancelOpenWebhookDeliveries(db, {
        subscriptionId: row.event_subscription_id,
        now: input.now,
        lastError: "hook suspended",
        eventsOnly: true,
      });
    }
    return {
      suspended:
        suspended > 0 ? { subscriptionId: row.event_subscription_id, watchId: row.watch_id } : null,
    };
  })();
}

/** Bounded retention: old events, settled messages, ended webhooks and long-idle pollers. */
export function pruneMcpEvents(db: Db, input: { now: number; limit: number }): number {
  return db.transaction((): number => {
    let removed = 0;
    removed += db
      .prepare(
        `DELETE FROM mcp_event_deliveries WHERE id IN (
           SELECT id FROM mcp_event_deliveries
            WHERE status IN ('delivered', 'abandoned', 'cancelled') AND settled_at < ?
            LIMIT ?)`,
      )
      .run(input.now - 7 * 24 * 60 * 60_000, input.limit).changes;
    removed += db
      .prepare(
        `DELETE FROM mcp_events WHERE sequence IN (
           SELECT sequence FROM mcp_events WHERE created_at < ? ORDER BY sequence LIMIT ?)`,
      )
      .run(input.now - MCP_EVENT_RETENTION_MS, input.limit).changes;
    removed += db
      .prepare(
        `DELETE FROM mcp_event_subscriptions WHERE id IN (
           SELECT id FROM mcp_event_subscriptions
            WHERE terminated_at IS NOT NULL AND terminated_at < ?
              AND NOT EXISTS (
                SELECT 1 FROM mcp_event_deliveries d
                 WHERE d.event_subscription_id = mcp_event_subscriptions.id
                   AND d.status IN ('pending', 'claimed'))
            LIMIT ?)`,
      )
      .run(input.now - MCP_EVENT_RETENTION_MS, input.limit).changes;
    removed += db
      .prepare(
        `DELETE FROM mcp_event_streams WHERE id IN (
           SELECT id FROM mcp_event_streams
            WHERE closed_at IS NOT NULL AND closed_at < ? LIMIT ?)`,
      )
      .run(input.now - 7 * 24 * 60 * 60_000, input.limit).changes;
    removed += db
      .prepare(
        `DELETE FROM mcp_event_tickets WHERE id IN (
           SELECT id FROM mcp_event_tickets
            WHERE revoked_at IS NOT NULL AND revoked_at < ? LIMIT ?)`,
      )
      .run(input.now - 7 * 24 * 60 * 60_000, input.limit).changes;
    removed += db
      .prepare(
        `DELETE FROM mcp_event_polls WHERE id IN (
           SELECT id FROM mcp_event_polls WHERE last_polled_at < ? LIMIT ?)`,
      )
      .run(input.now - MCP_EVENT_RETENTION_MS, input.limit).changes;
    return removed;
  })();
}

/** A webhook's stored row, for tests and diagnostics. */
export function readWebhook(db: Db, id: string): SubscriptionRow | undefined {
  return db
    .prepare<[string], SubscriptionRow>("SELECT * FROM mcp_event_subscriptions WHERE id = ?")
    .get(id);
}
