// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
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
    hook: null,
    dialect: "mcp",
    webhookId: "msg_fixture",
    attempts: 1,
    message: {
      kind: "event",
      event: {
        sequence: 7,
        eventId: "evt_firing-1",
        firingId: "firing-1",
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
        return { suspended: null };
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
    maySend: () => true,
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

describe("delivering to a watch's own hook", () => {
  const TOKEN = "sk-example-delivery-token-0123456789";
  const TRIGGER = "https://api.anthropic.com/v1/claude_code/routines/trig_01Delivery/fire";

  function taskDelivery(): ClaimedWebhookDelivery {
    return claimed({
      url: TRIGGER,
      ownerEntered: false,
      secrets: [],
      hook: {
        format: "claude_task",
        watchId: "watch-1",
        purpose: "Tell me when a parcel ships",
        token: TOKEN,
      },
    });
  }

  it("fires a Claude task with its token and a message of ids, and never logs the token", async () => {
    const output: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        output.push(args.map(String).join(" "));
      }),
    );
    try {
      const { drain, posts, settled } = service({
        deliveries: [taskDelivery()],
        reply: { ok: false, failure: "http_5xx", status: 500, requestSent: true },
      });
      await drain.drainOnce();
      const [post] = posts;
      expect(post!.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
      const text = (JSON.parse(post!.body) as { text: string }).text;
      expect(text).toContain("watch-1");
      expect(text).toContain('firingId "firing-1"');
      expect(text).toContain("ask_omnesis");
      // Nothing the watch saw: the event's own fields beyond its ids stay out.
      expect(text).not.toContain("matchCount");
      expect(settled[0]?.outcome).toEqual({
        kind: "failed",
        failure: "http_5xx",
        status: 500,
        requestSent: true,
      });
      expect(output.join("\n")).not.toContain(TOKEN);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("tells the owner once when a settle suspends a watch's hook", async () => {
    const told: Array<{ watchId: string; hookId: string; at: number }> = [];
    const drain = new McpEventDeliveryService({
      writer: {
        claimWebhookDeliveries: async () => [taskDelivery()],
        settleWebhookDelivery: async () => ({
          suspended: { subscriptionId: "whook_1", grantId: "grant-a", watchId: "watch-1" },
        }),
        pruneMcpEvents: async () => 0,
      },
      transport: {
        acceptsUrl: () => true,
        post: async () => ({ ok: false, failure: "http_4xx", status: 429, requestSent: true }),
      },
      maySend: () => true,
      isEnabled: () => true,
      onWatchHookSuspended: async (suspension) => {
        told.push(suspension);
      },
      now: () => NOW,
    });
    await drain.drainOnce();
    expect(told).toEqual([{ watchId: "watch-1", hookId: "whook_1", at: NOW }]);
  });

  it("does not tell the owner about a suspended webhook that is no watch's hook", async () => {
    const told: string[] = [];
    const drain = new McpEventDeliveryService({
      writer: {
        claimWebhookDeliveries: async () => [claimed()],
        settleWebhookDelivery: async () => ({
          suspended: { subscriptionId: "sub_fixture", grantId: "grant-a", watchId: null },
        }),
        pruneMcpEvents: async () => 0,
      },
      transport: {
        acceptsUrl: () => true,
        post: async () => ({ ok: false, failure: "http_5xx", status: 503, requestSent: true }),
      },
      maySend: () => true,
      isEnabled: () => true,
      onWatchHookSuspended: async (suspension) => {
        told.push(suspension.watchId);
      },
      now: () => NOW,
    });
    await drain.drainOnce();
    expect(told).toEqual([]);
  });

  it("records a request that could not be sent as never having left", async () => {
    const drain = new McpEventDeliveryService({
      writer: {
        claimWebhookDeliveries: async () => [taskDelivery()],
        settleWebhookDelivery: async (settle) => {
          outcomes.push(settle.outcome);
          return { suspended: null };
        },
        pruneMcpEvents: async () => 0,
      },
      transport: {
        acceptsUrl: () => true,
        post: async () => {
          throw new Error("socket setup failed");
        },
      },
      maySend: () => true,
      isEnabled: () => true,
      now: () => NOW,
    });
    const outcomes: WebhookAttemptOutcome[] = [];
    await drain.drainOnce();
    expect(outcomes[0]).toMatchObject({ kind: "failed", requestSent: false });
  });
});
