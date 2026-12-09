// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A watch's own hook against a real schema: kept, confirmed and removed, the
 * first route its firings take, and how the outbox retries and settles it.
 * Fixture data is invented.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { addWatchHookColumns } from "../../data/migration-watch-hooks.js";
import { connectionWatchReceivers } from "../../subscriptions/watch-route.js";
import { setConnectionHook } from "./connection-hook.js";
import {
  claudeTaskFiringText,
  claudeTaskRequest,
  claudeTaskTestText,
  claudeTaskTriggerId,
  claudeTaskTriggerOrigin,
  isClaudeTaskToken,
} from "./claude-task.js";
import {
  claimWebhookDeliveries,
  claudeTaskRetries,
  settleWebhookDelivery,
  WATCH_HOOK_RETRY_DELAYS_MS,
  watchHookRetryDelay,
  webhookDeliveryTimingFromEnv,
  webhookTestTarget,
} from "./store.js";
import {
  askConnectionChoices,
  claudeTaskAllowsAsk,
  confirmWatchHook,
  getWatchHook,
  newWatchHookSecret,
  proposeWatchHook,
  removeWatchHook,
  setWatchHook,
  watchHookApprovalDestination,
} from "./watch-hook.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const TRIGGER = "https://api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire";
const TOKEN = "sk-example-trigger-token-0123456789";
const SIGNING = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;

let db: Db;

function grant(id: string, name: string, revoked = false): void {
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES (?, ?, 'interactive', ?, ?, NULL)",
  ).run(`principal-${id}`, name, NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, `principal-${id}`, name, NOW, NOW, revoked ? NOW : null);
  db.prepare(
    `INSERT INTO access_grant_capabilities
    (grant_id, capability, source_mode, source_ids, release_mode, watches)
    VALUES (?, 'answer', 'all', '[]', 'unreviewed', 'policy')`,
  ).run(id);
}

let firingCounter = 0;
/** Log one firing of `watchId` and queue it to the endpoints its route names. */
function fire(watchId: string, grantId = "grant-a"): { firingId: string; sequence: number } {
  db.prepare(
    `INSERT OR IGNORE INTO subscriptions
    (id, access_grant_id, owner_id, workflow_id, client_request_id, request_fingerprint, status, created_at, updated_at)
    VALUES ('sub-anchor', ?, ?, 'workflow-1', 'fixture-request', 'fixture-fingerprint', 'active', ?, ?)`,
  ).run(grantId, `access-grant:${grantId}`, NOW, NOW);
  firingCounter += 1;
  const firingId = `firing-${firingCounter}`;
  db.prepare(
    `INSERT INTO subscription_firings (id, subscription_id, revision, workflow_id, index_event_key, status, fired_at)
     VALUES (?, 'sub-anchor', 1, 'workflow-1', ?, 'pending', ?)`,
  ).run(firingId, firingId, NOW);
  const sequence = Number(
    db
      .prepare(
        `INSERT INTO mcp_events (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at)
         VALUES (?, ?, ?, 'sub-anchor', ?, ?, ?, ?, ?)`,
      )
      .run(
        grantId,
        WATCH_FIRED_EVENT,
        `evt_${firingId}`,
        firingId,
        watchId,
        JSON.stringify({ watchId, firingId, condition: "A shipping notice arrives" }),
        NOW,
        NOW,
      ).lastInsertRowid,
  );
  const { endpoints } = connectionWatchReceivers(db, {
    grantId,
    watchId,
    agent: null,
    now: NOW,
    limit: 5,
  });
  for (const endpoint of endpoints) {
    db.prepare(
      `INSERT INTO mcp_event_deliveries (id, event_subscription_id, event_sequence, kind, webhook_id, status, next_attempt_at, created_at)
       VALUES (?, ?, ?, 'event', ?, 'pending', ?, ?)`,
    ).run(`d-${firingId}-${endpoint.id}`, endpoint.id, sequence, `msg_${firingId}`, NOW, NOW);
  }
  return { firingId, sequence };
}

function setSigned(watchId = "watch-1") {
  return setWatchHook(db, {
    grantId: "grant-a",
    watchId,
    format: "signed",
    url: "http://receiver.internal.example/omnesis",
    secret: SIGNING,
    rotate: false,
    purpose: "Tell me when a parcel ships",
    askGrantId: null,
    actorTokenId: "portal-token",
    now: NOW,
  });
}

function setTask(watchId = "watch-1", askGrantId: string | null = "grant-a") {
  return setWatchHook(db, {
    grantId: "grant-a",
    watchId,
    format: "claude_task",
    url: TRIGGER,
    secret: TOKEN,
    rotate: false,
    purpose: "Tell me when a parcel ships",
    askGrantId,
    actorTokenId: "portal-token",
    now: NOW,
  });
}

function deliveryStatus(): string[] {
  return db
    .prepare<[], { status: string }>("SELECT status FROM mcp_event_deliveries ORDER BY rowid")
    .all()
    .map((row) => row.status);
}

function handledAt(firingId: string): number | null {
  return (
    db
      .prepare<[string], { handled_at: number | null }>(
        "SELECT handled_at FROM subscription_firings WHERE id = ?",
      )
      .get(firingId)?.handled_at ?? null
  );
}

beforeEach(() => {
  firingCounter = 0;
  db = new Database(":memory:");
  runSchemaSetup(db);
  // The firing rows reference an anchor these tests never create.
  db.pragma("foreign_keys = OFF");
  grant("grant-a", "Northstar");
  grant("grant-b", "Research assistant");
  grant("grant-gone", "Old helper", true);
});

afterEach(() => db.close());

describe("a Claude task's trigger address", () => {
  it("accepts only Anthropic's exact trigger address", () => {
    expect(claudeTaskTriggerId(TRIGGER)).toBe("trig_01ExampleTask");
    for (const refused of [
      "http://api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire",
      "https://api.anthropic.com:443/v1/claude_code/routines/trig_01ExampleTask/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire/",
      "https://api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire?x=1",
      "https://api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire#a",
      "https://api.anthropic.com/v1/claude_code/routines/../routines/trig_01ExampleTask/fire",
      "https://api.anthropic.com/v1/claude_code/routines/task_01/fire",
      "https://user@api.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire",
      "https://api.anthropic.com.example.com/v1/claude_code/routines/trig_01ExampleTask/fire",
      "https://hooks.example.com/v1/claude_code/routines/trig_01ExampleTask/fire",
      "https://API.anthropic.com/v1/claude_code/routines/trig_01ExampleTask/fire",
    ]) {
      expect(claudeTaskTriggerId(refused), refused).toBeNull();
    }
  });

  it("reads a test stand-in origin only from its variable, and Anthropic's otherwise", () => {
    expect(claudeTaskTriggerOrigin({})).toBe("https://api.anthropic.com");
    expect(
      claudeTaskTriggerOrigin({
        OMNESIS_TEST_CLAUDE_TASK_TRIGGER_ORIGIN: "http://127.0.0.1:17999/x",
      }),
    ).toBe("http://127.0.0.1:17999");
    expect(
      claudeTaskTriggerId(
        "http://127.0.0.1:17999/v1/claude_code/routines/trig_local/fire",
        "http://127.0.0.1:17999",
      ),
    ).toBe("trig_local");
  });

  it("takes a token of visible characters only", () => {
    expect(isClaudeTaskToken(TOKEN)).toBe(true);
    expect(isClaudeTaskToken("short")).toBe(false);
    expect(isClaudeTaskToken(`${TOKEN} with space`)).toBe(false);
    expect(isClaudeTaskToken(`${TOKEN}\n`)).toBe(false);
  });

  it("fires with a bearer token and a text body naming ids, never what the watch saw", () => {
    const text = claudeTaskFiringText({
      watchId: "watch-1",
      firingId: "firing-9",
      label: "Parcel shipped",
      purpose: "Tell me when a parcel ships",
    });
    expect(claudeTaskRequest(TOKEN, text)).toEqual({
      headers: { Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ text }),
    });
    expect(text).toContain("watch-1");
    expect(text).toContain('firingId "firing-9"');
    expect(text).toContain("ask_omnesis");
    expect(text).not.toContain("shipping notice");
    const test = claudeTaskTestText({ watchId: "watch-1", label: null });
    expect(test).toContain("test");
    expect(test).not.toContain("firing-");
  });
});

describe("a watch's hook", () => {
  it("shows a signed hook's secret once and never in what it reads back or audits", () => {
    const secret = newWatchHookSecret();
    const saved = setWatchHook(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      format: "signed",
      url: "http://receiver.internal.example/omnesis",
      secret,
      rotate: false,
      purpose: null,
      askGrantId: null,
      actorTokenId: "portal-token",
      now: NOW,
    });
    expect(saved.outcome).toBe("saved");
    if (saved.outcome !== "saved") return;
    expect(saved.secret).toBe(secret);
    const read = getWatchHook(db, "watch-1", NOW);
    expect(read).toMatchObject({
      format: "signed",
      host: "receiver.internal.example",
      triggerId: null,
    });
    expect(JSON.stringify(read)).not.toContain(secret);
    const audits = db.prepare("SELECT * FROM access_audit_events").all();
    expect(JSON.stringify(audits)).not.toContain(secret);
  });

  it("keeps a task's token out of every answer and audit row", () => {
    const saved = setTask();
    expect(saved.outcome).toBe("saved");
    if (saved.outcome !== "saved") return;
    expect(saved.secret).toBeUndefined();
    expect(saved.hook.triggerId).toBe("trig_01ExampleTask");
    expect(JSON.stringify(getWatchHook(db, "watch-1", NOW))).not.toContain(TOKEN);
    expect(JSON.stringify(watchHookApprovalDestination(db, "watch-1", NOW))).not.toContain(TOKEN);
    const audits = db.prepare("SELECT * FROM access_audit_events").all();
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(TOKEN);
  });

  it("rotates a signed secret, keeping the old one signing for a day", () => {
    setSigned();
    const next = `whsec_${Buffer.alloc(32, 4).toString("base64")}`;
    const rotated = setWatchHook(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      format: "signed",
      url: "http://receiver.internal.example/omnesis",
      secret: next,
      rotate: true,
      purpose: null,
      askGrantId: null,
      actorTokenId: "portal-token",
      now: NOW + 1000,
    });
    expect(rotated).toMatchObject({ outcome: "saved", secret: next });
    expect(getWatchHook(db, "watch-1", NOW + 2000)?.previousSecretSigning).toBe(true);
  });

  it("is refused for a revoked connection", () => {
    expect(
      setWatchHook(db, {
        grantId: "grant-gone",
        watchId: "watch-1",
        format: "signed",
        url: "http://receiver.internal.example/omnesis",
        secret: SIGNING,
        rotate: false,
        purpose: null,
        askGrantId: null,
        actorTokenId: null,
        now: NOW,
      }),
    ).toEqual({ outcome: "not_found" });
  });

  it("lives beside the connection's own hook, which it does not replace", () => {
    setConnectionHook(db, {
      grantId: "grant-a",
      url: "http://agents.internal.example/omnesis",
      secret: SIGNING,
      rotate: false,
      actorTokenId: "portal-token",
      now: NOW,
    });
    setSigned("watch-1");
    setSigned("watch-2");
    const live = db
      .prepare<[], { n: number }>(
        "SELECT COUNT(*) AS n FROM mcp_event_subscriptions WHERE terminated_at IS NULL",
      )
      .get();
    expect(live?.n).toBe(3);
  });

  it("holds an agent's task until the owner confirms it, then lets the chosen connection ask", () => {
    const proposed = proposeWatchHook(db, {
      grantId: "grant-a",
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    expect(proposed.outcome).toBe("proposed");
    expect(getWatchHook(db, "watch-1", NOW)).toMatchObject({
      suppliedBy: "agent",
      awaitingOwner: true,
    });
    expect(watchHookApprovalDestination(db, "watch-1", NOW)).toEqual({
      kind: "claude_task",
      watchId: "watch-1",
      triggerId: "trig_01ExampleTask",
      hookId: getWatchHook(db, "watch-1", NOW)!.id,
      awaitingOwner: true,
      askGrantId: "grant-a",
      askConnectionName: "Northstar",
    });
    // Waiting, it is no route and lets nobody ask.
    expect(
      connectionWatchReceivers(db, {
        grantId: "grant-a",
        watchId: "watch-1",
        agent: null,
        now: NOW,
        limit: 5,
      }).kind,
    ).toBe("none");
    expect(claudeTaskAllowsAsk(db, "watch-1", "grant-a")).toBe(false);
    // An agent never replaces a hook that is there.
    expect(
      proposeWatchHook(db, {
        grantId: "grant-a",
        watchId: "watch-1",
        url: TRIGGER,
        token: TOKEN,
        purpose: null,
        now: NOW,
      }).outcome,
    ).toBe("exists");

    const confirmed = confirmWatchHook(db, {
      watchId: "watch-1",
      askGrantId: "grant-b",
      actorTokenId: "portal-token",
      now: NOW,
    });
    expect(confirmed).toMatchObject({ awaitingOwner: false, askGrantId: "grant-b" });
    expect(claudeTaskAllowsAsk(db, "watch-1", "grant-b")).toBe(true);
    expect(claudeTaskAllowsAsk(db, "watch-1", "grant-a")).toBe(false);
    expect(claudeTaskAllowsAsk(db, "watch-2", "grant-b")).toBe(false);
    expect(
      confirmWatchHook(db, {
        watchId: "watch-1",
        askGrantId: "grant-b",
        actorTokenId: null,
        now: NOW,
      }),
    ).toBeNull();

    expect(
      removeWatchHook(db, {
        watchId: "watch-1",
        reason: "removed by the owner",
        actorTokenId: null,
        now: NOW,
      }),
    ).toBe(true);
    expect(getWatchHook(db, "watch-1", NOW)).toBeNull();
    expect(claudeTaskAllowsAsk(db, "watch-1", "grant-b")).toBe(false);
    expect(
      removeWatchHook(db, { watchId: "watch-1", reason: "again", actorTokenId: null, now: NOW }),
    ).toBe(false);
  });

  it("offers only live connections as the one allowed to ask", () => {
    expect(askConnectionChoices(db, NOW).map((choice) => choice.grantId)).toEqual([
      "grant-a",
      "grant-b",
    ]);
  });

  it("serves a test target that carries the task's token only to the sender", () => {
    const saved = setTask();
    if (saved.outcome !== "saved") throw new Error("not saved");
    const target = webhookTestTarget(db, saved.hook.id, "grant-a", NOW);
    expect(target?.hook).toMatchObject({ format: "claude_task", watchId: "watch-1", token: TOKEN });
    expect(target?.secrets).toEqual([]);
  });
});

describe("a watch's route", () => {
  it("takes the watch's own hook before an agent's webhook and the connection's hook", () => {
    setConnectionHook(db, {
      grantId: "grant-a",
      url: "http://agents.internal.example/omnesis",
      secret: SIGNING,
      rotate: false,
      actorTokenId: "portal-token",
      now: NOW,
    });
    const route = (watchId: string) =>
      connectionWatchReceivers(db, {
        grantId: "grant-a",
        watchId,
        agent: null,
        now: NOW,
        limit: 5,
      });
    expect(route("watch-1").kind).toBe("hook");
    setTask("watch-1");
    const hooked = route("watch-1");
    expect(hooked.kind).toBe("watch_hook");
    expect(hooked.endpoints).toHaveLength(1);
    expect(hooked.endpoints[0]).toMatchObject({ hookFormat: "claude_task" });
    // Another watch of the same connection keeps the connection's hook.
    expect(route("watch-2").kind).toBe("hook");
  });
});

describe("settling a watch hook's deliveries", () => {
  it("counts a signed hook's 2xx as the firing handled", () => {
    setSigned();
    const { firingId } = fire("watch-1");
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    expect(claim?.hook).toMatchObject({ format: "signed", watchId: "watch-1" });
    expect(claim?.ownerEntered).toBe(true);
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "delivered" },
      now: NOW + 10,
    });
    expect(handledAt(firingId)).toBe(NOW + 10);
  });

  it("does not count a task's 2xx as handled: the task still has to ask", () => {
    setTask();
    const { firingId } = fire("watch-1");
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    expect(claim?.ownerEntered).toBe(false);
    expect(claim?.secrets).toEqual([]);
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "delivered" },
      now: NOW + 10,
    });
    expect(deliveryStatus()).toEqual(["delivered"]);
    expect(handledAt(firingId)).toBeNull();
  });

  it("retries a task only on 429, honouring Retry-After within bounds, or a request that never left", () => {
    expect(claudeTaskRetries({ kind: "failed", failure: "http_4xx", status: 429 })).toBe(true);
    expect(
      claudeTaskRetries({ kind: "failed", failure: "connection_refused", requestSent: false }),
    ).toBe(true);
    expect(claudeTaskRetries({ kind: "failed", failure: "http_5xx", status: 500 })).toBe(false);
    expect(claudeTaskRetries({ kind: "failed", failure: "timeout", requestSent: true })).toBe(
      false,
    );
    expect(claudeTaskRetries({ kind: "failed", failure: "timeout" })).toBe(false);

    setTask();
    fire("watch-1");
    const [first] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    settleWebhookDelivery(db, {
      deliveryId: first!.deliveryId,
      attempts: first!.attempts,
      outcome: { kind: "failed", failure: "http_4xx", status: 429, retryAfterMs: 90_000 },
      now: NOW,
    });
    expect(deliveryStatus()).toEqual(["pending"]);
    expect(claimWebhookDeliveries(db, { now: NOW + 89_000, limit: 5 })).toHaveLength(0);
    const [second] = claimWebhookDeliveries(db, { now: NOW + 90_000, limit: 5 });
    expect(second?.attempts).toBe(2);
    settleWebhookDelivery(db, {
      deliveryId: second!.deliveryId,
      attempts: second!.attempts,
      outcome: { kind: "failed", failure: "connection_refused", requestSent: false },
      now: NOW + 90_000,
    });
    expect(deliveryStatus()).toEqual(["pending"]);
  });

  it("gives up on a task's firing after a 500 at once, and the firing is recorded not delivered", () => {
    setTask();
    const { sequence } = fire("watch-1");
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_5xx", status: 500, requestSent: true },
      now: NOW,
    });
    expect(deliveryStatus()).toEqual(["abandoned"]);
    const event = db
      .prepare<[number], Record<string, unknown>>("SELECT * FROM mcp_events WHERE sequence = ?")
      .get(sequence);
    expect(event).toBeDefined();
  });

  it("ends a signed hook's delivery at once on 410", () => {
    setSigned();
    fire("watch-1");
    const [claim] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    settleWebhookDelivery(db, {
      deliveryId: claim!.deliveryId,
      attempts: claim!.attempts,
      outcome: { kind: "failed", failure: "http_4xx", status: 410 },
      now: NOW,
    });
    expect(deliveryStatus()).toEqual(["abandoned"]);
  });

  it("tries a signed hook eight times over about a day", () => {
    expect(WATCH_HOOK_RETRY_DELAYS_MS).toHaveLength(7);
    const total = WATCH_HOOK_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0);
    expect(total).toBeGreaterThan(20 * 60 * 60_000);
    expect(total).toBeLessThan(26 * 60 * 60_000);
    expect(watchHookRetryDelay(1, undefined)).toBe(60_000);
    expect(watchHookRetryDelay(1, 90_000)).toBe(90_000);
    expect(watchHookRetryDelay(1, 3_600_000)).toBe(120_000);

    // A long suspension window, so this test sees retries end, not suspension.
    const timing = {
      suspendAfterMs: 7 * 24 * 60 * 60_000,
      watchHookRetryDelaysMs: WATCH_HOOK_RETRY_DELAYS_MS,
    };
    setSigned();
    fire("watch-1");
    let at = NOW;
    let tries = 0;
    for (;;) {
      const [claim] = claimWebhookDeliveries(db, { now: at, limit: 5 });
      if (!claim) break;
      tries += 1;
      settleWebhookDelivery(db, {
        deliveryId: claim.deliveryId,
        attempts: claim.attempts,
        outcome: { kind: "failed", failure: "http_5xx", status: 503 },
        now: at,
        timing,
      });
      at += 9 * 60 * 60_000;
      if (tries > 20) break;
    }
    expect(tries).toBe(8);
    expect(deliveryStatus()).toEqual(["abandoned"]);
  });

  it("suspends a hook that has failed for a day and names its watch once", () => {
    setSigned();
    fire("watch-1");
    // A second firing still waiting behind the first when the hook suspends.
    fire("watch-1");
    const timing = { suspendAfterMs: 1000, watchHookRetryDelaysMs: [10, 10, 10, 10, 10, 10, 10] };
    const [first] = claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    expect(
      settleWebhookDelivery(db, {
        deliveryId: first!.deliveryId,
        attempts: first!.attempts,
        outcome: { kind: "failed", failure: "http_5xx", status: 503 },
        now: NOW,
        timing,
      }).suspended,
    ).toBeNull();
    const [second] = claimWebhookDeliveries(db, { now: NOW + 1000, limit: 5 });
    const settled = settleWebhookDelivery(db, {
      deliveryId: second!.deliveryId,
      attempts: second!.attempts,
      outcome: { kind: "failed", failure: "http_5xx", status: 503 },
      now: NOW + 1000,
      timing,
    });
    expect(settled.suspended).toEqual({ subscriptionId: expect.any(String), watchId: "watch-1" });
    expect(getWatchHook(db, "watch-1", NOW + 1000)?.suspended).toBe(true);
    // Nothing is left waiting to go out in one burst once the hook is saved again.
    expect(deliveryStatus()).toEqual(["cancelled", "cancelled"]);
    // While suspended, new firings take the watch's next route.
    expect(
      connectionWatchReceivers(db, {
        grantId: "grant-a",
        watchId: "watch-1",
        agent: null,
        now: NOW + 1000,
        limit: 5,
      }).kind,
    ).toBe("none");
    // Saving it again resumes it.
    setSigned();
    expect(getWatchHook(db, "watch-1", NOW + 2000)?.suspended).toBe(false);
    expect(
      connectionWatchReceivers(db, {
        grantId: "grant-a",
        watchId: "watch-1",
        agent: null,
        now: NOW + 2000,
        limit: 5,
      }).kind,
    ).toBe("watch_hook");
  });
});

describe("timing a test gateway names", () => {
  it("reads both variables and ignores what does not parse", () => {
    expect(webhookDeliveryTimingFromEnv({})).toBeNull();
    expect(
      webhookDeliveryTimingFromEnv({
        OMNESIS_TEST_MCP_EVENTS_SUSPEND_AFTER_MS: "5000",
        OMNESIS_TEST_MCP_EVENTS_HOOK_RETRY_DELAYS_MS: "100, 200",
      }),
    ).toEqual({ suspendAfterMs: 5000, watchHookRetryDelaysMs: [100, 200] });
    expect(
      webhookDeliveryTimingFromEnv({ OMNESIS_TEST_MCP_EVENTS_HOOK_RETRY_DELAYS_MS: "soon" }),
    ).toBeNull();
  });
});

describe("the watch hook migration", () => {
  it("is idempotent and keeps one connection hook per connection", () => {
    addWatchHookColumns(db);
    addWatchHookColumns(db);
    const columns = db
      .prepare<[], { name: string }>(
        "SELECT name FROM pragma_table_info('mcp_event_subscriptions')",
      )
      .all()
      .map((row) => row.name);
    expect(columns).toEqual(
      expect.arrayContaining(["watch_id", "hook_format", "ask_grant_id", "awaiting_owner"]),
    );
    setConnectionHook(db, {
      grantId: "grant-a",
      url: "http://agents.internal.example/omnesis",
      secret: SIGNING,
      rotate: false,
      actorTokenId: null,
      now: NOW,
    });
    const indexes = db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'mcp_event_subscriptions'",
      )
      .all()
      .map((row) => row.name);
    expect(indexes).toContain("idx_mcp_event_subscriptions_owner_hook");
    expect(indexes).toContain("idx_mcp_event_subscriptions_watch_hook");
    const ownerHook = db
      .prepare<[], { sql: string }>(
        "SELECT sql FROM sqlite_master WHERE name = 'idx_mcp_event_subscriptions_owner_hook'",
      )
      .get();
    expect(ownerHook?.sql).toContain("watch_id IS NULL");
  });

  it("skips a table the agent host migration has not reached", () => {
    const bare = new Database(":memory:");
    bare.exec("CREATE TABLE mcp_event_subscriptions (id TEXT PRIMARY KEY)");
    addWatchHookColumns(bare);
    expect(
      bare.prepare("SELECT name FROM pragma_table_info('mcp_event_subscriptions')").all(),
    ).toEqual([{ name: "id" }]);
    bare.close();
  });
});
