// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordMcpToolInvocationAudit } from "../../access/store-audit.js";
import { runSchemaSetup } from "../../data/schema.js";
import {
  UNHANDLED_AFTER_MS,
  claimFiringFollowUps,
  recordFiringOwnerTold,
  recordFiringDelivered,
  recordFiringHandled,
} from "../../subscriptions/store-firing-delivery.js";
import { listWatchAgentActivity, listWatchAgentWebhooks } from "./activity.js";
import { subscribeWebhook, unsubscribeWebhook } from "./store.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import type { McpToolInvocationAuditInput } from "../../access/types.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;

let db: Db;

function call(
  tool: string,
  at: number,
  capability: McpToolInvocationAuditInput["capability"] = "watches",
  subject?: McpToolInvocationAuditInput["subject"],
  outcome: McpToolInvocationAuditInput["outcome"] = "ok",
) {
  recordMcpToolInvocationAudit(
    db,
    {
      accessTokenId: "token-a",
      principalId: "principal-a",
      grantId: "grant-a",
      grantRevision: 1,
      credentialId: "cred-a",
      oauthClientId: "client-a",
      capability,
      tool,
      requestId: `request-${tool}-${at}`,
      sourceMode: "all",
      outcome,
      requireActiveAuthority: false,
      ...(subject ? { subject } : {}),
    },
    at,
  );
}

function webhook(id: string, url: string) {
  subscribeWebhook(db, {
    id,
    grantId: "grant-a",
    principalId: "principal-a",
    credentialId: "cred-a",
    agent: null,
    name: WATCH_FIRED_EVENT,
    argumentsJson: "{}",
    watchId: null,
    url,
    secret: SECRET,
    dialect: "chatgpt",
    cursor: null,
    ttlMs: undefined,
    verifiedAt: NOW,
    now: NOW,
  });
}

function delivered(subscriptionId: string, at: number) {
  db.prepare(
    `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at)
     VALUES ('firing-1', 'sub-anchor', 1, 'workflow-1', 'firing-1', 'pending', ?)`,
  ).run(at);
  const sequence = Number(
    db
      .prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES ('grant-a', ?, 'evt_1', 'sub-anchor', 'firing-1', 'watch-1', '{}', ?, ?)`,
      )
      .run(WATCH_FIRED_EVENT, at, at).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO mcp_event_deliveries (id, event_subscription_id, event_sequence, kind, webhook_id, status, attempts, next_attempt_at, created_at, settled_at)
     VALUES ('delivery-1', ?, ?, 'event', 'msg_1', 'delivered', 1, ?, ?, ?)`,
  ).run(subscriptionId, sequence, at, at, at + 500);
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.pragma("foreign_keys = OFF");
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES ('principal-a', 'Assistant', 'interactive', ?, ?, NULL)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES ('grant-a', 'principal-a', 'Assistant level', ?, ?, NULL)",
  ).run(NOW, NOW);
});

afterEach(() => db.close());

describe("agent watch activity", () => {
  it("shows the owner being told about a firing nobody handled, and leaves a handled one to its Answer", () => {
    for (const id of ["firing-h", "firing-u"]) {
      db.prepare(
        `INSERT INTO subscription_firings
           (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at,
            delivery_route, routed_at)
         VALUES (?, 'sub-anchor', 1, 'workflow-1', ?, 'delivered', ?, 'webhook', ?)`,
      ).run(id, id, NOW, NOW);
      db.prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES ('grant-a', ?, ?, 'sub-anchor', ?, 'watch-1', '{}', ?, ?)`,
      ).run(WATCH_FIRED_EVENT, `evt_${id}`, id, NOW, NOW);
    }
    recordFiringHandled(db, "firing-h", NOW + 10);
    // Claimed for the sweep, but told only once the notification went out.
    for (const followUp of claimFiringFollowUps(db, { now: NOW + UNHANDLED_AFTER_MS, limit: 10 })) {
      expect(
        listWatchAgentActivity(db, { limit: 10 }).items.filter((i) => i.kind === "outcome"),
      ).toHaveLength(0);
      recordFiringOwnerTold(db, {
        firingId: followUp.firingId,
        reason: followUp.reason,
        now: NOW + UNHANDLED_AFTER_MS,
      });
    }

    const outcomes = listWatchAgentActivity(db, { limit: 10 }).items.filter(
      (item) => item.kind === "outcome",
    );
    expect(outcomes).toEqual([
      expect.objectContaining({
        outcome: "followed_up",
        reason: "unhandled",
        firingId: "firing-u",
        subscriptionId: "sub-anchor",
        connection: expect.objectContaining({ grantId: "grant-a" }),
      }),
    ]);
  });

  it("interleaves watch calls and deliveries newest first, and leaves other calls out", () => {
    webhook("sub_one", "https://hooks.example.com/secret-path?token=abc");
    call("create_watch", NOW + 1);
    call("events/subscribe", NOW + 2);
    call("ask_omnesis", NOW + 3, "answer");
    delivered("sub_one", NOW + 4);

    const { items, next } = listWatchAgentActivity(db, { limit: 10 });
    expect(next).toBeNull();
    expect(items.map((item) => (item.kind === "call" ? item.method : item.kind))).toEqual([
      "delivery",
      "events/subscribe",
      "create_watch",
    ]);
    expect(items[0]).toMatchObject({
      kind: "delivery",
      status: "delivered",
      attempts: 1,
      settledAt: NOW + 4 + 500,
      webhookHost: "hooks.example.com",
      watchId: "watch-1",
      firingId: "firing-1",
      connection: { grantId: "grant-a", externalAgent: { displayName: "Assistant" } },
    });
    expect(items[1]).toMatchObject({ kind: "call", outcome: "ok" });
  });

  it("shows a firing that had no route as unsent, and only until one is queued", () => {
    db.prepare(
      `INSERT INTO subscription_firings
         (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at,
          delivery_route, routed_at)
       VALUES ('firing-unsent', 'sub-anchor', 1, 'workflow-1', 'firing-unsent', 'delivered', ?, 'none', ?)`,
    ).run(NOW + 1, NOW + 1);
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', ?, 'evt_unsent', 'sub-anchor', 'firing-unsent', 'watch-2', '{}', ?, ?)`,
    ).run(WATCH_FIRED_EVENT, NOW + 1, NOW + 1);
    expect(listWatchAgentActivity(db, { limit: 10 }).items).toEqual([
      expect.objectContaining({
        id: "evt_unsent",
        kind: "unsent",
        watchId: "watch-2",
        firingId: "firing-unsent",
        connection: expect.objectContaining({ grantId: "grant-a" }),
      }),
    ]);

    webhook("sub_one", "https://hooks.example.com/omnesis");
    delivered("sub_one", NOW + 2);
    const kinds = listWatchAgentActivity(db, { limit: 10 }).items.map((item) => item.kind);
    expect(kinds).toEqual(["delivery", "unsent"]);
  });

  it("never lists a watch's lifecycle receipts as firings", () => {
    for (const [index, state] of [
      "compiling",
      "compiled",
      "awaiting_approval",
      "approved",
      "paused",
    ].entries()) {
      db.prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES ('grant-a', 'omnesis.watch.lifecycle', ?, NULL, NULL, 'watch-1', ?, ?, ?)`,
      ).run(
        `evt_life_${index}`,
        JSON.stringify({ watchId: "watch-1", state }),
        NOW + index,
        NOW + index,
      );
    }
    expect(listWatchAgentActivity(db, { limit: 10 }).items).toEqual([]);
  });

  it("counts a firing the plugin's push stream wrote out as delivered", () => {
    db.prepare(
      `INSERT INTO subscription_firings
         (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at,
          delivery_route, routed_at)
       VALUES ('firing-s', 'sub-anchor', 1, 'workflow-1', 'firing-s', 'delivered', ?, 'plugin', ?)`,
    ).run(NOW, NOW);
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', ?, 'evt_s', 'sub-anchor', 'firing-s', 'watch-1', '{}', ?, ?)`,
    ).run(WATCH_FIRED_EVENT, NOW, NOW);
    expect(listWatchAgentActivity(db, { limit: 10 }).items).toEqual([
      expect.objectContaining({
        id: "evt_s",
        kind: "delivery",
        channel: "stream",
        deliveryKind: "event",
        status: "pending",
        webhookHost: null,
        firingId: "firing-s",
        subscriptionId: "sub-anchor",
      }),
    ]);
    recordFiringDelivered(db, "firing-s", NOW + 2_000);
    expect(listWatchAgentActivity(db, { limit: 10 }).items).toEqual([
      expect.objectContaining({
        id: "evt_s",
        kind: "delivery",
        channel: "stream",
        status: "delivered",
        settledAt: NOW + 2_000,
      }),
    ]);
  });

  it("lists a ticket the agent asked for, and a check for firings only when it did not go through", () => {
    call("get_watch_ticket", NOW + 1, "watches", { watchId: "watch-1", fromModel: true });
    call("check_watch_firings", NOW + 2, "watches");
    call("check_watch_firings", NOW + 3, "watches", undefined, "refused");
    expect(
      listWatchAgentActivity(db, { limit: 10 }).items.map((item) =>
        item.kind === "call" ? [item.method, item.outcome] : item.kind,
      ),
    ).toEqual([
      ["check_watch_firings", "refused"],
      ["get_watch_ticket", "ok"],
    ]);
  });

  it("shows the owner's decisions on instruction changes and hides the plugin's ticket calls", () => {
    call("update_watch", NOW + 1, "watches", { watchId: "watch-1", instructionsChange: true });
    call("get_watch_ticket", NOW + 2, "watches", { watchId: "watch-1" });
    for (const [index, eventType] of [
      "watch-instructions-change-approved",
      "watch-instructions-change-kept",
    ].entries()) {
      db.prepare(
        `INSERT INTO access_audit_events (id, event_type, principal_id, grant_id, detail, occurred_at)
         VALUES (?, ?, 'principal-a', 'grant-a', ?, ?)`,
      ).run(
        `decision-${index}`,
        eventType,
        JSON.stringify({ watchId: "watch-1" }),
        NOW + 3 + index,
      );
    }
    const describeWatch = (watchId: string) =>
      watchId === "watch-1"
        ? { watchId, condition: "A fictional parcel ships.", label: "Parcel" }
        : null;
    expect(listWatchAgentActivity(db, { limit: 10, describeWatch }).items).toEqual([
      expect.objectContaining({
        kind: "decision",
        decision: "instructions_kept",
        watchId: "watch-1",
        watch: expect.objectContaining({ label: "Parcel" }),
        connection: expect.objectContaining({ grantId: "grant-a" }),
      }),
      expect.objectContaining({ kind: "decision", decision: "instructions_approved" }),
      expect.objectContaining({ kind: "call", method: "update_watch" }),
    ]);
  });

  it("names the watch and webhook each call was about, and the watch each firing came from", () => {
    webhook("sub_one", "https://hooks.example.com/private/path");
    call("create_watch", NOW + 1, "watches", { watchId: "watch-1" });
    call("events/subscribe", NOW + 2, "watches", { webhookId: "sub_one", watchId: "watch-1" });
    call("update_watch", NOW + 3, "watches", { watchId: "gone", paused: true });
    delivered("sub_one", NOW + 4);
    const describeWatch = (watchId: string) =>
      watchId === "watch-1"
        ? { watchId, condition: "A fictional parcel ships.", label: "Parcel" }
        : null;
    const items = listWatchAgentActivity(db, { limit: 10, describeWatch }).items;
    expect(items).toEqual([
      expect.objectContaining({
        kind: "delivery",
        subscriptionId: "sub-anchor",
        watch: expect.objectContaining({ label: "Parcel" }),
      }),
      expect.objectContaining({
        method: "update_watch",
        subject: { watchId: "gone", paused: true },
        watch: null,
      }),
      expect.objectContaining({
        method: "events/subscribe",
        webhookHost: "hooks.example.com",
        watch: expect.objectContaining({ condition: "A fictional parcel ships." }),
      }),
      expect.objectContaining({ method: "create_watch", subject: { watchId: "watch-1" } }),
    ]);
  });

  it("pages by a cursor that holds still", () => {
    for (let index = 0; index < 5; index += 1) call("list_watches", NOW + index);
    const first = listWatchAgentActivity(db, { limit: 2 });
    expect(first.items.map((item) => item.at)).toEqual([NOW + 4, NOW + 3]);
    const second = listWatchAgentActivity(db, { limit: 2, after: first.next! });
    expect(second.items.map((item) => item.at)).toEqual([NOW + 2, NOW + 1]);
    const third = listWatchAgentActivity(db, { limit: 2, after: second.next! });
    expect(third.items.map((item) => item.at)).toEqual([NOW]);
    expect(third.next).toBeNull();
  });

  it("lists only one watch's rows when asked, however much other activity came after them", () => {
    webhook("sub_one", "https://hooks.example.com/omnesis");
    call("create_watch", NOW + 1, "watches", { watchId: "watch-1" });
    delivered("sub_one", NOW + 2);
    db.prepare(
      `INSERT INTO access_audit_events (id, event_type, principal_id, grant_id, detail, occurred_at)
       VALUES ('decision-1', 'watch-instructions-change-approved', 'principal-a', 'grant-a', ?, ?)`,
    ).run(JSON.stringify({ watchId: "watch-1" }), NOW + 3);
    db.prepare(
      `INSERT INTO subscription_firings
         (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at,
          delivery_route, routed_at)
       VALUES ('firing-2', 'sub-other', 1, 'workflow-2', 'firing-2', 'delivered', ?, 'plugin', ?)`,
    ).run(NOW + 4, NOW + 4);
    db.prepare(
      `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
       VALUES ('grant-a', ?, 'evt_other', 'sub-other', 'firing-2', 'watch-2', '{}', ?, ?)`,
    ).run(WATCH_FIRED_EVENT, NOW + 4, NOW + 4);
    for (let index = 0; index < 30; index += 1) {
      call("update_watch", NOW + 10 + index, "watches", { watchId: "watch-2" });
    }

    expect(
      listWatchAgentActivity(db, { limit: 5 }).items.every(
        (item) => item.kind === "call" && item.subject?.watchId === "watch-2",
      ),
    ).toBe(true);
    const first = listWatchAgentActivity(db, { limit: 2, watchId: "watch-1" });
    expect(first.items.map((item) => item.kind)).toEqual(["decision", "delivery"]);
    const second = listWatchAgentActivity(db, { limit: 2, watchId: "watch-1", after: first.next! });
    expect(second.items).toEqual([
      expect.objectContaining({ kind: "call", method: "create_watch" }),
    ]);
    expect(second.next).toBeNull();
    expect(listWatchAgentActivity(db, { limit: 50, watchId: "watch-2" }).items).toHaveLength(31);
    expect(listWatchAgentActivity(db, { limit: 50, watchId: "nothing" }).items).toEqual([]);
  });

  it("reads one watch's rows through indexes keyed by the watch", () => {
    const plan = (sql: string) =>
      (
        db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all({ watchId: "watch-1" }) as Array<{
          detail: string;
        }>
      )
        .map((row) => row.detail)
        .join(" ");
    expect(
      plan(`SELECT id FROM access_audit_events e
             WHERE e.event_type = 'mcp-tool-invoked' AND json_extract(e.detail, '$.capability') = 'watches'
               AND json_extract(e.detail, '$.subject.watchId') = @watchId
             ORDER BY e.occurred_at DESC, e.id DESC LIMIT 5`),
    ).toContain("idx_access_audit_events_watch_calls_by_watch");
    expect(
      plan(`SELECT id FROM access_audit_events e
             WHERE e.event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept')
               AND json_extract(e.detail, '$.watchId') = @watchId
             ORDER BY e.occurred_at DESC, e.id DESC LIMIT 5`),
    ).toContain("idx_access_audit_events_watch_decisions_by_watch");
    expect(
      plan(`SELECT event_id FROM mcp_events ev WHERE ev.watch_id = @watchId
             ORDER BY ev.created_at DESC LIMIT 5`),
    ).toContain("idx_mcp_events_watch");
  });

  it("reads watch ledger rows through the partial index", () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM access_audit_events e
          WHERE e.event_type = 'mcp-tool-invoked' AND json_extract(e.detail, '$.capability') = 'watches'
          ORDER BY e.occurred_at DESC, e.id DESC LIMIT 5`,
      )
      .all() as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join(" ")).toContain("idx_access_audit_events_watches");
  });

  it("reads the owner's decisions through their partial index", () => {
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM access_audit_events e
          WHERE e.event_type IN ('watch-instructions-change-approved', 'watch-instructions-change-kept')
          ORDER BY e.occurred_at DESC, e.id DESC LIMIT 5`,
      )
      .all() as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join(" ")).toContain(
      "idx_access_audit_events_watch_decisions",
    );
  });
});

describe("agent webhooks", () => {
  it("lists live webhooks before ended ones, by host only", () => {
    webhook("sub_old", "https://old.example.com/hook");
    unsubscribeWebhook(db, { grantId: "grant-a", id: "sub_old", now: NOW + 1 });
    webhook("sub_live", "https://hooks.example.com/private/path");

    const webhooks = listWatchAgentWebhooks(db, 10);
    expect(webhooks.map((hook) => [hook.id, hook.state, hook.host])).toEqual([
      ["sub_live", "active", "hooks.example.com"],
      ["sub_old", "ended", "old.example.com"],
    ]);
    expect(webhooks[1]?.endedReason).toBe("unsubscribed");
    expect(JSON.stringify(webhooks)).not.toContain("whsec_");
    expect(JSON.stringify(webhooks)).not.toContain("/private/path");
  });
});
