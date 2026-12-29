// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What connected agents did with watches, for the owner's Audit page.
 *
 * Reads over records the gateway already keeps for other reasons:
 *
 * - the access ledger's `mcp-tool-invoked` rows for the `watches` capability
 *   (every watch tool call and every `events/*` method, with its outcome),
 *   less the plugin's own ticket plumbing, which no person asked for;
 * - the webhook outbox (`mcp_event_deliveries`), which says what Omnesis sent
 *   to each agent and whether the agent's endpoint took it;
 * - each firing in the connection's event log that no webhook carried: one a
 *   push stream carries (the Claude Code plugin's), with whether the stream
 *   wrote it out, or one that had no route at all;
 * - the watch audit trail's follow-ups: the owner being told about a firing
 *   nobody handled. An agent asking about a firing is its Answer, which the
 *   Answer audit shows linked to the firing, so it is not repeated here; and
 * - the owner's decisions on the instruction changes agents asked for.
 *
 * A watch's lifecycle receipts (compiling, approved, paused, …) share the event
 * log with its firings but are not firings, and never appear as one.
 *
 * All carry identifiers and outcomes only. No condition text, corpus content
 * or webhook secret is read here; a webhook's address is reduced to its host,
 * since the path of an address an agent chose can carry its own token.
 */

import {
  fallbackExternalAgentIdentity,
  privacyExternalAgentIdentities,
} from "../../privacy/presentation.js";
import { subscriptionOwnerIdForGrant } from "../../subscriptions/store-queries.js";
import type { Db } from "../../data/types.js";
import type { McpToolInvocationSubject } from "../../access/types.js";
import type { WatchDescription } from "../../subscriptions/connection-watches.js";
import type { FiringFollowUpReason } from "../../subscriptions/store-firing-delivery.js";
import type { PrivacyExternalAgentIdentity } from "@omnesis/types/privacy";

/**
 * The ledger rows this page reads. `idx_access_audit_events_watches` (migration
 * 223) is a partial index with this same predicate, so the read walks only
 * watch rows however large the rest of the ledger grows.
 */
const WATCH_LEDGER_PREDICATE =
  "e.event_type = 'mcp-tool-invoked' AND json_extract(e.detail, '$.capability') = 'watches'";

/**
 * The predicate of the partial index `idx_subscription_audit_firing_outcomes`,
 * stated in the query so SQLite reads through that index rather than walking
 * the whole trail; the query narrows it to the follow-ups this page lists.
 */
const FIRING_OUTCOME_INDEX_TERM = "a.event_type IN ('firing_handled', 'firing_followed_up')";

/**
 * The calls this page leaves out. A `get_watch_ticket` without `fromModel` is
 * the Claude Code plugin fetching its own delivery ticket after
 * `create_watch`, which the plugin hides from the model and no person asked
 * for; a ticket the agent asked for itself is listed. A `check_watch_firings`
 * that went through is an agent checking in on its schedule, perhaps every
 * few minutes; only a refused or failed one is listed.
 */
const HIDDEN_CALLS_SQL = `NOT (
  (json_extract(e.detail, '$.tool') = 'get_watch_ticket'
    AND json_extract(e.detail, '$.subject.fromModel') IS NOT 1)
  OR (json_extract(e.detail, '$.tool') = 'check_watch_firings'
    AND json_extract(e.detail, '$.outcome') = 'ok'))`;

/**
 * The owner's decisions on instruction changes, matched by the partial index
 * `idx_access_audit_events_watch_decisions`.
 */
const DECISION_PREDICATE =
  "e.event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept')";

/** The connection, named as the Answer audit names it, so both tabs agree on who it was. */
export interface WatchActivityConnection {
  grantId: string | null;
  externalAgent: PrivacyExternalAgentIdentity;
}

/** Describes a watch by id for the owner, or null once it is gone. */
export type DescribeWatch = (watchId: string) => WatchDescription | null;

export type WatchAgentActivity =
  | {
      id: string;
      at: number;
      kind: "call";
      connection: WatchActivityConnection;
      /** The MCP tool or `events/*` method the agent called. */
      method: string;
      outcome: string;
      /** What the call was about, as the ledger recorded it. */
      subject: McpToolInvocationSubject | null;
      /** The watch the call named, when it still exists. */
      watch: WatchDescription | null;
      /** The host of the webhook an `events/*` call named, when it is known. */
      webhookHost: string | null;
    }
  | {
      id: string;
      at: number;
      kind: "delivery";
      connection: WatchActivityConnection;
      /** `event` for a watch firing; `terminated` when Omnesis ended the webhook. */
      deliveryKind: "event" | "terminated";
      /**
       * `webhook`: a message to one of the connection's webhooks. `stream`: a
       * firing a push stream carries, such as the Claude Code plugin's, which
       * is delivered once the stream wrote it out.
       */
      channel: "webhook" | "stream";
      status: "pending" | "claimed" | "delivered" | "abandoned" | "cancelled";
      attempts: number;
      settledAt: number | null;
      lastError: string | null;
      webhookHost: string | null;
      watchId: string | null;
      firingId: string | null;
      /** The record the firing belongs to, which its page is addressed by. */
      subscriptionId: string | null;
      watch: WatchDescription | null;
    }
  | {
      id: string;
      at: number;
      /**
       * A watch fired and the event was logged, but it had no route — no
       * webhook of the connection covered it and no push stream carries it —
       * so nothing was sent. The agent can still read it by subscribing with
       * an earlier cursor.
       */
      kind: "unsent";
      connection: WatchActivityConnection;
      watchId: string;
      firingId: string;
      subscriptionId: string | null;
      watch: WatchDescription | null;
    }
  | {
      id: string;
      at: number;
      /** No agent asked Omnesis about the firing, and the owner was told, for `reason`. */
      kind: "outcome";
      connection: WatchActivityConnection;
      outcome: WatchFiringOutcome;
      reason: FiringFollowUpReason | null;
      watchId: string;
      firingId: string;
      subscriptionId: string | null;
      watch: WatchDescription | null;
    }
  | {
      id: string;
      at: number;
      /** The owner decided an instruction change the agent asked for. */
      kind: "decision";
      connection: WatchActivityConnection;
      decision: WatchOwnerDecision;
      watchId: string;
      watch: WatchDescription | null;
    };

/** The owner's decision on an instruction change: the change applies, or the current one stays. */
export type WatchOwnerDecision = "instructions_approved" | "instructions_kept";

/** What became of a firing after it was sent, in the activity timeline. */
export type WatchFiringOutcome = "followed_up";

export interface WatchActivityCursor {
  at: number;
  id: string;
}

export interface WatchAgentWebhook {
  id: string;
  connection: WatchActivityConnection;
  host: string | null;
  dialect: "mcp" | "chatgpt";
  /** `owner` for the hook the owner set on the connection; `client` for one the app registered. */
  registeredBy: "client" | "owner";
  /** On an agent host, the agent that registered it; null otherwise. */
  agent: string | null;
  state: "active" | "suspended" | "ended";
  endedReason: string | null;
  createdAt: number;
  expiresAt: number | null;
  lastDeliveryAt: number | null;
  lastError: string | null;
  failingSince: number | null;
}

interface ActivityRow {
  id: string;
  at: number;
  kind: "call" | "delivery" | "unsent" | "outcome" | "decision";
  channel: "webhook" | "stream" | null;
  grant_id: string | null;
  method: string | null;
  outcome: string | null;
  subject_json: string | null;
  delivery_kind: "event" | "terminated" | null;
  status: string | null;
  attempts: number | null;
  settled_at: number | null;
  last_error: string | null;
  url: string | null;
  watch_id: string | null;
  firing_id: string | null;
  subscription_id: string | null;
  event_type: string | null;
  reason: string | null;
}

/**
 * Agent watch activity newest first, as a keyset page over `(at, id)`.
 *
 * A delivery is placed at the moment it was queued, which never changes, so a
 * page boundary holds still while it is retried and settled.
 *
 * With `watchId`, only that watch's rows: the calls that named it, its
 * events and their follow-ups, and the owner's decisions on it. Each part then
 * reads through an index keyed by the watch
 * (`2026-12-07-watch-activity-by-watch`), so a watch's older rows are found
 * however much other activity came after them.
 */
export function listWatchAgentActivity(
  db: Db,
  input: {
    limit: number;
    after?: WatchActivityCursor;
    watchId?: string;
    describeWatch?: DescribeWatch;
  },
): { items: WatchAgentActivity[]; next: WatchActivityCursor | null } {
  const after = input.after;
  const watchId = input.watchId;
  const rows = db
    .prepare<Record<string, string | number>, ActivityRow>(
      `SELECT * FROM (
         SELECT e.id AS id, e.occurred_at AS at, 'call' AS kind,
                e.grant_id AS grant_id,
                json_extract(e.detail, '$.tool') AS method,
                json_extract(e.detail, '$.outcome') AS outcome,
                json_extract(e.detail, '$.subject') AS subject_json,
                NULL AS delivery_kind, NULL AS status, NULL AS attempts,
                NULL AS settled_at, NULL AS last_error,
                (SELECT ws.url FROM mcp_event_subscriptions ws
                  WHERE ws.id = json_extract(e.detail, '$.subject.webhookId')) AS url,
                NULL AS watch_id, NULL AS firing_id, NULL AS subscription_id,
                NULL AS event_type, NULL AS reason, NULL AS channel
           FROM access_audit_events e
          WHERE ${WATCH_LEDGER_PREDICATE}
            AND ${HIDDEN_CALLS_SQL}
            ${watchId !== undefined ? "AND json_extract(e.detail, '$.subject.watchId') = @watchId" : ""}
            ${after ? "AND (e.occurred_at < @afterAt OR (e.occurred_at = @afterAt AND e.id < @afterId))" : ""}
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT @take
       )
       UNION ALL
       SELECT * FROM (
         SELECT d.id AS id, d.created_at AS at, 'delivery' AS kind,
                s.access_grant_id AS grant_id,
                NULL AS method, NULL AS outcome, NULL AS subject_json,
                d.kind AS delivery_kind, d.status AS status, d.attempts AS attempts,
                d.settled_at AS settled_at, d.last_error AS last_error, s.url AS url,
                ev.watch_id AS watch_id, ev.firing_id AS firing_id,
                ev.subscription_id AS subscription_id,
                NULL AS event_type, NULL AS reason, 'webhook' AS channel
           FROM mcp_event_deliveries d
           JOIN mcp_event_subscriptions s ON s.id = d.event_subscription_id
           LEFT JOIN mcp_events ev ON ev.sequence = d.event_sequence
          WHERE 1 = 1
            ${watchId !== undefined ? "AND ev.watch_id = @watchId" : ""}
            ${after ? "AND (d.created_at < @afterAt OR (d.created_at = @afterAt AND d.id < @afterId))" : ""}
          ORDER BY d.created_at DESC, d.id DESC
          LIMIT @take
       )
       UNION ALL
       SELECT * FROM (
         SELECT ev.event_id AS id, ev.created_at AS at,
                CASE WHEN f.delivery_route = 'plugin' THEN 'delivery' ELSE 'unsent' END AS kind,
                ev.access_grant_id AS grant_id,
                NULL AS method, NULL AS outcome, NULL AS subject_json,
                'event' AS delivery_kind,
                CASE WHEN f.delivered_at IS NOT NULL THEN 'delivered'
                     WHEN f.gave_up_at IS NOT NULL THEN 'abandoned'
                     ELSE 'pending' END AS status,
                CASE WHEN f.delivered_at IS NOT NULL THEN 1 ELSE 0 END AS attempts,
                COALESCE(f.delivered_at, f.gave_up_at) AS settled_at,
                NULL AS last_error, NULL AS url,
                ev.watch_id AS watch_id, ev.firing_id AS firing_id,
                ev.subscription_id AS subscription_id,
                NULL AS event_type, NULL AS reason, 'stream' AS channel
           FROM mcp_events ev
           JOIN subscription_firings f ON f.id = ev.firing_id
          WHERE ev.firing_id IS NOT NULL
            ${watchId !== undefined ? "AND ev.watch_id = @watchId" : ""}
            AND NOT EXISTS (
                  SELECT 1 FROM mcp_event_deliveries d WHERE d.event_sequence = ev.sequence
                )
            ${after ? "AND (ev.created_at < @afterAt OR (ev.created_at = @afterAt AND ev.event_id < @afterId))" : ""}
          ORDER BY ev.created_at DESC, ev.event_id DESC
          LIMIT @take
       )
       UNION ALL
       SELECT * FROM (
         SELECT a.id AS id, a.created_at AS at, 'outcome' AS kind,
                ev.access_grant_id AS grant_id,
                NULL AS method, NULL AS outcome, NULL AS subject_json,
                NULL AS delivery_kind, NULL AS status, NULL AS attempts,
                NULL AS settled_at, NULL AS last_error, NULL AS url,
                ev.watch_id AS watch_id, ev.firing_id AS firing_id,
                ev.subscription_id AS subscription_id,
                a.event_type AS event_type,
                json_extract(a.payload_json, '$.reason') AS reason, NULL AS channel
           FROM subscription_audit_events a
           JOIN mcp_events ev ON ev.firing_id = a.firing_id
          WHERE ${FIRING_OUTCOME_INDEX_TERM}
            AND a.event_type = 'firing_followed_up'
            ${
              watchId !== undefined
                ? `AND ev.watch_id = @watchId
                   AND a.subscription_id IN (
                         SELECT w.subscription_id FROM mcp_events w
                          WHERE w.watch_id = @watchId AND w.subscription_id IS NOT NULL
                       )`
                : ""
            }
            ${after ? "AND (a.created_at < @afterAt OR (a.created_at = @afterAt AND a.id < @afterId))" : ""}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT @take
       )
       UNION ALL
       SELECT * FROM (
         SELECT e.id AS id, e.occurred_at AS at, 'decision' AS kind,
                e.grant_id AS grant_id,
                NULL AS method, NULL AS outcome, NULL AS subject_json,
                NULL AS delivery_kind, NULL AS status, NULL AS attempts,
                NULL AS settled_at, NULL AS last_error, NULL AS url,
                json_extract(e.detail, '$.watchId') AS watch_id,
                NULL AS firing_id, NULL AS subscription_id,
                e.event_type AS event_type, NULL AS reason, NULL AS channel
           FROM access_audit_events e
          WHERE ${DECISION_PREDICATE}
            ${watchId !== undefined ? "AND json_extract(e.detail, '$.watchId') = @watchId" : ""}
            ${after ? "AND (e.occurred_at < @afterAt OR (e.occurred_at = @afterAt AND e.id < @afterId))" : ""}
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT @take
       )
       ORDER BY at DESC, id DESC
       LIMIT @take`,
    )
    .all({
      take: input.limit + 1,
      ...(after ? { afterAt: after.at, afterId: after.id } : {}),
      ...(watchId !== undefined ? { watchId } : {}),
    });
  const page = rows.slice(0, input.limit);
  const last = page.at(-1);
  const connectionOf = namer(
    db,
    page.map((row) => row.grant_id),
  );
  const described = new Map<string, WatchDescription | null>();
  const watchOf = (watchId: string | null | undefined): WatchDescription | null => {
    if (!watchId || !input.describeWatch) return null;
    if (!described.has(watchId)) described.set(watchId, input.describeWatch(watchId));
    return described.get(watchId) ?? null;
  };
  return {
    items: page.map((row) => activityFromRow(row, connectionOf, watchOf)),
    next: rows.length > input.limit && last ? { at: last.at, id: last.id } : null,
  };
}

/**
 * Resolve every connection on a page in one batched read, through the same
 * resolver the Answer audit names a watch firing's question with.
 */
function namer(db: Db, grantIds: ReadonlyArray<string | null>) {
  const known = [...new Set(grantIds.filter((id): id is string => id !== null))];
  const identities = privacyExternalAgentIdentities(db, known.map(subscriptionOwnerIdForGrant));
  return (grantId: string | null): WatchActivityConnection => ({
    grantId,
    externalAgent:
      (grantId ? identities.get(subscriptionOwnerIdForGrant(grantId)) : undefined) ??
      fallbackExternalAgentIdentity(),
  });
}

function activityFromRow(
  row: ActivityRow,
  connectionOf: (grantId: string | null) => WatchActivityConnection,
  watchOf: (watchId: string | null | undefined) => WatchDescription | null,
): WatchAgentActivity {
  const connection = connectionOf(row.grant_id);
  if (row.kind === "call") {
    return {
      id: row.id,
      at: row.at,
      kind: "call",
      connection,
      method: row.method ?? "unknown",
      outcome: row.outcome ?? "unknown",
      subject: parseSubject(row.subject_json),
      watch: watchOf(parseSubject(row.subject_json)?.watchId),
      webhookHost: hostOf(row.url),
    };
  }
  if (row.kind === "outcome") {
    return {
      id: row.id,
      at: row.at,
      kind: "outcome",
      connection,
      outcome: "followed_up",
      reason:
        row.reason === "no_route" ||
        row.reason === "gave_up" ||
        row.reason === "unhandled" ||
        row.reason === "session_closed" ||
        row.reason === "polling_stopped"
          ? row.reason
          : null,
      watchId: row.watch_id ?? "",
      firingId: row.firing_id ?? "",
      subscriptionId: row.subscription_id,
      watch: watchOf(row.watch_id),
    };
  }
  if (row.kind === "decision") {
    return {
      id: row.id,
      at: row.at,
      kind: "decision",
      connection,
      decision:
        row.event_type === "watch-instructions-change-approved"
          ? "instructions_approved"
          : "instructions_kept",
      watchId: row.watch_id ?? "",
      watch: watchOf(row.watch_id),
    };
  }
  if (row.kind === "unsent") {
    return {
      id: row.id,
      at: row.at,
      kind: "unsent",
      connection,
      watchId: row.watch_id ?? "",
      firingId: row.firing_id ?? "",
      subscriptionId: row.subscription_id,
      watch: watchOf(row.watch_id),
    };
  }
  return {
    id: row.id,
    at: row.at,
    kind: "delivery",
    connection,
    deliveryKind: row.delivery_kind ?? "event",
    channel: row.channel === "stream" ? "stream" : "webhook",
    status: (row.status ?? "pending") as Extract<
      WatchAgentActivity,
      { kind: "delivery" }
    >["status"],
    attempts: row.attempts ?? 0,
    settledAt: row.settled_at,
    lastError: row.last_error,
    webhookHost: hostOf(row.url),
    watchId: row.watch_id,
    firingId: row.firing_id,
    subscriptionId: row.subscription_id,
    watch: watchOf(row.watch_id),
  };
}

function parseSubject(json: string | null): McpToolInvocationSubject | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as McpToolInvocationSubject) : null;
  } catch {
    return null;
  }
}

interface WebhookRow {
  id: string;
  access_grant_id: string;
  url: string;
  dialect: "mcp" | "chatgpt";
  registered_by: "client" | "owner";
  host_agent: string | null;
  suspended_at: number | null;
  terminated_at: number | null;
  terminated_reason: string | null;
  created_at: number;
  refresh_before: number | null;
  last_delivery_at: number | null;
  last_error: string | null;
  failed_since: number | null;
}

/**
 * The webhooks agents registered, live ones first, then the most recently
 * ended. Bounded: a connection keeps few, and ended ones are pruned with the
 * event log.
 */
export function listWatchAgentWebhooks(db: Db, limit: number): WatchAgentWebhook[] {
  const rows = db
    .prepare<[number], WebhookRow>(
      `SELECT s.*
         FROM mcp_event_subscriptions s
        ORDER BY (s.terminated_at IS NULL) DESC,
                 COALESCE(s.terminated_at, s.created_at) DESC, s.id DESC
        LIMIT ?`,
    )
    .all(limit);
  const connectionOf = namer(
    db,
    rows.map((row) => row.access_grant_id),
  );
  return rows.map((row) => ({
    id: row.id,
    connection: connectionOf(row.access_grant_id),
    host: hostOf(row.url),
    dialect: row.dialect,
    registeredBy: row.registered_by,
    agent: row.host_agent,
    state:
      row.terminated_at !== null ? "ended" : row.suspended_at !== null ? "suspended" : "active",
    endedReason: row.terminated_reason,
    createdAt: row.created_at,
    expiresAt: row.refresh_before,
    lastDeliveryAt: row.last_delivery_at,
    lastError: row.last_error,
    failingSince: row.failed_since,
  }));
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
