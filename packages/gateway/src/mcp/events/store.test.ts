// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import {
  beginAnswerTask,
  completeAnswerTask,
  digestCandidate,
  resolvePrivacyApproval,
} from "../../privacy/store.js";
import {
  claimWebhookDeliveries,
  keeperEventsAfter,
  DELIVERY_RETRY_WINDOW_MS,
  DROP_SUSPENDED_AFTER_MS,
  MAX_WEBHOOKS_PER_CONNECTION,
  MCP_EVENT_RETENTION_MS,
  pruneMcpEvents,
  readWebhook,
  recentlyVerified,
  resolveStart,
  retryDelay,
  SECRET_ROTATION_GRACE_MS,
  settleWebhookDelivery,
  subscribeWebhook,
  SUSPEND_AFTER_MS,
  unsubscribeWebhook,
  watermarkOf,
  type WebhookSubscribeInput,
} from "./store.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import { recordWatchLifecycle, watchFiringEstimate, WATCH_LIFECYCLE_EVENT } from "./lifecycle.js";
import { ANSWER_DECIDED_EVENT, recordAnswerDecided } from "./answer-decided.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

let db: Db;

/**
 * Plant a grant and its principal, and logged events, directly: these tests
 * are about the event store, not how watches fire into it.
 */
function grant(id: string, revoked = false): void {
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES (?, ?, 'interactive', ?, ?, NULL)",
  ).run(`principal-${id}`, "events-agent", NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, `principal-${id}`, "Northstar", NOW, NOW, revoked ? NOW : null);
  db.prepare(
    `INSERT INTO access_grant_capabilities
    (grant_id, capability, source_mode, source_ids, release_mode, watches)
    VALUES (?, 'answer', 'all', '[]', 'unreviewed', 'policy')`,
  ).run(id);
}

let firingCounter = 0;
function logEvent(
  grantId: string,
  watchId: string,
  createdAt = NOW,
  blocked = false,
  subscriptionId = "sub-anchor",
): number {
  db.prepare(
    `INSERT OR IGNORE INTO subscriptions
    (id, access_grant_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at)
    VALUES (?, ?, ?, 'workflow-1', ?, ?, 'active', ?, ?)`,
  ).run(
    subscriptionId,
    grantId,
    `access-grant:${grantId}`,
    subscriptionId,
    subscriptionId,
    NOW,
    NOW,
  );
  firingCounter += 1;
  const firingId = `firing-${firingCounter}`;
  db.prepare(
    `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at)
     VALUES (?, ?, 1, 'workflow-1', ?, ?, ?)`,
  ).run(firingId, subscriptionId, firingId, blocked ? "blocked" : "pending", createdAt);
  return Number(
    db
      .prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        grantId,
        WATCH_FIRED_EVENT,
        `evt_${firingId}`,
        subscriptionId,
        firingId,
        watchId,
        JSON.stringify({ watchId, firingId, condition: "A flight change email arrives" }),
        createdAt,
        createdAt,
      ).lastInsertRowid,
  );
}

/** Plant a watch kept by one agent of an agent host. */
function watchKeptBy(subscriptionId: string, agent: string): void {
  db.prepare(
    `INSERT INTO subscriptions
       (id, integration_device_id, owner_id, workflow_id, client_request_id,
        request_fingerprint, status, created_at, updated_at,
        host_issuer, host_person, host_agent)
     VALUES (?, 'device-host', 'owner-host', 'workflow-1', ?, ?, 'active', ?, ?,
             'https://host.example.com', 'person:maya', ?)`,
  ).run(subscriptionId, subscriptionId, subscriptionId, NOW, NOW, agent);
}

function enqueueFor(subscriptionId: string, sequence: number): void {
  db.prepare(
    `INSERT INTO mcp_event_deliveries (id, event_subscription_id, event_sequence, kind, webhook_id, status, next_attempt_at, created_at)
     VALUES (?, ?, ?, 'event', ?, 'pending', ?, ?)`,
  ).run(`d-${subscriptionId}-${sequence}`, subscriptionId, sequence, `msg_${sequence}`, NOW, NOW);
}

function subscribe(overrides: Partial<WebhookSubscribeInput> = {}) {
  return subscribeWebhook(db, {
    id: "sub_one",
    grantId: "grant-a",
    principalId: "principal-grant-a",
    credentialId: "cred-a",
    agent: null,
    name: WATCH_FIRED_EVENT,
    argumentsJson: "{}",
    watchId: null,
    url: "https://hooks.example.com/omnesis",
    secret: SECRET,
    dialect: "mcp",
    cursor: null,
    ttlMs: undefined,
    verifiedAt: NOW,
    now: NOW,
    ...overrides,
  });
}

beforeEach(() => {
  firingCounter = 0;
  db = new Database(":memory:");
  runSchemaSetup(db);
  // The firing rows above reference an anchor these tests never create.
  db.pragma("foreign_keys = OFF");
  grant("grant-a");
  grant("grant-b");
});

afterEach(() => db.close());

describe("where a webhook starts", () => {
  it("reports a gap for a cursor older than retention or overtaken by maxAgeMs", () => {
    const old = logEvent("grant-a", "watch-1", NOW - MCP_EVENT_RETENTION_MS - 1000);
    const recent = logEvent("grant-a", "watch-1", NOW - 1000);
    expect(
      resolveStart(db, {
        cursor: { sequence: 0, issuedAt: NOW - MCP_EVENT_RETENTION_MS - 5000 },
        now: NOW,
      }),
    ).toEqual({ start: old, truncated: true });
    expect(
      resolveStart(db, {
        cursor: { sequence: 0, issuedAt: NOW - 10_000 },
        maxAgeMs: 5000,
        now: NOW,
      }),
    ).toEqual({ start: old, truncated: true });
    expect(resolveStart(db, { cursor: { sequence: old, issuedAt: NOW }, now: NOW })).toEqual({
      start: old,
      truncated: false,
    });
    expect(resolveStart(db, { cursor: null, now: NOW }).start).toBe(recent);
    // A cursor ahead of the log, kept across a restore from an older backup,
    // starts at the head rather than skipping what is logged next.
    expect(
      resolveStart(db, { cursor: { sequence: recent + 50, issuedAt: NOW }, now: NOW }),
    ).toEqual({ start: recent, truncated: false });
  });
});

describe("webhook subscriptions", () => {
  it("refuses a revoked connection and caps live webhooks per connection", () => {
    grant("grant-gone", true);
    expect(subscribe({ grantId: "grant-gone" })).toEqual({ outcome: "forbidden" });
    for (let index = 0; index < MAX_WEBHOOKS_PER_CONNECTION; index += 1) {
      expect(
        subscribe({ id: `sub_${index}`, url: `https://hooks.example.com/${index}` }).outcome,
      ).toBe("subscribed");
    }
    expect(subscribe({ id: "sub_extra", url: "https://hooks.example.com/extra" })).toEqual({
      outcome: "limit",
    });
  });

  it("starts from now, or replays from a cursor into the outbox", () => {
    const before = logEvent("grant-a", "watch-1");
    const fresh = subscribe();
    expect(fresh).toMatchObject({ outcome: "subscribed", watermark: before, truncated: false });
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_event_deliveries").get()).toEqual({ n: 0 });

    const replayed = subscribe({
      id: "sub_two",
      url: "https://hooks.example.com/two",
      cursor: { sequence: 0, issuedAt: NOW },
      dialect: "chatgpt",
    });
    expect(replayed).toMatchObject({ outcome: "subscribed", watermark: 0 });
    const delivery = db
      .prepare<[], { webhook_id: string }>(
        "SELECT webhook_id FROM mcp_event_deliveries WHERE event_subscription_id = 'sub_two'",
      )
      .get();
    // ChatGPT expects the webhook-id to be the event id.
    expect(delivery?.webhook_id).toBe("evt_firing-1");
  });

  it("replays to an agent's webhook only the events of the watches that agent keeps", () => {
    watchKeptBy("sub-planner", "instance:planner");
    watchKeptBy("sub-scribe", "instance:scribe");
    const own = logEvent("grant-a", "watch-planner", NOW, false, "sub-planner");
    logEvent("grant-a", "watch-scribe", NOW, false, "sub-scribe");
    logEvent("grant-a", "watch-unkept");

    subscribe({
      id: "sub_planner",
      agent: {
        issuer: "https://host.example.com",
        person: "person:maya",
        agent: "instance:planner",
      },
      cursor: { sequence: 0, issuedAt: NOW },
    });
    const replayed = db
      .prepare<[], { event_sequence: number }>(
        "SELECT event_sequence FROM mcp_event_deliveries WHERE event_subscription_id = 'sub_planner'",
      )
      .all();
    expect(replayed).toEqual([{ event_sequence: own }]);
  });

  it("refreshes in place, rotates the secret and reactivates suspended delivery", () => {
    subscribe();
    db.prepare(
      "UPDATE mcp_event_subscriptions SET active = 0, failed_since = ? WHERE id = 'sub_one'",
    ).run(NOW - 100);
    const rotated = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
    const refreshed = subscribe({ secret: rotated, now: NOW + 1000, ttlMs: null });
    expect(refreshed).toMatchObject({
      outcome: "subscribed",
      refreshBefore: null,
      deliveryStatus: { active: false },
    });
    const row = readWebhook(db, "sub_one")!;
    expect(row.secret).toBe(rotated);
    expect(row.active).toBe(1);
  });

  it("knows which endpoints were verified recently, and unsubscribes", () => {
    subscribe();
    expect(recentlyVerified(db, "grant-a", "https://hooks.example.com/omnesis", NOW + 1000)).toBe(
      true,
    );
    expect(recentlyVerified(db, "grant-b", "https://hooks.example.com/omnesis", NOW + 1000)).toBe(
      false,
    );
    expect(unsubscribeWebhook(db, { id: "sub_one", grantId: "grant-b", now: NOW })).toBe(false);
    expect(unsubscribeWebhook(db, { id: "sub_one", grantId: "grant-a", now: NOW })).toBe(true);
    expect(unsubscribeWebhook(db, { id: "sub_one", grantId: "grant-a", now: NOW })).toBe(false);
  });
});

describe("the webhook outbox", () => {
  it("claims due messages with a cursor that never passes an unacknowledged event", () => {
    subscribe();
    const first = logEvent("grant-a", "watch-1");
    const second = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", first);
    enqueueFor("sub_one", second);
    const claimed = claimWebhookDeliveries(db, { now: NOW, limit: 10 });
    expect(claimed).toHaveLength(2);
    for (const delivery of claimed) {
      expect(delivery.message.kind === "event" && delivery.message.cursor).toBe(first - 1);
    }
    // Claimed rows are not handed out twice while their claim holds.
    expect(claimWebhookDeliveries(db, { now: NOW + 1000, limit: 10 })).toHaveLength(0);
    settleWebhookDelivery(db, {
      deliveryId: claimed[0]!.deliveryId,
      attempts: claimed[0]!.attempts,
      outcome: { kind: "delivered" },
      now: NOW,
    });
    expect(watermarkOf(db, "sub_one", "grant-a")).toBe(second - 1);
    settleWebhookDelivery(db, {
      deliveryId: claimed[1]!.deliveryId,
      attempts: claimed[1]!.attempts,
      outcome: { kind: "delivered" },
      now: NOW,
    });
    expect(watermarkOf(db, "sub_one", "grant-a")).toBe(second);
  });

  it("retries with backoff, gives up after the window, and abandons 410 at once", () => {
    subscribe();
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_5xx", status: 503 },
      now: NOW,
    });
    expect(claimWebhookDeliveries(db, { now: NOW + 1000, limit: 1 })).toHaveLength(0);
    const [retry] = claimWebhookDeliveries(db, { now: NOW + 60_000, limit: 1 });
    expect(retry?.attempts).toBe(2);
    settleWebhookDelivery(db, {
      deliveryId: retry!.deliveryId,
      attempts: retry!.attempts,
      outcome: { kind: "failed", failure: "timeout" },
      now: NOW + DELIVERY_RETRY_WINDOW_MS,
    });
    expect(
      db.prepare("SELECT status FROM mcp_event_deliveries WHERE id = ?").get(retry!.deliveryId),
    ).toEqual({ status: "abandoned" });

    const gone = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", gone);
    const [refused] = claimWebhookDeliveries(db, { now: NOW + DELIVERY_RETRY_WINDOW_MS, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: refused!.deliveryId,
      attempts: refused!.attempts,
      outcome: { kind: "failed", failure: "http_4xx", status: 410 },
      now: NOW + DELIVERY_RETRY_WINDOW_MS,
    });
    expect(
      db.prepare("SELECT status FROM mcp_event_deliveries WHERE id = ?").get(refused!.deliveryId),
    ).toEqual({ status: "abandoned" });
  });

  it("waits as long as Retry-After asks, between the planned delay and twice it", () => {
    expect(retryDelay(1)).toBe(30_000);
    expect(retryDelay(1, 1_000)).toBe(30_000);
    expect(retryDelay(1, 45_000)).toBe(45_000);
    expect(retryDelay(1, 3_600_000)).toBe(60_000);
    expect(retryDelay(9, 3_600_000)).toBe(600_000);

    subscribe();
    enqueueFor("sub_one", logEvent("grant-a", "watch-1"));
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_4xx", status: 429, retryAfterMs: 50_000 },
      now: NOW,
    });
    expect(claimWebhookDeliveries(db, { now: NOW + 49_000, limit: 1 })).toHaveLength(0);
    expect(claimWebhookDeliveries(db, { now: NOW + 50_000, limit: 1 })).toHaveLength(1);
  });

  it("signs with the old secret too for a day after rotation", () => {
    subscribe();
    const rotated = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
    subscribe({ secret: rotated, now: NOW, ttlMs: null });
    enqueueFor("sub_one", logEvent("grant-a", "watch-1"));
    const [within] = claimWebhookDeliveries(db, {
      now: NOW + SECRET_ROTATION_GRACE_MS - 1,
      limit: 1,
    });
    expect(within!.secrets).toHaveLength(2);
    expect(within!.secrets[0]).toBe(rotated);
    db.prepare("UPDATE mcp_event_deliveries SET status = 'pending', claim_expires_at = NULL").run();
    const [after] = claimWebhookDeliveries(db, { now: NOW + SECRET_ROTATION_GRACE_MS, limit: 1 });
    expect(after!.secrets).toEqual([rotated]);
  });

  it("suspends a webhook that keeps failing, and holds its messages", () => {
    subscribe();
    db.prepare(
      "UPDATE mcp_event_subscriptions SET failed_since = ?, last_failure_at = ? WHERE id = 'sub_one'",
    ).run(NOW - SUSPEND_AFTER_MS - 1, NOW - 60_000);
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "connection_refused" },
      now: NOW,
    });
    expect(readWebhook(db, "sub_one")?.active).toBe(0);
    expect(claimWebhookDeliveries(db, { now: NOW + 10 * 60_000, limit: 1 })).toHaveLength(0);
  });

  it("holds events for a revoked connection, ends lapsed webhooks, and cancels withdrawn firings", () => {
    subscribe({ ttlMs: 5 * 60_000 });
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    db.prepare("UPDATE access_grants SET revoked_at = ? WHERE id = 'grant-a'").run(NOW);
    expect(claimWebhookDeliveries(db, { now: NOW, limit: 5 })).toHaveLength(0);

    expect(claimWebhookDeliveries(db, { now: NOW + 10 * 60_000, limit: 5 })).toHaveLength(0);
    expect(readWebhook(db, "sub_one")?.terminated_at).toBe(NOW + 10 * 60_000);
    expect(
      db.prepare("SELECT status FROM mcp_event_deliveries WHERE event_sequence = ?").get(sequence),
    ).toEqual({ status: "cancelled" });
  });

  it("prunes old events and settled messages", () => {
    logEvent("grant-a", "watch-1", NOW - MCP_EVENT_RETENTION_MS - 1);
    logEvent("grant-a", "watch-1", NOW);
    expect(pruneMcpEvents(db, { now: NOW, limit: 100 })).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_events").get()).toEqual({ n: 1 });
  });

  it("ignores a settle for a claim that was taken over", () => {
    subscribe();
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    const [first] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    const [second] = claimWebhookDeliveries(db, { now: NOW + 61_000, limit: 1 });
    expect(second?.attempts).toBe(2);
    settleWebhookDelivery(db, {
      deliveryId: first!.deliveryId,
      attempts: first!.attempts,
      outcome: { kind: "failed", failure: "timeout" },
      now: NOW + 62_000,
    });
    expect(
      db.prepare("SELECT status FROM mcp_event_deliveries WHERE id = ?").get(first!.deliveryId),
    ).toEqual({ status: "claimed" });
  });

  it("does not count an endpoint's deliberate refusal against its health", () => {
    subscribe();
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_4xx", status: 413 },
      now: NOW,
    });
    expect(readWebhook(db, "sub_one")).toMatchObject({ failed_since: null, last_error: null });
  });

  it("starts a new failure streak after a quiet day instead of suspending", () => {
    subscribe();
    db.prepare(
      "UPDATE mcp_event_subscriptions SET failed_since = ?, last_failure_at = ? WHERE id = 'sub_one'",
    ).run(NOW - 8 * SUSPEND_AFTER_MS, NOW - 8 * SUSPEND_AFTER_MS);
    const sequence = logEvent("grant-a", "watch-1");
    enqueueFor("sub_one", sequence);
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 1 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_5xx", status: 502 },
      now: NOW,
    });
    expect(readWebhook(db, "sub_one")).toMatchObject({ active: 1, failed_since: NOW });
  });

  it("drops a no-expiry webhook suspended for a week, with a terminated envelope", () => {
    subscribe({ ttlMs: null });
    db.prepare(
      "UPDATE mcp_event_subscriptions SET active = 0, suspended_at = ? WHERE id = 'sub_one'",
    ).run(NOW - DROP_SUSPENDED_AFTER_MS - 1);
    const claimed = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    expect(readWebhook(db, "sub_one")?.terminated_reason).toBe("delivery failing");
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.message).toMatchObject({ kind: "control", body: { type: "terminated" } });
  });

  it("replays at most its ceiling and reports the skip", () => {
    const sequences: number[] = [];
    for (let index = 0; index < 502; index += 1) sequences.push(logEvent("grant-a", "watch-1"));
    const result = subscribe({ cursor: { sequence: 0, issuedAt: NOW } });
    expect(result).toMatchObject({ outcome: "subscribed", truncated: true });
    const queued = db
      .prepare<[], { first: number; count: number }>(
        "SELECT MIN(event_sequence) AS first, COUNT(*) AS count FROM mcp_event_deliveries",
      )
      .get();
    expect(queued).toEqual({ first: sequences[2], count: 500 });
  });
});

describe("lifecycle replay evidence boundary", () => {
  const estimate = {
    perDay: 37.625,
    basis: "nominations" as const,
    samples: [{ seq: 724 }],
    unavailableRevisions: 2,
    shortWindowDays: 0.25,
  };
  it("persists owner evidence without putting it in a lifecycle event", () => {
    recordWatchLifecycle(db, {
      grantId: "grant-a",
      agent: null,
      watchId: "watch-private",
      state: "compiled",
      label: "Planning memos",
      firingEstimate: estimate,
      now: NOW,
    });
    expect(watchFiringEstimate(db, "watch-private")).toEqual(estimate);
    const [raw] = db
      .prepare("SELECT data_json FROM mcp_events WHERE watch_id = ?")
      .all("watch-private") as { data_json: string }[];
    expect(JSON.parse(raw!.data_json)).toEqual({
      watchId: "watch-private",
      state: "compiled",
      label: "Planning memos",
    });
  });
  it("names a watch by its earlier label when a transition carries none", () => {
    const record = (state: "approved" | "ended", label: string | null) =>
      recordWatchLifecycle(db, {
        grantId: "grant-a",
        agent: null,
        watchId: "watch-named",
        state,
        label,
        now: NOW,
      });
    record("ended", null);
    record("approved", "Planning memos");
    record("ended", null);
    record("ended", "");
    const labels = (
      db
        .prepare("SELECT data_json FROM mcp_events WHERE watch_id = ? ORDER BY sequence")
        .all("watch-named") as { data_json: string }[]
    ).map((row) => (JSON.parse(row.data_json) as { label: string | null }).label);
    // The first knows no earlier label; the repeat of "ended" is one event.
    expect(labels).toEqual([null, "Planning memos", "Planning memos"]);
  });
  it("projects legacy lifecycle rows before they reach a connection's replay", () => {
    for (const state of ["compiled", "awaiting_approval", "denied", "approved"] as const) {
      const data = {
        watchId: "watch-private",
        state,
        label: "Planning memos",
        approvalId: "approval-private",
        firingEstimate: estimate,
        corpusPayload: "Fictional replay evidence",
      };
      db.prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, watch_id, data_json, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "grant-a",
        WATCH_LIFECYCLE_EVENT,
        `event-${state}`,
        "watch-private",
        JSON.stringify(data),
        NOW,
        NOW,
      );
    }
    const replayed = keeperEventsAfter(db, {
      grantId: "grant-a",
      agent: null,
      watchId: "watch-private",
      after: 0,
      limit: 10,
      includeLifecycle: true,
    });
    expect(replayed.map(({ data }) => data)).toEqual(
      ["compiled", "awaiting_approval", "denied", "approved"].map((state) => ({
        watchId: "watch-private",
        state,
        label: "Planning memos",
        approvalId: "approval-private",
      })),
    );
    expect(JSON.stringify(replayed)).not.toMatch(
      /"firingEstimate"|"perDay"|"samples"|"corpusPayload"|Fictional replay evidence/,
    );
    const raw = db
      .prepare("SELECT data_json FROM mcp_events WHERE watch_id = ? LIMIT 1")
      .get("watch-private") as { data_json: string };
    expect(JSON.parse(raw.data_json).firingEstimate).toEqual(estimate);
  });
});

describe("an owner's decision on a held Answer", () => {
  /** Plant an Answer task, held for approval, asked about `firingId` by `owner`. */
  function heldAnswer(id: string, owner: string, firingId: string | null): void {
    db.prepare(
      `INSERT INTO answer_tasks
         (id, workflow_id, conversation_id, owner_id, client_request_id, request_fingerprint,
          question, status, created_at, subscription_firing_id)
       VALUES (?, 'wf-answer', 'conv-answer', ?, ?, ?, 'A fictional question', 'approval_required', ?, ?)`,
    ).run(id, owner, `req-${id}`, `fp-${id}`, NOW, firingId);
  }

  function decided(watchId: string, includeAnswers: boolean) {
    return keeperEventsAfter(db, {
      grantId: "grant-a",
      agent: null,
      watchId,
      after: 0,
      limit: 10,
      includeAnswers,
    }).filter((event) => event.name === ANSWER_DECIDED_EVENT);
  }

  it("is told on the firing's watch, only to a stream that asks for it", () => {
    logEvent("grant-a", "watch-1");
    heldAnswer("task-1", "access-grant:grant-a", "firing-1");
    recordAnswerDecided(db, { taskId: "task-1", decision: "approved", now: NOW + 5 });

    const seen = decided("watch-1", true);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.data).toEqual({
      taskId: "task-1",
      firingId: "firing-1",
      watchId: "watch-1",
      decision: "approved",
    });
    expect(decided("watch-1", false)).toEqual([]);
    // The event does not shift what a webhook replays.
    subscribe({ cursor: { sequence: 0, issuedAt: NOW } });
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM mcp_event_deliveries WHERE event_subscription_id = 'sub_one'",
        )
        .get(),
    ).toEqual({ n: 1 });
  });

  it("goes to the keeper agent of the watch", () => {
    watchKeptBy("sub-planner", "instance:planner");
    logEvent("grant-a", "watch-planner", NOW, false, "sub-planner");
    heldAnswer("task-1", "access-grant:grant-a", "firing-1");
    recordAnswerDecided(db, { taskId: "task-1", decision: "denied", now: NOW });

    const keeper = (agent: string) =>
      keeperEventsAfter(db, {
        grantId: "grant-a",
        agent: { issuer: "https://host.example.com", person: "person:maya", agent },
        watchId: null,
        after: 0,
        limit: 10,
        includeAnswers: true,
      }).filter((event) => event.name === ANSWER_DECIDED_EVENT);
    expect(keeper("instance:planner").map((event) => event.data)).toEqual([
      expect.objectContaining({ decision: "denied", watchId: "watch-planner" }),
    ]);
    expect(keeper("instance:scribe")).toEqual([]);
  });

  it.each(["approve", "deny"] as const)(
    "is recorded when the owner chooses %s on the held Answer",
    (action) => {
      logEvent("grant-a", "watch-1");
      const owner = "access-grant:grant-a";
      const task = beginAnswerTask(db, {
        ownerId: owner,
        clientRequestId: "request-1",
        question: "Did the fictional flight change?",
        subscriptionFiringId: "firing-1",
        ids: { workflowId: "wf-1", conversationId: "conv-1", taskId: "task-1" },
        now: NOW,
        workflowExpiresAt: NOW + 60_000,
      });
      const candidate = "A held fictional answer.";
      completeAnswerTask(db, {
        taskId: task.taskId,
        ownerId: owner,
        review: {
          recipeVersion: "privacy-reviewer-v1",
          provider: "test",
          model: "reviewer",
          confidence: 0.7,
          policyRevision: "policy-a",
          findings: [],
          rationale: "Needs the owner.",
        },
        now: NOW + 1,
        outcome: {
          kind: "approval",
          approvalId: "approval-1",
          candidateAnswer: candidate,
          candidateCitations: [],
          candidateDigest: digestCandidate(candidate),
          releaseStatus: "released",
          reductions: [],
          expiresAt: NOW + 30_000,
        },
      });
      expect(decided("watch-1", true)).toEqual([]);

      resolvePrivacyApproval(db, {
        approvalId: "approval-1",
        action,
        requestContext: { requestId: "request-admin", tokenId: "token-admin", deviceId: null },
        releaseId: "release-1",
        now: NOW + 2,
      });
      expect(decided("watch-1", true).map((event) => event.data)).toEqual([
        {
          taskId: "task-1",
          firingId: "firing-1",
          watchId: "watch-1",
          decision: action === "approve" ? "approved" : "denied",
        },
      ]);
    },
  );

  it("belongs to the watch's record, and records nothing once that record is gone", () => {
    logEvent("grant-a", "watch-1");
    heldAnswer("task-1", "access-grant:grant-a", "firing-1");
    recordAnswerDecided(db, { taskId: "task-1", decision: "approved", now: NOW + 5 });
    expect(
      db
        .prepare("SELECT subscription_id FROM mcp_events WHERE event_name = ?")
        .get(ANSWER_DECIDED_EVENT),
    ).toEqual({ subscription_id: "sub-anchor" });

    // The record is gone: no keeper is left to tell, and nothing reaches the
    // connection's own stream in its place.
    db.prepare("DELETE FROM mcp_events WHERE event_name = ?").run(ANSWER_DECIDED_EVENT);
    db.prepare("DELETE FROM subscriptions WHERE id = 'sub-anchor'").run();
    recordAnswerDecided(db, { taskId: "task-1", decision: "approved", now: NOW + 6 });
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM mcp_events WHERE event_name = ?")
        .get(ANSWER_DECIDED_EVENT),
    ).toEqual({ n: 0 });
  });

  it("records nothing for an Answer that is not a connection's question about its firing", () => {
    logEvent("grant-a", "watch-1");
    heldAnswer("task-device", "device:phone-1", "firing-1");
    heldAnswer("task-plain", "access-grant:grant-a", null);
    heldAnswer("task-other", "access-grant:grant-b", "firing-1");
    for (const taskId of ["task-device", "task-plain", "task-other", "task-missing"]) {
      recordAnswerDecided(db, { taskId, decision: "approved", now: NOW });
    }
    expect(
      db
        .prepare("SELECT COUNT(*) AS n FROM mcp_events WHERE event_name = ?")
        .get(ANSWER_DECIDED_EVENT),
    ).toEqual({ n: 0 });
  });
});
