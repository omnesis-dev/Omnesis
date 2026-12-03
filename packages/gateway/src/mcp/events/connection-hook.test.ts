// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The hook the owner sets on a connection, against a real schema. Fixture
 * data is invented.
 */

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import {
  getConnectionHook,
  newConnectionHookSecret,
  removeConnectionHook,
  setConnectionHook,
} from "./connection-hook.js";
import {
  claimWebhookDeliveries,
  DROP_SUSPENDED_AFTER_MS,
  MAX_WEBHOOKS_PER_CONNECTION,
  readWebhook,
  SECRET_ROTATION_GRACE_MS,
  subscribeWebhook,
  unsubscribeWebhook,
  webhookTestTarget,
} from "./store.js";
import { WATCH_FIRED_EVENT } from "./protocol.js";
import { parseWebhookSecret } from "./webhook-signing.js";
import type { Db } from "../../data/types.js";

const NOW = 1_800_000_000_000;
const FIRST = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
const SECOND = `whsec_${Buffer.alloc(32, 2).toString("base64")}`;

let db: Db;

function grant(id: string, revoked = false): void {
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at, revoked_at) VALUES (?, ?, 'interactive', ?, ?, NULL)",
  ).run(`principal-${id}`, "Fictional agent host", NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, `principal-${id}`, "Northstar", NOW, NOW, revoked ? NOW : null);
}

function set(input: Partial<Parameters<typeof setConnectionHook>[1]> = {}) {
  return setConnectionHook(db, {
    grantId: "grant-a",
    url: "http://agents.internal.example/omnesis",
    secret: FIRST,
    rotate: false,
    actorTokenId: "portal-token",
    now: NOW,
    ...input,
  });
}

function auditTypes(): string[] {
  return db
    .prepare<[], { event_type: string }>(
      "SELECT event_type FROM access_audit_events ORDER BY rowid",
    )
    .all()
    .map((row) => row.event_type);
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  grant("grant-a");
  grant("grant-gone", true);
});

afterEach(() => db.close());

describe("a connection's hook", () => {
  it("makes a fresh secret that webhook receivers can parse", () => {
    const secret = newConnectionHookSecret();
    expect(parseWebhookSecret(secret)).not.toBeNull();
    expect(newConnectionHookSecret()).not.toBe(secret);
  });

  it("is made with its secret, which is handed back that once", () => {
    expect(getConnectionHook(db, "grant-a", NOW)).toBeNull();
    const made = set();
    expect(made).toMatchObject({
      outcome: "saved",
      secret: FIRST,
      hook: {
        url: "http://agents.internal.example/omnesis",
        host: "agents.internal.example",
        suspended: false,
        secretRotatedAt: null,
        previousSecretSigning: false,
      },
    });
    const read = getConnectionHook(db, "grant-a", NOW);
    expect(read).not.toHaveProperty("secret");
    expect(read?.url).toBe("http://agents.internal.example/omnesis");
    expect(auditTypes()).toContain("connection-hook-set");
  });

  it("is refused for a connection that is not live", () => {
    expect(set({ grantId: "grant-gone" })).toEqual({ outcome: "not_found" });
    expect(set({ grantId: "grant-missing" })).toEqual({ outcome: "not_found" });
  });

  it("moves to a new address keeping its secret, and saving it resumes a suspended hook", () => {
    const made = set();
    const id = made.outcome === "saved" ? made.hook.id : "";
    db.prepare(
      "UPDATE mcp_event_subscriptions SET active = 0, suspended_at = ?, failed_since = ? WHERE id = ?",
    ).run(NOW, NOW - 1000, id);
    expect(getConnectionHook(db, "grant-a", NOW)?.suspended).toBe(true);

    const moved = set({ url: "https://agents.example.com/omnesis", secret: SECOND });
    expect(moved).toMatchObject({ outcome: "saved", hook: { id, suspended: false } });
    expect(moved).not.toHaveProperty("secret");
    expect(readWebhook(db, id)).toMatchObject({
      url: "https://agents.example.com/omnesis",
      secret: FIRST,
      active: 1,
      suspended_at: null,
    });
    expect(auditTypes()).toContain("connection-hook-updated");
  });

  it("signs with the old secret beside a rotated one for the grace period only", () => {
    const made = set();
    const id = made.outcome === "saved" ? made.hook.id : "";
    const rotated = set({ secret: SECOND, rotate: true, now: NOW + 1000 });
    expect(rotated).toMatchObject({
      outcome: "saved",
      secret: SECOND,
      hook: { previousSecretSigning: true, secretRotatedAt: NOW + 1000 },
    });
    expect(webhookTestTarget(db, id, "grant-a", NOW + 2000)?.secrets).toEqual([SECOND, FIRST]);
    const later = NOW + 1000 + SECRET_ROTATION_GRACE_MS + 1;
    expect(webhookTestTarget(db, id, "grant-a", later)?.secrets).toEqual([SECOND]);
    expect(getConnectionHook(db, "grant-a", later)?.previousSecretSigning).toBe(false);
    expect(auditTypes()).toContain("connection-hook-rotated");
  });

  it("is an address the owner typed, sent to as one", () => {
    const made = set();
    const id = made.outcome === "saved" ? made.hook.id : "";
    expect(webhookTestTarget(db, id, "grant-a", NOW)?.ownerEntered).toBe(true);
  });

  it("is removed by the owner, with its queued messages", () => {
    const made = set();
    const id = made.outcome === "saved" ? made.hook.id : "";
    // The queued message's event is not planted; only its row is under test.
    db.pragma("foreign_keys = OFF");
    db.prepare(
      `INSERT INTO mcp_event_deliveries (id, event_subscription_id, event_sequence, kind, webhook_id, status, next_attempt_at, created_at)
       VALUES ('d-1', ?, 1, 'event', 'msg_1', 'pending', ?, ?)`,
    ).run(id, NOW, NOW);

    expect(removeConnectionHook(db, { grantId: "grant-a", actorTokenId: null, now: NOW })).toBe(
      true,
    );
    expect(getConnectionHook(db, "grant-a", NOW)).toBeNull();
    expect(readWebhook(db, id)?.terminated_at).toBe(NOW);
    expect(
      db
        .prepare<[], { status: string }>("SELECT status FROM mcp_event_deliveries WHERE id = 'd-1'")
        .get()?.status,
    ).not.toBe("pending");
    expect(removeConnectionHook(db, { grantId: "grant-a", actorTokenId: null, now: NOW })).toBe(
      false,
    );
    // A new one may be set after.
    expect(set({ secret: SECOND })).toMatchObject({ outcome: "saved", secret: SECOND });
  });

  it("is never dropped for long failure, never counted, refreshed or removed as an app's webhook", () => {
    const made = set();
    const id = made.outcome === "saved" ? made.hook.id : "";
    db.prepare("UPDATE mcp_event_subscriptions SET active = 0, suspended_at = ? WHERE id = ?").run(
      NOW - DROP_SUSPENDED_AFTER_MS - 1,
      id,
    );
    claimWebhookDeliveries(db, { now: NOW, limit: 5 });
    expect(readWebhook(db, id)?.terminated_at).toBeNull();

    // An app cannot remove the owner's hook by naming its id.
    expect(unsubscribeWebhook(db, { id, grantId: "grant-a", now: NOW })).toBe(false);
    expect(readWebhook(db, id)?.terminated_at).toBeNull();

    // The hook takes none of the app's own webhook allowance.
    for (let index = 0; index < MAX_WEBHOOKS_PER_CONNECTION; index += 1) {
      const result = subscribeWebhook(db, {
        id: `sub_${index}`,
        grantId: "grant-a",
        principalId: "principal-grant-a",
        credentialId: "cred-a",
        agent: null,
        name: WATCH_FIRED_EVENT,
        argumentsJson: "{}",
        watchId: null,
        url: `https://hooks.example.com/${index}`,
        secret: SECOND,
        dialect: "mcp",
        cursor: null,
        ttlMs: undefined,
        verifiedAt: NOW,
        now: NOW,
      });
      expect(result.outcome).toBe("subscribed");
    }
  });
});
