// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, type Logger } from "@omnesis/core";
import { encodeCursor } from "./protocol.js";
import { occurrence } from "./server.js";
import { signWebhook } from "./webhook-signing.js";
import type { ClaimedWebhookDelivery, WebhookAttemptOutcome } from "./store.js";
import type { WebhookTransport } from "./webhook-transport.js";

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
  }): Promise<void>;
  pruneMcpEvents(input: { now: number; limit: number }): Promise<number>;
}

export interface McpEventDeliveryServiceDeps {
  writer: McpEventDeliveryWriter;
  transport: WebhookTransport;
  /** Whether watches for connections are switched on at all. */
  isEnabled(): boolean;
  /**
   * Retire the watches and webhooks of connections whose access ended.
   * Returns how many it retired.
   */
  sweepRevokedConnections?(): Promise<number>;
  /** How often the revocation sweep runs; a minute unless a test shortens it. */
  sweepIntervalMs?: number;
  log?: Logger;
  now?(): number;
}

export interface McpEventDrainResult {
  claimed: number;
  delivered: number;
  failed: number;
  retired: number;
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
    const result: McpEventDrainResult = { claimed: 0, delivered: 0, failed: 0, retired: 0 };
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
        else result.failed += 1;
        await this.deps.writer.settleWebhookDelivery({
          deliveryId: batch[position]!.deliveryId,
          attempts: batch[position]!.attempts,
          outcome,
          now: this.now(),
        });
      }
    }
    if (result.failed > 0) {
      this.log.info(
        `MCP event delivery: ${result.delivered} delivered, ${result.failed} failed of ${result.claimed}`,
      );
    }
    return result;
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
      return { kind: "failed", failure: "connection_refused" };
    }
  }

  private async post(delivery: ClaimedWebhookDelivery): Promise<WebhookAttemptOutcome> {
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
    );
    if (result.ok) return { kind: "delivered" };
    return {
      kind: "failed",
      failure: result.failure,
      ...(result.status === undefined ? {} : { status: result.status }),
      ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
    };
  }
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
