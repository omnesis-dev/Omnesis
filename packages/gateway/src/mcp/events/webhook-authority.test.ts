// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type ServerResponse } from "node:http";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { setLabFlag } from "../../lab/store.js";
import { createAccessLevel } from "../../access/store-levels.js";
import { setHostAgentGrant, setHostIdentityBinding } from "../../access/store-host-identity.js";
import { watchKeeperLive } from "../../subscriptions/host-watch-agent.js";
import { McpEventDeliveryService } from "./delivery-service.js";
import { createWebhookTransport } from "./webhook-transport.js";
import { setConnectionHook } from "./connection-hook.js";
import {
  claimWebhookDeliveries,
  pruneMcpEvents,
  settleWebhookDelivery,
  subscribeWebhook,
  webhookDeliveryMaySend,
} from "./store.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0)) await close();
  vi.unstubAllEnvs();
});

async function fixture(count = 1) {
  let now = 1_800_000_000_000;
  let received = 0;
  const receivedPaths: string[] = [];
  let respond = (response: ServerResponse) => response.end("{}");
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      received++;
      receivedPaths.push(request.url ?? "");
      respond(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No receiver address");
  const origin = `http://127.0.0.1:${address.port}`;
  const db = new Database(":memory:");
  cleanups.push(async () => {
    db.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  runSchemaSetup(db);
  // No corpus, workflow or token is needed to test the actual delivery
  // authority rows; every event below still has its real connection anchor.
  db.pragma("foreign_keys = OFF");
  db.prepare(
    `INSERT INTO access_principals (id,name,kind,created_at,updated_at)
    VALUES ('principal-fixture','Fictional agent','interactive',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO access_grants (id,principal_id,name,created_at,updated_at)
    VALUES ('grant-fixture','principal-fixture','Fictional grant',?,?)`,
  ).run(now, now);
  db.prepare(
    `INSERT INTO access_grant_capabilities
    (grant_id,capability,source_mode,source_ids,release_mode,watches)
    VALUES ('grant-fixture','answer','all','[]','unreviewed','policy')`,
  ).run();
  db.prepare(
    `INSERT INTO subscriptions
    (id,access_grant_id,owner_id,workflow_id,client_request_id,request_fingerprint,status,created_at,updated_at)
    VALUES ('anchor-fixture','grant-fixture','access-grant:grant-fixture','workflow-fixture','request-fixture','fingerprint-fixture','active',?,?)`,
  ).run(now, now);
  subscribeWebhook(db, {
    id: "endpoint-fixture",
    grantId: "grant-fixture",
    principalId: "principal-fixture",
    credentialId: "credential-fixture",
    agent: null,
    name: "omnesis.watch.fired",
    argumentsJson: "{}",
    watchId: null,
    url: `${origin}/fixture`,
    secret: `whsec_${Buffer.alloc(32, 1).toString("base64")}`,
    dialect: "mcp",
    cursor: null,
    ttlMs: undefined,
    verifiedAt: now,
    now,
  });
  for (let i = 0; i < count; i++) {
    const id = `firing-${i}`;
    db.prepare(
      `INSERT INTO subscription_firings
      (id,subscription_id,revision,workflow_id,index_event_key,status,fired_at)
      VALUES (?,'anchor-fixture',1,'workflow-fixture',?,'pending',?)`,
    ).run(id, id, now);
    const sequence = Number(
      db
        .prepare(
          `INSERT INTO mcp_events
      (access_grant_id,event_name,event_id,subscription_id,firing_id,watch_id,data_json,occurred_at,created_at)
      VALUES ('grant-fixture','omnesis.watch.fired',?,'anchor-fixture',?,'watch-fixture',?,?,?)`,
        )
        .run(
          id,
          id,
          JSON.stringify({ watchId: "watch-fixture", firingId: id, condition: "Fictional update" }),
          now,
          now,
        ).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO mcp_event_deliveries
      (id,event_subscription_id,event_sequence,kind,webhook_id,status,next_attempt_at,created_at)
      VALUES (?,'endpoint-fixture',?,'event',?,'pending',?,?)`,
    ).run(id, sequence, id, now, now);
  }
  let afterResolve = () => {};
  const transport = createWebhookTransport({
    trustedOrigins: new Set([origin]),
    resolve: () => {
      afterResolve();
      return Promise.resolve([{ address: "127.0.0.1", family: 4 }]);
    },
  });
  const service = new McpEventDeliveryService({
    writer: {
      claimWebhookDeliveries: (input) => Promise.resolve(claimWebhookDeliveries(db, input)),
      settleWebhookDelivery: (input) => Promise.resolve(settleWebhookDelivery(db, input)),
      pruneMcpEvents: (input) => Promise.resolve(pruneMcpEvents(db, input)),
    },
    transport,
    isEnabled: () => true,
    maySend: (delivery) => webhookDeliveryMaySend(db, delivery, now),
    now: () => now,
  });
  const setWatching = (enabled: boolean) =>
    db
      .prepare("UPDATE access_grant_capabilities SET watches = ? WHERE grant_id = 'grant-fixture'")
      .run(enabled ? "policy" : "off");
  return {
    db,
    service,
    setWatching,
    received: () => received,
    receivedPaths,
    origin,
    now: () => now,
    advance: () => {
      now += 60_000;
    },
    afterResolve: (run: () => void) => {
      afterResolve = run;
    },
    respond: (run: typeof respond) => {
      respond = run;
    },
  };
}

describe("webhook egress uses current watch authority", () => {
  it("holds pending events while Watches is off and resumes after restoration", async () => {
    const h = await fixture();
    h.setWatching(false);
    expect(watchKeeperLive(h.db, "grant-fixture", null, h.now())).toBe(false);
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 0, delivered: 0, failed: 0 });
    expect(h.received()).toBe(0);
    h.setWatching(true);
    h.advance();
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, delivered: 1, failed: 0 });
    expect(h.received()).toBe(1);
  });

  it("refuses a revocation during DNS before a request leaves, then resumes without stale claim ACKs", async () => {
    const h = await fixture();
    h.afterResolve(() => h.setWatching(false));
    expect(await h.service.drainOnce()).toMatchObject({
      claimed: 1,
      held: 1,
      delivered: 0,
      failed: 0,
    });
    expect(h.received()).toBe(0);
    expect(h.db.prepare("SELECT status,attempts FROM mcp_event_deliveries").get()).toEqual({
      status: "pending",
      attempts: 0,
    });
    h.afterResolve(() => {});
    h.setWatching(true);
    h.advance();
    const [claim] = claimWebhookDeliveries(h.db, { now: h.now(), limit: 1 });
    expect(claim?.attempts).toBe(1);
    expect(claim?.deliveryId).not.toBe("firing-0");
    settleWebhookDelivery(h.db, {
      deliveryId: "firing-0",
      attempts: 1,
      outcome: { kind: "delivered" },
      now: h.now(),
    });
    expect(h.db.prepare("SELECT status,attempts FROM mcp_event_deliveries").get()).toEqual({
      status: "claimed",
      attempts: 1,
    });
    expect(claim && webhookDeliveryMaySend(h.db, claim, h.now())).toBe(true);
  });

  it("rechecks later claimed batches after the first batch loses access", async () => {
    const h = await fixture(8);
    const responses: ServerResponse[] = [];
    h.respond((response) => {
      responses.push(response);
      if (responses.length === 4) {
        h.setWatching(false);
        for (const reply of responses) reply.end("{}");
      }
      return response;
    });
    expect(await h.service.drainOnce()).toMatchObject({
      claimed: 8,
      delivered: 4,
      held: 4,
      failed: 0,
    });
    expect(h.received()).toBe(4);
  });

  it.each([false, true])(
    "preserves network retry budget across repeated holds (prior failure: %s)",
    async (priorFailure) => {
      const h = await fixture();
      h.respond((response) => {
        response.writeHead(503);
        return response.end("{}");
      });
      if (priorFailure) {
        expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, failed: 1 });
        h.advance();
      }
      const attempts = priorFailure ? 1 : 0;
      h.afterResolve(() => h.setWatching(false));
      for (let index = 0; index < 8; index++) {
        h.setWatching(true);
        expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, held: 1, failed: 0 });
        expect(h.db.prepare("SELECT attempts,webhook_id FROM mcp_event_deliveries").get()).toEqual({
          attempts,
          webhook_id: "firing-0",
        });
        h.advance();
      }
      h.afterResolve(() => {});
      h.setWatching(true);
      expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, failed: 1, held: 0 });
      expect(h.db.prepare("SELECT status,attempts FROM mcp_event_deliveries").get()).toEqual({
        status: "pending",
        attempts: attempts + 1,
      });
      expect(h.received()).toBe(attempts + 1);
      expect(h.db.prepare("SELECT suspended_at FROM mcp_event_subscriptions").get()).toEqual({
        suspended_at: null,
      });
    },
  );

  it("moves past a full held batch so another connection can receive its event", async () => {
    const h = await fixture(21);
    h.db
      .prepare(
        `INSERT INTO access_principals (id,name,kind,created_at,updated_at)
      VALUES ('principal-live','Fictional live agent','interactive',?,?)`,
      )
      .run(h.now(), h.now());
    h.db
      .prepare(
        `INSERT INTO access_grants (id,principal_id,name,created_at,updated_at)
      VALUES ('grant-live','principal-live','Fictional live grant',?,?)`,
      )
      .run(h.now(), h.now());
    h.db
      .prepare(
        `INSERT INTO access_grant_capabilities
      (grant_id,capability,source_mode,source_ids,release_mode,watches)
      VALUES ('grant-live','answer','all','[]','unreviewed','policy')`,
      )
      .run();
    h.db
      .prepare(
        `INSERT INTO subscriptions
      (id,access_grant_id,owner_id,workflow_id,client_request_id,request_fingerprint,status,created_at,updated_at)
      VALUES ('anchor-live','grant-live','access-grant:grant-live','workflow-live','request-live','fingerprint-live','active',?,?)`,
      )
      .run(h.now(), h.now());
    subscribeWebhook(h.db, {
      id: "endpoint-live",
      grantId: "grant-live",
      principalId: "principal-live",
      credentialId: "credential-live",
      agent: null,
      name: "omnesis.watch.fired",
      argumentsJson: "{}",
      watchId: null,
      url: `${h.origin}/live`,
      secret: `whsec_${Buffer.alloc(32, 2).toString("base64")}`,
      dialect: "mcp",
      cursor: null,
      ttlMs: undefined,
      verifiedAt: h.now(),
      now: h.now(),
    });
    h.db
      .prepare(
        "UPDATE mcp_events SET access_grant_id='grant-live',subscription_id='anchor-live' WHERE firing_id='firing-20'",
      )
      .run();
    h.db
      .prepare("UPDATE subscription_firings SET subscription_id='anchor-live' WHERE id='firing-20'")
      .run();
    h.db
      .prepare(
        "UPDATE mcp_event_deliveries SET event_subscription_id='endpoint-live' WHERE id='firing-20'",
      )
      .run();
    h.setWatching(false);
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 0, delivered: 0 });
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, delivered: 1 });
    expect(h.received()).toBe(1);
    expect(h.receivedPaths).toEqual(["/live"]);
    expect(
      h.db
        .prepare(
          "SELECT COUNT(*) AS count FROM mcp_event_deliveries WHERE status='pending' AND attempts=0",
        )
        .get(),
    ).toEqual({ count: 20 });
  });

  it("holds an agent's queued event after its scoped grant becomes a denial", async () => {
    const h = await fixture();
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(h.db, "watches", true);
    const level = createAccessLevel(
      h.db,
      {
        name: "Fictional watching level",
        rules: [
          {
            capability: "answer",
            sources: { mode: "all", sourceIds: [] },
            release: { mode: "unreviewed" },
            watches: "policy",
          },
        ],
        actorTokenId: "portal-fixture",
      },
      h.now(),
    );
    if (!level.ok) throw new Error(level.error);
    expect(
      setHostIdentityBinding(
        h.db,
        {
          connectionId: "principal-fixture",
          issuer: "https://agents.example.org",
          audience: "https://gateway.example.org/mcp",
          actorTokenId: "portal-fixture",
        },
        h.now(),
      ).ok,
    ).toBe(true);
    const grant = (levelId: string | null) =>
      setHostAgentGrant(
        h.db,
        {
          connectionId: "principal-fixture",
          person: "person:fixture",
          agent: "instance:fixture",
          levelId,
          actorTokenId: "portal-fixture",
        },
        h.now(),
      );
    expect(grant(level.value.id).ok).toBe(true);
    const hook = setConnectionHook(h.db, {
      grantId: "grant-fixture",
      url: `${h.origin}/owner`,
      secret: `whsec_${Buffer.alloc(32, 3).toString("base64")}`,
      rotate: false,
      actorTokenId: "portal-fixture",
      now: h.now(),
    });
    if (hook.outcome !== "saved") throw new Error("No owner hook");
    h.db.prepare("UPDATE mcp_event_deliveries SET event_subscription_id = ?").run(hook.hook.id);
    h.db
      .prepare(
        "UPDATE subscriptions SET host_issuer='https://agents.example.org',host_person='person:fixture',host_agent='instance:fixture'",
      )
      .run();
    const [claim] = claimWebhookDeliveries(h.db, { now: h.now(), limit: 1 });
    expect(claim).toBeDefined();
    expect(claim && webhookDeliveryMaySend(h.db, claim, h.now())).toBe(true);
    expect(grant(null).ok).toBe(true);
    expect(claim && webhookDeliveryMaySend(h.db, claim, h.now())).toBe(false);
    h.advance();
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 0, delivered: 0 });
    expect(h.received()).toBe(0);
    expect(grant(level.value.id).ok).toBe(true);
    h.advance();
    expect(await h.service.drainOnce()).toMatchObject({ claimed: 1, delivered: 1 });
    expect(h.receivedPaths).toEqual(["/owner"]);
  });

  it.each(["endpoint", "firing"])("refuses a changed %s after a claim", async (changed) => {
    const h = await fixture();
    const [claim] = claimWebhookDeliveries(h.db, { now: h.now(), limit: 1 });
    expect(claim && webhookDeliveryMaySend(h.db, claim, h.now())).toBe(true);
    if (changed === "endpoint") {
      h.db
        .prepare("UPDATE mcp_event_subscriptions SET url='https://receiver.example.org/new'")
        .run();
    } else {
      h.db.prepare("UPDATE subscription_firings SET status='blocked'").run();
    }
    expect(claim && webhookDeliveryMaySend(h.db, claim, h.now())).toBe(false);
    expect(h.received()).toBe(0);
  });
});
