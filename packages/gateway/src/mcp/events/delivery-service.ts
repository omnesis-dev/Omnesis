// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { createLogger, type Logger } from "@omnesis/core";
import { encodeCursor, TEST_FIRING_PREFIX, WATCH_FIRED_EVENT } from "./protocol.js";
import { occurrence } from "./server.js";
import { newWebhookMessageId, signWebhook } from "./webhook-signing.js";
import { claudeTaskFiringText, claudeTaskRequest, claudeTaskTestText } from "./claude-task.js";
import type {
  ClaimedWebhookDelivery,
  SuspendedWebhook,
  WebhookAttemptOutcome,
  WebhookDeliveryTiming,
  WebhookTestTarget,
} from "./store.js";
import type { WebhookPostResult, WebhookTransport } from "./webhook-transport.js";

/**
 * The webhook outbox drain. Claims due messages on the writer, POSTs them off
 * it, and records each outcome back on the writer: the network never runs
 * inside a writer operation.
 */

export interface McpEventDeliveryWriter {
  claimWebhookDeliveries(input: { now: number; limit: number }): Promise<ClaimedWebhookDelivery[]>;
  settleWebhookDelivery(input: {
    deliveryId: string;
    attempts: number;
    outcome: WebhookAttemptOutcome;
    now: number;
    timing?: WebhookDeliveryTiming;
  }): Promise<{ suspended: SuspendedWebhook | null }>;
  pruneMcpEvents(input: { now: number; limit: number }): Promise<number>;
}

/** A watch hook's suspension, as the owner is told of it. */
export interface WatchHookSuspension {
  watchId: string;
  hookId: string;
  /** When it was suspended; one notification per suspension. */
  at: number;
}

export interface McpEventDeliveryServiceDeps {
  writer: McpEventDeliveryWriter;
  transport: WebhookTransport;
  /** Whether watches for connections are switched on at all. */
  isEnabled(): boolean;
  /** Reader-side authority and claim fence, checked again after DNS resolution. */
  maySend(delivery: ClaimedWebhookDelivery): boolean;
  /**
   * Retire the watches and webhooks of connections whose access ended.
   * Returns how many it retired.
   */
  sweepRevokedConnections?(): Promise<number>;
  /** How often the revocation sweep runs; a minute unless a test shortens it. */
  sweepIntervalMs?: number;
  /** Retry and suspension timing; the outbox defaults unless a test shortens them. */
  timing?: WebhookDeliveryTiming;
  /**
   * Tell the owner that a watch's own hook stopped receiving firings after a
   * day of failures. Called once, when the suspension is recorded.
   */
  onWatchHookSuspended?(suspension: WatchHookSuspension): Promise<void>;
  log?: Logger;
  now?(): number;
}

export interface McpEventDrainResult {
  claimed: number;
  delivered: number;
  failed: number;
  retired: number;
  held: number;
}

const CLAIM_LIMIT = 20;
const CONCURRENCY = 4;
const PRUNE_INTERVAL_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

export class McpEventDeliveryService {
  private readonly log: Logger;
  private readonly now: () => number;
  private lastPrune = 0;
  private lastSweep = 0;

  constructor(private readonly deps: McpEventDeliveryServiceDeps) {
    this.log = deps.log ?? createLogger("gateway").child("mcp-events");
    this.now = deps.now ?? Date.now;
  }

  async drainOnce(): Promise<McpEventDrainResult> {
    const result: McpEventDrainResult = {
      claimed: 0,
      delivered: 0,
      failed: 0,
      retired: 0,
      held: 0,
    };
    if (!this.deps.isEnabled()) return result;
    const now = this.now();
    if (
      this.deps.sweepRevokedConnections &&
      now - this.lastSweep >= (this.deps.sweepIntervalMs ?? SWEEP_INTERVAL_MS)
    ) {
      this.lastSweep = now;
      result.retired = await this.deps.sweepRevokedConnections();
    }
    if (now - this.lastPrune >= PRUNE_INTERVAL_MS) {
      this.lastPrune = now;
      await this.deps.writer.pruneMcpEvents({ now, limit: 500 });
    }
    const claimed = await this.deps.writer.claimWebhookDeliveries({ now, limit: CLAIM_LIMIT });
    result.claimed = claimed.length;
    for (let index = 0; index < claimed.length; index += CONCURRENCY) {
      const batch = claimed.slice(index, index + CONCURRENCY);
      const outcomes = await Promise.all(batch.map((delivery) => this.send(delivery)));
      for (const [position, outcome] of outcomes.entries()) {
        if (outcome.kind === "delivered") result.delivered += 1;
        else if (outcome.kind === "held") result.held += 1;
        else result.failed += 1;
        const settledAt = this.now();
        const settled = await this.deps.writer.settleWebhookDelivery({
          deliveryId: batch[position]!.deliveryId,
          attempts: batch[position]!.attempts,
          outcome,
          now: settledAt,
          ...(this.deps.timing ? { timing: this.deps.timing } : {}),
        });
        const suspended = settled.suspended;
        if (suspended?.watchId) {
          await this.tellSuspended({
            watchId: suspended.watchId,
            hookId: suspended.subscriptionId,
            at: settledAt,
          });
        }
      }
    }
    if (result.failed > 0) {
      this.log.info(
        `MCP event delivery: ${result.delivered} delivered, ${result.failed} failed of ${result.claimed}`,
      );
    }
    return result;
  }

  private async tellSuspended(suspension: WatchHookSuspension): Promise<void> {
    const { watchId } = suspension;
    this.log.info(`The hook of watch ${watchId} is suspended after a day of failed deliveries`);
    try {
      await this.deps.onWatchHookSuspended?.(suspension);
    } catch (error) {
      this.log.warn(
        `Could not tell the owner that the hook of watch ${watchId} is suspended: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async send(delivery: ClaimedWebhookDelivery): Promise<WebhookAttemptOutcome> {
    try {
      return await this.post(delivery);
    } catch (error) {
      // One message that cannot be built or sent is that message's failure,
      // never the batch's: it retries and is given up on like any other.
      this.log.warn(
        `MCP event delivery ${delivery.deliveryId} could not be sent: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { kind: "failed", failure: "connection_refused", requestSent: false };
    }
  }

  private async post(delivery: ClaimedWebhookDelivery): Promise<WebhookAttemptOutcome> {
    let held = false;
    const authorizeSend = () => {
      const allowed = this.deps.isEnabled() && this.deps.maySend(delivery);
      if (!allowed) held = true;
      return allowed;
    };
    if (!authorizeSend()) return { kind: "held" };
    if (delivery.hook?.format === "claude_task") {
      if (delivery.message.kind !== "event" || delivery.hook.token === undefined) {
        return { kind: "failed", failure: "connection_refused", requestSent: false };
      }
      const data = delivery.message.event.data;
      const request = claudeTaskRequest(
        delivery.hook.token,
        claudeTaskFiringText({
          watchId: delivery.hook.watchId,
          firingId: typeof data["firingId"] === "string" ? data["firingId"] : "",
          label: typeof data["label"] === "string" ? data["label"] : null,
          purpose: delivery.hook.purpose,
        }),
      );
      const result = await this.deps.transport.post(delivery.url, request.headers, request.body, {
        ownerEntered: false,
        authorizeSend,
      });
      return held ? { kind: "held" } : attemptOutcome(result);
    }
    const body = JSON.stringify(webhookBody(delivery, this.now()));
    const timestamp = Math.floor(this.now() / 1000);
    const result = await this.deps.transport.post(
      delivery.url,
      {
        "webhook-id": delivery.webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook({
          secrets: delivery.secrets,
          webhookId: delivery.webhookId,
          timestampSeconds: timestamp,
          body,
        }),
        "X-MCP-Subscription-Id": delivery.subscriptionId,
      },
      body,
      { ownerEntered: delivery.ownerEntered, authorizeSend },
    );
    return held ? { kind: "held" } : attemptOutcome(result);
  }
}

/** A transport result in the outbox's terms. */
function attemptOutcome(result: WebhookPostResult): WebhookAttemptOutcome {
  if (result.ok) return { kind: "delivered" };
  return {
    kind: "failed",
    failure: result.failure,
    ...(result.status === undefined ? {} : { status: result.status }),
    ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
    ...(result.requestSent === undefined ? {} : { requestSent: result.requestSent }),
  };
}

/**
 * The body one delivery POSTs: an event occurrence with its safe-to-persist
 * cursor, or a control envelope.
 */
export function webhookBody(
  delivery: ClaimedWebhookDelivery,
  now: number,
): Record<string, unknown> {
  if (delivery.message.kind === "control") return delivery.message.body;
  return {
    ...occurrence(delivery.message.event),
    cursor: encodeCursor({ sequence: delivery.message.cursor, issuedAt: now }),
  };
}

/** What one delivery test did at one webhook. */
export interface WebhookTestResult {
  host: string;
  delivered: boolean;
  /** Why not, in the outbox's failure vocabulary, with the HTTP status when there was one. */
  failure?: string;
  status?: number;
}

/**
 * Send one signed test of `watchId`'s event to a webhook, now, and report what
 * the receiver did. The event is shaped exactly like a firing, marked `test`,
 * with a firing id no stored firing has; nothing is logged or retried. A
 * Claude task is sent a message saying it is a test, naming no firing.
 */
export async function sendWebhookTest(
  transport: WebhookTransport,
  target: WebhookTestTarget,
  input: {
    watchId: string;
    condition: string;
    label: string | null;
    /** The keeper the test names, as a firing of its watch would. */
    agent?: { person: string; agent: string; thread: string | null } | null;
    now: number;
  },
): Promise<WebhookTestResult> {
  if (target.hook?.format === "claude_task") return sendClaudeTaskTest(transport, target, input);
  const firingId = `${TEST_FIRING_PREFIX}${randomBytes(12).toString("base64url")}`;
  const body = JSON.stringify({
    eventId: `evt_${firingId}`,
    name: WATCH_FIRED_EVENT,
    timestamp: new Date(input.now).toISOString(),
    data: {
      watchId: input.watchId,
      firingId,
      firedAt: new Date(input.now).toISOString(),
      condition: input.condition,
      label: input.label,
      matchCount: 0,
      ...(input.agent
        ? { person: input.agent.person, agent: input.agent.agent, thread: input.agent.thread }
        : {}),
      test: true,
    },
    cursor: encodeCursor({ sequence: target.cursor, issuedAt: input.now }),
  });
  const webhookId = newWebhookMessageId("test");
  const timestamp = Math.floor(input.now / 1000);
  let host: string;
  try {
    host = new URL(target.url).host;
  } catch {
    return { host: "an unreadable address", delivered: false, failure: "connection_refused" };
  }
  try {
    const result = await transport.post(
      target.url,
      {
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signWebhook({
          secrets: target.secrets,
          webhookId,
          timestampSeconds: timestamp,
          body,
        }),
        "X-MCP-Subscription-Id": target.subscriptionId,
      },
      body,
      { ownerEntered: target.ownerEntered },
    );
    if (result.ok) return { host, delivered: true };
    return {
      host,
      delivered: false,
      failure: result.failure,
      ...(result.status === undefined ? {} : { status: result.status }),
    };
  } catch {
    return { host, delivered: false, failure: "connection_refused" };
  }
}

async function sendClaudeTaskTest(
  transport: WebhookTransport,
  target: WebhookTestTarget,
  input: { watchId: string; label: string | null },
): Promise<WebhookTestResult> {
  let host: string;
  try {
    host = new URL(target.url).host;
  } catch {
    return { host: "an unreadable address", delivered: false, failure: "connection_refused" };
  }
  if (target.hook?.token === undefined) {
    return { host, delivered: false, failure: "connection_refused" };
  }
  const request = claudeTaskRequest(
    target.hook.token,
    claudeTaskTestText({ watchId: input.watchId, label: input.label }),
  );
  try {
    const result = await transport.post(target.url, request.headers, request.body, {
      ownerEntered: false,
    });
    if (result.ok) return { host, delivered: true };
    return {
      host,
      delivered: false,
      failure: result.failure,
      ...(result.status === undefined ? {} : { status: result.status }),
    };
  } catch {
    return { host, delivered: false, failure: "connection_refused" };
  }
}
