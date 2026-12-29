// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import {
  addFiringDeliveryColumns,
  migrateWatchFiringDelivery,
} from "../data/migration-watch-firing-delivery.js";
import { WATCH_FIRED_EVENT } from "../mcp/events/protocol.js";
import { cancelOpenWebhookDeliveries } from "../mcp/events/store.js";
import {
  POLL_ROUTE_WINDOW_MS,
  UNHANDLED_AFTER_MS,
  claimFiringFollowUps,
  connectionFiringDelivery,
  firingDeliveryState,
  recentConnectionFiringDeliveries,
  recordConnectionEventSettled,
  recordFiringDelivered,
  recordFiringGaveUp,
  recordFiringHandled,
  recordFiringOwnerTold,
  stampFiringRoute,
} from "./store-firing-delivery.js";
import type { Db } from "../data/types.js";

const NOW = 1_800_000_000_000;

let db: Db;

function firing(
  id: string,
  firedAt: number,
  input: { status?: string; route?: "webhook" | "plugin" | "none"; routedAt?: number } = {},
): void {
  db.prepare(
    `INSERT INTO subscription_firings
       (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at)
     VALUES (?, 'sub-1', 1, 'workflow-1', ?, ?, ?)`,
  ).run(id, `watch-1:${id}`, input.status ?? "delivered", firedAt);
  if (input.route) stampFiringRoute(db, id, input.route, input.routedAt ?? firedAt);
}

function row(id: string) {
  return db
    .prepare<
      [string],
      {
        delivery_route: string | null;
        delivered_at: number | null;
        handled_at: number | null;
        gave_up_at: number | null;
        followed_up_at: number | null;
        owner_told_at: number | null;
      }
    >(
      `SELECT delivery_route, delivered_at, handled_at, gave_up_at, followed_up_at, owner_told_at
         FROM subscription_firings WHERE id = ?`,
    )
    .get(id);
}

function auditTypes(firingId: string): string[] {
  return db
    .prepare<[string], { event_type: string }>(
      "SELECT event_type FROM subscription_audit_events WHERE firing_id = ? ORDER BY sequence",
    )
    .all(firingId)
    .map((r) => r.event_type);
}

/** A connection event for `firingId` with one outbox row per given status. */
function connectionEvent(firingId: string, statuses: string[], at = NOW): number {
  const sequence = Number(
    db
      .prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES ('grant-a', ?, ?, 'sub-1', ?, 'watch-1', '{}', ?, ?)`,
      )
      .run(WATCH_FIRED_EVENT, `evt_${firingId}`, firingId, at, at).lastInsertRowid,
  );
  statuses.forEach((status, index) => {
    db.prepare(
      `INSERT INTO mcp_event_deliveries (id, event_subscription_id, event_sequence, kind, webhook_id, status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'event', ?, ?, 1, ?, ?)`,
    ).run(
      `d_${firingId}_${index}`,
      `hook_${index}`,
      sequence,
      `msg_${firingId}_${index}`,
      status,
      at,
      at,
    );
  });
  return sequence;
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.pragma("foreign_keys = OFF");
});

afterEach(() => db.close());

describe("a firing's delivery record", () => {
  it("stamps its route once, at firing", () => {
    firing("f1", NOW, { route: "webhook" });
    stampFiringRoute(db, "f1", "none", NOW + 1);
    expect(row("f1")?.delivery_route).toBe("webhook");
  });

  it("counts the first acceptance and the first answer, and audits each once", () => {
    firing("f1", NOW, { route: "webhook" });
    recordFiringDelivered(db, "f1", NOW + 1);
    recordFiringDelivered(db, "f1", NOW + 2);
    recordFiringHandled(db, "f1", NOW + 3);
    recordFiringHandled(db, "f1", NOW + 4);
    expect(row("f1")).toMatchObject({ delivered_at: NOW + 1, handled_at: NOW + 3 });
    expect(auditTypes("f1")).toEqual(["firing_delivered", "firing_handled"]);
  });

  it("never gives up on a firing a receiver already accepted", () => {
    firing("f1", NOW, { route: "webhook" });
    recordFiringDelivered(db, "f1", NOW + 1);
    recordFiringGaveUp(db, "f1", NOW + 2);
    expect(row("f1")?.gave_up_at).toBeNull();
    expect(auditTypes("f1")).toEqual(["firing_delivered"]);
  });

  it("reads as the owner would say it", () => {
    const base = {
      delivery_route: "webhook" as const,
      delivered_at: null,
      handled_at: null,
      gave_up_at: null,
    };
    expect(firingDeliveryState(base)).toBe("sending");
    expect(firingDeliveryState({ ...base, delivered_at: NOW })).toBe("delivered");
    expect(firingDeliveryState({ ...base, gave_up_at: NOW })).toBe("gave_up");
    expect(firingDeliveryState({ ...base, delivery_route: "none" })).toBe("no_route");
    expect(firingDeliveryState({ ...base, delivery_route: null })).toBe("untracked");
    expect(firingDeliveryState({ ...base, delivered_at: NOW, handled_at: NOW })).toBe("handled");
    // An agent can ask about a firing it read from its event log, with no webhook.
    expect(firingDeliveryState({ ...base, delivery_route: "none", handled_at: NOW })).toBe(
      "handled",
    );
  });
});

describe("a connection event's webhook messages settling", () => {
  it("delivers the firing when any receiver accepts it", () => {
    firing("f1", NOW, { route: "webhook" });
    const sequence = connectionEvent("f1", ["delivered", "pending"]);
    recordConnectionEventSettled(db, { eventSequence: sequence, delivered: true, now: NOW + 5 });
    expect(row("f1")?.delivered_at).toBe(NOW + 5);
  });

  it("gives up only once no message for it is still open", () => {
    firing("f1", NOW, { route: "webhook" });
    const sequence = connectionEvent("f1", ["abandoned", "claimed"]);
    recordConnectionEventSettled(db, { eventSequence: sequence, delivered: false, now: NOW + 5 });
    expect(row("f1")?.gave_up_at).toBeNull();

    db.prepare("UPDATE mcp_event_deliveries SET status = 'abandoned' WHERE event_sequence = ?").run(
      sequence,
    );
    recordConnectionEventSettled(db, { eventSequence: sequence, delivered: false, now: NOW + 9 });
    expect(row("f1")?.gave_up_at).toBe(NOW + 9);
  });
});

describe("a connection event's webhook messages cancelled", () => {
  it("gives up on a firing once its last open message is cancelled", () => {
    firing("f1", NOW, { route: "webhook" });
    connectionEvent("f1", ["pending", "pending"]);
    cancelOpenWebhookDeliveries(db, {
      subscriptionId: "hook_0",
      now: NOW + 1,
      lastError: null,
      eventsOnly: true,
    });
    expect(row("f1")?.gave_up_at).toBeNull();
    cancelOpenWebhookDeliveries(db, {
      subscriptionId: "hook_1",
      now: NOW + 2,
      lastError: null,
      eventsOnly: true,
    });
    expect(row("f1")?.gave_up_at).toBe(NOW + 2);
    expect(claimFiringFollowUps(db, { now: NOW + 3, limit: 10 })).toEqual([
      expect.objectContaining({ firingId: "f1", reason: "gave_up" }),
    ]);
  });
});

describe("following up firings nobody handled", () => {
  it("tells the owner at once about a firing with no route or one Omnesis gave up on", () => {
    firing("nowhere", NOW, { route: "none" });
    firing("failed", NOW, { route: "webhook" });
    recordFiringGaveUp(db, "failed", NOW + 1);

    const claimed = claimFiringFollowUps(db, { now: NOW + 2, limit: 10 });
    expect(claimed.map((f) => [f.firingId, f.reason])).toEqual([
      ["failed", "gave_up"],
      ["nowhere", "no_route"],
    ]);
    // Taken off the worklist, but not yet told: the notification may still fail.
    expect(auditTypes("nowhere")).toEqual([]);
    expect(row("nowhere")?.owner_told_at).toBeNull();
  });

  it("records the owner as told once, when the notification went out", () => {
    firing("nowhere", NOW, { route: "none" });
    claimFiringFollowUps(db, { now: NOW + 1, limit: 10 });
    recordFiringOwnerTold(db, { firingId: "nowhere", reason: "no_route", now: NOW + 2 });
    recordFiringOwnerTold(db, { firingId: "nowhere", reason: "no_route", now: NOW + 3 });
    expect(row("nowhere")?.owner_told_at).toBe(NOW + 2);
    expect(auditTypes("nowhere")).toEqual(["firing_followed_up"]);
  });

  it("waits half an hour for an agent to ask before telling the owner", () => {
    firing("f1", NOW, { route: "webhook" });
    recordFiringDelivered(db, "f1", NOW + 1);
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS - 1, limit: 10 })).toEqual([]);
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 })).toEqual([
      expect.objectContaining({
        firingId: "f1",
        reason: "unhandled",
        subscriptionId: "sub-1",
        indexEventKey: "watch-1:f1",
      }),
    ]);
  });

  it("counts the half hour from when the firing was sent, not from its event's time", () => {
    // Data that synced late fires about an event long past.
    firing("late", NOW - 7 * 24 * 60 * 60_000, { route: "webhook", routedAt: NOW });
    recordFiringDelivered(db, "late", NOW + 1);
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS - 1, limit: 10 })).toEqual([]);
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 })).toEqual([
      expect.objectContaining({ firingId: "late", reason: "unhandled" }),
    ]);
  });

  it("tells the owner about each firing once, and never about one an agent handled", () => {
    firing("handled", NOW, { route: "webhook" });
    recordFiringHandled(db, "handled", NOW + 1);
    firing("unhandled", NOW, { route: "webhook" });

    const later = NOW + UNHANDLED_AFTER_MS + 1;
    expect(claimFiringFollowUps(db, { now: later, limit: 10 }).map((f) => f.firingId)).toEqual([
      "unhandled",
    ]);
    expect(claimFiringFollowUps(db, { now: later + 1, limit: 10 })).toEqual([]);
    expect(row("handled")?.followed_up_at).toBeNull();
  });

  it("closes a withdrawn firing without a word", () => {
    firing("withdrawn", NOW, { route: "webhook", status: "blocked" });
    expect(claimFiringFollowUps(db, { now: NOW + 1, limit: 10 })).toEqual([]);
    expect(row("withdrawn")?.followed_up_at).toBe(NOW + 1);
    expect(auditTypes("withdrawn")).toEqual([]);
  });

  it("takes a bounded batch, oldest first", () => {
    for (let i = 0; i < 5; i += 1) firing(`f${i}`, NOW + i, { route: "none" });
    expect(claimFiringFollowUps(db, { now: NOW + 10, limit: 2 }).map((f) => f.firingId)).toEqual([
      "f0",
      "f1",
    ]);
    expect(claimFiringFollowUps(db, { now: NOW + 10, limit: 10 })).toHaveLength(3);
  });
});

describe("following up firings that wait on a closed push stream", () => {
  const CLOSED = 10 * 60_000;

  /** A firing routed to a push stream at `at`, with its event in the log. */
  function streamFiring(id: string, at: number, watchId = "watch-1"): void {
    firing(id, at, { route: "plugin", routedAt: at });
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', ?, ?, 'sub-1', ?, ?, '{}', ?, ?)`,
    ).run(WATCH_FIRED_EVENT, `evt_${id}`, id, watchId, at, at);
  }

  function stream(input: { openedAt: number; closedAt: number | null; watchId?: string | null }) {
    db.prepare(
      `INSERT INTO mcp_event_streams (id, access_grant_id, ticket_id, watch_id, opened_at, closed_at)
       VALUES (?, 'grant-a', NULL, ?, ?, ?)`,
    ).run(`st_${Math.random()}`, input.watchId ?? null, input.openedAt, input.closedAt);
  }

  beforeEach(() => {
    db.prepare(
      `INSERT INTO subscriptions (id, integration_device_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at)
       VALUES ('sub-1', 'device-1', 'owner-1', 'workflow-1', 'req-1', 'fp-1', 'active', ?, ?)`,
    ).run(NOW, NOW);
  });

  it("tells the owner once no stream has been open for ten minutes", () => {
    streamFiring("f1", NOW);
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED - 1, limit: 10 })).toEqual([]);
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 })).toEqual([
      expect.objectContaining({ firingId: "f1", reason: "session_closed" }),
    ]);
    expect(claimFiringFollowUps(db, { now: NOW + 2 * CLOSED, limit: 10 })).toEqual([]);
  });

  it("waits while a stream that receives it is open, and for ten minutes after it closed", () => {
    streamFiring("f1", NOW);
    stream({ openedAt: NOW - 1, closedAt: null, watchId: "watch-1" });
    expect(claimFiringFollowUps(db, { now: NOW + 2 * CLOSED, limit: 10 })).toEqual([]);
    db.prepare("UPDATE mcp_event_streams SET closed_at = ?").run(NOW + 2 * CLOSED);
    expect(claimFiringFollowUps(db, { now: NOW + 3 * CLOSED - 1, limit: 10 })).toEqual([]);
    expect(
      claimFiringFollowUps(db, { now: NOW + 3 * CLOSED, limit: 10 }).map((f) => f.reason),
    ).toEqual(["session_closed"]);
  });

  it("does not wait on a stream that receives another watch or another keeper", () => {
    streamFiring("f1", NOW);
    stream({ openedAt: NOW, closedAt: null, watchId: "watch-2" });
    db.prepare(
      `INSERT INTO mcp_event_streams (id, access_grant_id, watch_id, host_issuer, host_person, host_agent, opened_at)
       VALUES ('st-agent', 'grant-a', NULL, 'https://host.example.com', 'person:maya', 'instance:1', ?)`,
    ).run(NOW);
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 }).map((f) => f.reason)).toEqual(
      ["session_closed"],
    );
  });

  it("never follows up a firing the stream delivered or an agent handled this way", () => {
    streamFiring("f1", NOW);
    streamFiring("f2", NOW);
    recordFiringDelivered(db, "f1", NOW + 1);
    recordFiringHandled(db, "f2", NOW + 1);
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 })).toEqual([]);
  });

  it("leaves an agent host plugin's inbox, which has no event in the log, to the half-hour rule", () => {
    firing("f1", NOW, { route: "plugin" });
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 })).toEqual([]);
    expect(
      claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 }).map((f) => f.reason),
    ).toEqual(["unhandled"]);
  });

  it("reads, for the firing's page, whether the app received it and when it was last connected", () => {
    db.prepare(
      "UPDATE subscriptions SET access_grant_id = 'grant-a', integration_device_id = NULL WHERE id = 'sub-1'",
    ).run();
    streamFiring("f1", NOW);
    const read = (now: number) =>
      connectionFiringDelivery(db, { firingId: "f1", watchId: "watch-1", now });
    // Nobody connected yet: it waits, and no session was ever seen.
    expect(read(NOW + 1)).toMatchObject({
      state: "sending",
      route: "plugin",
      routedAt: NOW,
      grantId: "grant-a",
      deliveredAt: null,
      streamOpen: false,
      lastConnectedAt: null,
    });
    // A session for another watch is not this watch's.
    stream({ openedAt: NOW, closedAt: NOW + 5, watchId: "watch-2" });
    expect(read(NOW + 6)?.lastConnectedAt).toBeNull();
    stream({ openedAt: NOW, closedAt: NOW + 7, watchId: "watch-1" });
    expect(read(NOW + 8)).toMatchObject({ streamOpen: false, lastConnectedAt: NOW + 7 });
    // A session that receives every watch, open now.
    stream({ openedAt: NOW + 9, closedAt: null });
    recordFiringDelivered(db, "f1", NOW + 9);
    expect(read(NOW + 10)).toMatchObject({
      state: "delivered",
      deliveredAt: NOW + 9,
      streamOpen: true,
      lastConnectedAt: NOW + 10,
    });
    recordFiringHandled(db, "f1", NOW + 11);
    expect(read(NOW + 12)).toMatchObject({ state: "handled", handledAt: NOW + 11 });
    // A firing no connection's route took has no such record.
    firing("legacy", NOW);
    expect(connectionFiringDelivery(db, { firingId: "legacy", watchId: "watch-1", now: NOW })).toBe(
      null,
    );
    // A webhook firing has no session to speak of.
    firing("hooked", NOW, { route: "webhook" });
    expect(
      connectionFiringDelivery(db, { firingId: "hooked", watchId: "watch-1", now: NOW }),
    ).toMatchObject({ route: "webhook", streamOpen: null, lastConnectedAt: null });
  });

  it("takes a shorter wait when a test names one", () => {
    streamFiring("f1", NOW);
    expect(
      claimFiringFollowUps(db, { now: NOW + 1_000, limit: 10, streamClosedMs: 1_000 }).map(
        (f) => f.reason,
      ),
    ).toEqual(["session_closed"]);
  });
});

describe("a connection watch's latest firings", () => {
  it("lists them newest first with their state", () => {
    firing("old", NOW, { route: "webhook" });
    connectionEvent("old", [], NOW);
    recordFiringDelivered(db, "old", NOW + 1);
    recordFiringHandled(db, "old", NOW + 2);
    firing("new", NOW + 10, { route: "none" });
    connectionEvent("new", [], NOW + 10);

    expect(
      recentConnectionFiringDeliveries(db, { grantId: "grant-a", watchId: "watch-1", limit: 10 }),
    ).toEqual([
      expect.objectContaining({ firingId: "new", state: "no_route", subscriptionId: "sub-1" }),
      expect.objectContaining({ firingId: "old", state: "handled", handledAt: NOW + 2 }),
    ]);
    expect(
      recentConnectionFiringDeliveries(db, { grantId: "grant-b", watchId: "watch-1", limit: 10 }),
    ).toEqual([]);
  });
});

describe("the migration", () => {
  it("counts every firing from before it as followed up, so upgrading tells the owner nothing", () => {
    firing("history", NOW);
    db.prepare("UPDATE subscription_firings SET followed_up_at = NULL").run();
    migrateWatchFiringDelivery(db);
    expect(row("history")?.followed_up_at).toBe(NOW);
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS * 2, limit: 10 })).toEqual([]);
    // Shown on the watch page as from before tracking, the owner never told.
    connectionEvent("history", [], NOW);
    expect(
      recentConnectionFiringDeliveries(db, { grantId: "grant-a", watchId: "watch-1", limit: 1 })[0],
    ).toMatchObject({ state: "untracked", ownerToldAt: null });
  });

  it("copies each decided request's decider from its audit trail", () => {
    db.exec(`
      INSERT INTO subscription_approvals (id, subscription_id, revision, status, created_at, expires_at)
      VALUES ('appr-1', 'sub-1', 1, 'approved', ${NOW}, ${NOW + 1}),
             ('appr-2', 'sub-2', 1, 'pending', ${NOW}, ${NOW + 1});
      INSERT INTO subscription_audit_events (id, subscription_id, revision, event_type, display_json, payload_json, created_at)
      VALUES ('ev-1', 'sub-1', 1, 'approval_resolved', '{}', '{"approvalId":"appr-1","resolvedBy":"policy"}', ${NOW});
    `);
    migrateWatchFiringDelivery(db);
    const decided = db
      .prepare<[], { id: string; resolved_by: string | null }>(
        "SELECT id, resolved_by FROM subscription_approvals ORDER BY id",
      )
      .all();
    expect(decided).toEqual([
      { id: "appr-1", resolved_by: "policy" },
      { id: "appr-2", resolved_by: null },
    ]);
  });

  it("adds the columns idempotently", () => {
    addFiringDeliveryColumns(db);
    addFiringDeliveryColumns(db);
    const names = db
      .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('subscription_firings')")
      .all()
      .map((r) => r.name);
    for (const name of [
      "delivery_route",
      "delivered_at",
      "handled_at",
      "gave_up_at",
      "followed_up_at",
      "owner_told_at",
    ]) {
      expect(names.filter((n) => n === name)).toHaveLength(1);
    }
  });
});

describe("following up firings that wait for a keeper's next poll", () => {
  const CLOSED = 10 * 60_000;

  function inboxFiring(id: string, at: number, watchId = "watch-1"): void {
    firing(id, at, { route: "plugin", routedAt: at });
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', ?, ?, 'sub-1', ?, ?, '{}', ?, ?)`,
    ).run(WATCH_FIRED_EVENT, `evt_${id}`, id, watchId, at, at);
  }

  function polled(input: {
    at: number;
    id?: string;
    ticketId?: string | null;
    watchId?: string | null;
    agent?: string | null;
  }): void {
    db.prepare(
      `INSERT INTO mcp_event_polls (id, access_grant_id, ticket_id, watch_id, host_issuer, host_person, host_agent, last_polled_at)
       VALUES (?, 'grant-a', ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.id ?? `pl_${Math.random()}`,
      input.ticketId ?? null,
      input.watchId ?? null,
      input.agent ? "https://host.example.com" : null,
      input.agent ? "person:maya" : null,
      input.agent ?? null,
      input.at,
    );
  }

  beforeEach(() => {
    db.prepare(
      `INSERT INTO subscriptions (id, integration_device_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at)
       VALUES ('sub-1', 'device-1', 'owner-1', 'workflow-1', 'req-1', 'fp-1', 'active', ?, ?)`,
    ).run(NOW, NOW);
  });

  it("closes a polling keeper's firing without a word, however long its next check takes", () => {
    inboxFiring("waiting", NOW);
    inboxFiring("collected", NOW);
    recordFiringDelivered(db, "collected", NOW + 1);
    // A daily check: the last one is over a day old before the first follow-up.
    polled({ at: NOW - POLL_ROUTE_WINDOW_MS + 60_000 });
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 })).toEqual([]);
    expect(row("waiting")?.followed_up_at).toBeNull();
    expect(claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 })).toEqual([]);
    for (const id of ["waiting", "collected"]) {
      expect(row(id)).toMatchObject({
        followed_up_at: NOW + UNHANDLED_AFTER_MS,
        owner_told_at: null,
      });
    }
    // The next check still collects it.
    recordFiringDelivered(db, "waiting", NOW + POLL_ROUTE_WINDOW_MS);
    expect(row("waiting")?.delivered_at).toBe(NOW + POLL_ROUTE_WINDOW_MS);
  });

  it("still tells the owner about a pushed firing nobody asked about, whether or not the keeper polls", () => {
    polled({ at: NOW });
    firing("pushed", NOW, { route: "webhook" });
    connectionEvent("pushed", ["delivered"]);
    recordFiringDelivered(db, "pushed", NOW + 1);
    expect(
      claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 }).map((f) => f.reason),
    ).toEqual(["unhandled"]);
  });

  it("never follows up a firing the poll picked up and an agent asked about", () => {
    inboxFiring("f1", NOW);
    polled({ at: NOW });
    recordFiringDelivered(db, "f1", NOW + 1);
    recordFiringHandled(db, "f1", NOW + 2);
    expect(claimFiringFollowUps(db, { now: NOW + 2 * UNHANDLED_AFTER_MS, limit: 10 })).toEqual([]);
  });

  describe("a keeper that stopped polling", () => {
    const DAY = POLL_ROUTE_WINDOW_MS;

    function unrouted(id: string, at: number, watchId = "watch-1"): void {
      firing(id, at, { route: "none", routedAt: at });
      db.prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES ('grant-a', ?, ?, 'sub-1', ?, ?, '{}', ?, ?)`,
      ).run(WATCH_FIRED_EVENT, `evt_${id}`, id, watchId, at, at);
    }
    const claim = (now: number) => claimFiringFollowUps(db, { now, limit: 10 });
    const reasons = (now: number) => claim(now).map((f) => [f.firingId, f.reason]);
    const tell = (firingId: string, now: number) =>
      recordFiringOwnerTold(db, { firingId, reason: "polling_stopped", now });

    it("is told about once across its firings and watches, until it polls and stops again", () => {
      polled({ at: NOW - DAY, id: "all" });
      unrouted("f1", NOW);
      unrouted("f2", NOW, "watch-2");
      expect(claim(NOW + 1)).toEqual([
        expect.objectContaining({
          firingId: "f1",
          reason: "polling_stopped",
          grantId: "grant-a",
        }),
      ]);
      tell("f1", NOW + 2);
      expect(auditTypes("f1")).toEqual(["firing_followed_up"]);

      unrouted("f3", NOW + 3);
      unrouted("f4", NOW + 40 * DAY, "watch-2");
      expect(claim(NOW + 40 * DAY + 1)).toEqual([]);
      expect(row("f3")).toMatchObject({ owner_told_at: null });
      expect(row("f3")?.followed_up_at).not.toBeNull();

      db.prepare("UPDATE mcp_event_polls SET last_polled_at = ? WHERE id = 'all'").run(
        NOW + 41 * DAY,
      );
      unrouted("f5", NOW + 42 * DAY);
      expect(reasons(NOW + 42 * DAY + 1)).toEqual([["f5", "polling_stopped"]]);
    });

    it("is told about at the next firing when the notification did not go out", () => {
      polled({ at: NOW - DAY });
      unrouted("f1", NOW);
      expect(reasons(NOW + 1)).toEqual([["f1", "polling_stopped"]]);
      unrouted("f2", NOW + 2);
      expect(reasons(NOW + 3)).toEqual([["f2", "polling_stopped"]]);
    });

    it("covers a ticket's poller, whose firings wait in the inbox", () => {
      db.prepare(
        `INSERT INTO mcp_event_tickets (id, token_hash, access_grant_id, watch_id, created_at)
         VALUES ('ticket-live', 'hash-live', 'grant-a', 'watch-1', ?)`,
      ).run(NOW - DAY);
      polled({ at: NOW - DAY, watchId: "watch-1", ticketId: "ticket-live" });
      inboxFiring("f1", NOW);
      expect(reasons(NOW + CLOSED)).toEqual([["f1", "polling_stopped"]]);
    });

    it("is not one that never polled, that another agent polls beside, or that streams since", () => {
      polled({ at: NOW - DAY, agent: "instance:1" });
      unrouted("f1", NOW);
      expect(reasons(NOW + 1)).toEqual([["f1", "no_route"]]);

      polled({ at: NOW - DAY });
      db.prepare(
        `INSERT INTO mcp_event_streams (id, access_grant_id, opened_at, closed_at)
         VALUES ('st-1', 'grant-a', ?, ?)`,
      ).run(NOW - 60_000, NOW - 30_000);
      unrouted("f2", NOW);
      expect(reasons(NOW + 1)).toEqual([["f2", "no_route"]]);
    });
  });

  it("does not count a poll of another watch, another keeper, or a revoked ticket", () => {
    inboxFiring("f1", NOW);
    polled({ at: NOW, watchId: "watch-2", ticketId: "ticket-other" });
    polled({ at: NOW, agent: "instance:1" });
    db.prepare(
      `INSERT INTO mcp_event_tickets (id, token_hash, access_grant_id, watch_id, created_at, revoked_at)
       VALUES ('ticket-revoked', 'hash-revoked', 'grant-a', 'watch-1', ?, ?)`,
    ).run(NOW, NOW);
    polled({ at: NOW, watchId: "watch-1", ticketId: "ticket-revoked" });
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 }).map((f) => f.reason)).toEqual(
      ["session_closed"],
    );
  });

  it("counts a live ticket's poll of the watch", () => {
    inboxFiring("f1", NOW);
    db.prepare(
      `INSERT INTO mcp_event_tickets (id, token_hash, access_grant_id, watch_id, created_at)
       VALUES ('ticket-live', 'hash-live', 'grant-a', 'watch-1', ?)`,
    ).run(NOW);
    polled({ at: NOW, watchId: "watch-1", ticketId: "ticket-live" });
    expect(claimFiringFollowUps(db, { now: NOW + CLOSED, limit: 10 })).toEqual([]);
  });
});
