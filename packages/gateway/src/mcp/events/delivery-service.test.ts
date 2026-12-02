// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { McpEventDeliveryService, webhookBody } from "./delivery-service.js";
import { decodeCursor, WATCH_FIRED_EVENT } from "./protocol.js";
import type { ClaimedWebhookDelivery, WebhookAttemptOutcome } from "./store.js";
import type { WebhookPostResult } from "./webhook-transport.js";

const NOW = 1_800_000_000_000;
const SECRET = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;

function claimed(overrides: Partial<ClaimedWebhookDelivery> = {}): ClaimedWebhookDelivery {
  return {
    deliveryId: "delivery-1",
    subscriptionId: "sub_fixture",
    url: "https://hooks.example.com/omnesis",
    ownerEntered: false,
    secrets: [SECRET],
    dialect: "mcp",
    webhookId: "msg_fixture",
    attempts: 1,
    message: {
      kind: "event",
      event: {
        sequence: 7,
        eventId: "evt_firing-1",
        name: WATCH_FIRED_EVENT,
        watchId: "watch-1",
        occurredAt: NOW,
        data: { watchId: "watch-1", firingId: "firing-1", matchCount: 2 },
      },
      cursor: 6,
    },
    ...overrides,
  };
}

function service(input: {
  deliveries: ClaimedWebhookDelivery[];
  reply: WebhookPostResult;
  enabled?: boolean;
}) {
  const posts: Array<{ headers: Record<string, string>; body: string }> = [];
  const settled: Array<{ deliveryId: string; outcome: WebhookAttemptOutcome }> = [];
  let swept = 0;
  const drain = new McpEventDeliveryService({
    writer: {
      claimWebhookDeliveries: async () => input.deliveries,
      settleWebhookDelivery: async (settle) => {
        settled.push(settle);
      },
      pruneMcpEvents: async () => 0,
    },
    transport: {
      acceptsUrl: () => true,
      post: async (_url, headers, body) => {
        posts.push({ headers, body });
        return input.reply;
      },
    },
    isEnabled: () => input.enabled ?? true,
    sweepRevokedConnections: async () => {
      swept += 1;
      return 0;
    },
    now: () => NOW,
  });
  return { drain, posts, settled, swept: () => swept };
}

describe("the MCP event delivery drain", () => {
  it("signs and posts one event per message and records the acknowledgement", async () => {
    const { drain, posts, settled, swept } = service({
      deliveries: [claimed()],
      reply: { ok: true, status: 204, body: Buffer.alloc(0) },
    });
    expect(await drain.drainOnce()).toMatchObject({ claimed: 1, delivered: 1, failed: 0 });
    expect(swept()).toBe(1);
    const [post] = posts;
    expect(post!.headers).toMatchObject({
      "webhook-id": "msg_fixture",
      "webhook-timestamp": String(NOW / 1000),
      "X-MCP-Subscription-Id": "sub_fixture",
    });
    expect(post!.headers["webhook-signature"]).toMatch(/^v1,/u);
    const body = JSON.parse(post!.body) as Record<string, unknown>;
    expect(body).toMatchObject({
      eventId: "evt_firing-1",
      name: WATCH_FIRED_EVENT,
      timestamp: new Date(NOW).toISOString(),
      data: { firingId: "firing-1" },
    });
    expect(decodeCursor(String(body["cursor"]))?.sequence).toBe(6);
    expect(settled).toEqual([
      { deliveryId: "delivery-1", attempts: 1, outcome: { kind: "delivered" }, now: NOW },
    ]);
  });

  it("passes a failure's category and status to the store", async () => {
    const { drain, settled } = service({
      deliveries: [claimed()],
      reply: { ok: false, failure: "http_4xx", status: 410 },
    });
    expect(await drain.drainOnce()).toMatchObject({ delivered: 0, failed: 1 });
    expect(settled[0]?.outcome).toEqual({ kind: "failed", failure: "http_4xx", status: 410 });
  });

  it("sends a control envelope as it is", () => {
    const control = claimed({
      message: {
        kind: "control",
        body: { type: "terminated", error: { code: -32024, message: "Forbidden" } },
      },
    });
    expect(webhookBody(control, NOW)).toEqual({
      type: "terminated",
      error: { code: -32024, message: "Forbidden" },
    });
  });

  it("does nothing while watches are off", async () => {
    const { drain, posts } = service({
      deliveries: [claimed()],
      reply: { ok: true, status: 200, body: Buffer.alloc(0) },
      enabled: false,
    });
    expect(await drain.drainOnce()).toMatchObject({ claimed: 0 });
    expect(posts).toHaveLength(0);
  });

  it("sends nothing to a connection's hook while watches are off either", async () => {
    const hookDelivery = claimed({
      url: "http://hooks.internal.example/omnesis",
      ownerEntered: true,
    });
    const off = service({
      deliveries: [hookDelivery],
      reply: { ok: true, status: 204, body: Buffer.alloc(0) },
      enabled: false,
    });
    expect(await off.drain.drainOnce()).toMatchObject({ claimed: 0 });
    expect(off.posts).toHaveLength(0);
    const on = service({
      deliveries: [hookDelivery],
      reply: { ok: true, status: 204, body: Buffer.alloc(0) },
    });
    expect(await on.drain.drainOnce()).toMatchObject({ delivered: 1 });
  });
});
