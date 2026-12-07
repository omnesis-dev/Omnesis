// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner's routes for a connection's watch's instructions, over a real
 * schema and writer. Fixture data is invented.
 */

import Database from "better-sqlite3";
import { Hono } from "hono";
import { Scope, TokenId } from "@omnesis/types";
import { beforeEach, describe, expect, test } from "vitest";

import { createAccessLevel, defaultAuthorizationScope } from "../../access/store.js";
import { authorizeInteractiveAccess } from "../../access/test-utils.js";
import { runSchemaSetup } from "../../data/schema.js";
import {
  getWatchInstructions,
  requestWatchInstructionsChange,
  saveWatchInstructions,
} from "../../subscriptions/watch-instructions.js";
import { directWriteGate } from "../../write-gate.js";
import { errorResponse, HttpError } from "../errors.js";
import { StepUps } from "../step-up.js";
import { mountWatchInstructionsRoutes } from "./watch-instructions.js";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { Db } from "../../data/types.js";
import type { AppEnv } from "./types.js";

const ORIGIN = "https://omnesis.example.org";
const CSRF = "csrf-test-token";
const PORTAL = { "X-Test-Portal": "yes", "X-Omnesis-CSRF": CSRF };
const NOW = 1_800_000_000_000;

let db: Db;
let app: Hono<AppEnv>;
let grantId: string;
let enabled: boolean;

beforeEach(() => {
  enabled = true;
  db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  const level = createAccessLevel(db, {
    name: "Assistant",
    rules: [{ capability: "direct", sources: { mode: "all", sourceIds: [] } }],
    actorTokenId: "portal-token",
  });
  if (!level.ok) throw new Error(level.error);
  const principalId = authorizeInteractiveAccess(db, {
    selection: {
      kind: "new-connection",
      name: "Research assistant",
      level: { kind: "existing", levelId: level.value.id, expectedLevelRevision: 1 },
    },
    resource: `${ORIGIN}/mcp`,
    scope: defaultAuthorizationScope(),
  }).principalId;
  grantId = db
    .prepare<[string], { id: string }>("SELECT id FROM access_grants WHERE principal_id = ?")
    .get(principalId)!.id;
  const watches = {
    ownerInstructions: (watchId: string) =>
      watchId === "watch-1"
        ? (getWatchInstructions(db, watchId) ?? {
            current: { instructions: null, prefer: null },
            change: null,
          })
        : null,
  } as unknown as ConnectionWatchService;
  app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    if (c.req.header("X-Test-Portal") === "yes") {
      c.set("auth", {
        authMethod: "portal-session",
        deviceId: null,
        credentialDeviceId: null,
        tokenId: TokenId("00000000-0000-4000-8000-000000000001"),
        scopes: [Scope("admin")],
        csrfToken: CSRF,
      });
    }
    const app = c.req.header("X-Test-App");
    if (app) {
      // A paired phone app: a bearer token carrying the scope the test names.
      c.set("auth", {
        authMethod: "bearer",
        deviceId: "device-phone",
        tokenId: TokenId("00000000-0000-4000-8000-000000000002"),
        scopes: [Scope(app)],
      } as never);
    }
    // A gateway that requires a passkey step-up for loosening actions.
    if (c.req.header("X-Test-Step-Ups") === "required")
      c.set("stepUps", { required: () => true, available: () => true, take: () => false } as never);
    // A gateway whose owner confirmed a passkey, with the gateway's own rule
    // for who must step up: requests through the relay, and devices that
    // joined by signing in on their own.
    const joined = c.req.header("X-Test-Joined");
    if (joined)
      c.set(
        "stepUps",
        new StepUps({
          enrollment: () => ({ stepUpRequired: () => true, gatewayPasskey: () => ({}) }) as never,
          enrollmentMethod: (deviceId) => (deviceId === "device-phone" ? joined : undefined),
        }),
      );
    await next();
  });
  mountWatchInstructionsRoutes(app, {
    writer: directWriteGate(db),
    connectionWatches: () => watches,
    isEnabled: () => enabled,
    now: () => NOW,
  });
});

async function call(
  method: string,
  path = "",
  body?: unknown,
  watchId = "watch-1",
  headers: Record<string, string> = PORTAL,
) {
  const response = await app.request(
    `${ORIGIN}/admin/watch/watches/${watchId}/instructions${path}`,
    {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

function seed(): string {
  saveWatchInstructions(db, {
    grantId,
    watchId: "watch-1",
    version: { instructions: "File the fictional invoice.", prefer: "same_conversation" },
    now: NOW,
  });
  const requested = requestWatchInstructionsChange(db, {
    grantId,
    watchId: "watch-1",
    version: { instructions: "Archive the fictional invoice.", prefer: "fresh_run" },
    now: NOW + 1,
  });
  return requested.state.change!.id;
}

describe("a watch's instructions, from its watch page", () => {
  test("shows the approved version and the change that waits", async () => {
    expect((await call("GET")).body).toEqual({ instructions: null, prefer: null, change: null });
    const changeId = seed();
    expect((await call("GET")).body).toEqual({
      instructions: "File the fictional invoice.",
      prefer: "same_conversation",
      change: {
        id: changeId,
        instructions: "Archive the fictional invoice.",
        prefer: "fresh_run",
        requestedAt: new Date(NOW + 1).toISOString(),
        stepUpRequired: false,
      },
    });
  });

  test("says whether approving will ask this caller for a passkey", async () => {
    seed();
    const stepUps = { "X-Test-Step-Ups": "required" };
    const read = async (headers: Record<string, string>) =>
      (await call("GET", "", undefined, "watch-1", headers)).body["change"]?.stepUpRequired;
    expect(await read({ ...PORTAL, ...stepUps })).toBe(true);
    // An app is asked whether or not it says it can confirm with a passkey.
    expect(await read({ "X-Test-App": "admin", ...stepUps })).toBe(true);
    expect(await read({ "X-Test-App": "admin", "X-Omnesis-App-Step-Up": "1", ...stepUps })).toBe(
      true,
    );
    expect(await read(PORTAL)).toBe(false);
  });

  test("an app's approval needs a passkey step-up wherever the gateway asks for one, header or not", async () => {
    const changeId = seed();
    const stepUps = { "X-Test-Step-Ups": "required" };
    for (const headers of [
      { "X-Test-App": "admin", ...stepUps },
      { "X-Test-App": "admin", "X-Omnesis-App-Step-Up": "1", ...stepUps },
      { ...PORTAL, ...stepUps },
    ]) {
      const refused = await call(
        "POST",
        "/decide",
        { changeId, decision: "approve" },
        "watch-1",
        headers,
      );
      expect(refused.status).toBe(428);
      expect(refused.body["code"]).toBe("STEP_UP_REQUIRED");
    }
    expect(getWatchInstructions(db, "watch-1")?.change?.id).toBe(changeId);
    // Keeping the current instructions makes nothing looser and asks for nothing.
    const kept = await call("POST", "/decide", { changeId, decision: "keep" }, "watch-1", {
      "X-Test-App": "admin",
      ...stepUps,
    });
    expect(kept.status).toBe(200);
    expect(kept.body["change"]).toBeNull();
  });

  test("approving the change makes it the approved version", async () => {
    const changeId = seed();
    const approved = await call("POST", "/decide", { changeId, decision: "approve" });
    expect(approved.status).toBe(200);
    expect(approved.body).toEqual({
      instructions: "Archive the fictional invoice.",
      prefer: "fresh_run",
      change: null,
    });
    // The decision is recorded in the access ledger, without the text.
    const audit = db
      .prepare<[], { event_type: string; detail: string }>(
        "SELECT event_type, detail FROM access_audit_events WHERE event_type LIKE 'watch-instructions-%' ORDER BY occurred_at",
      )
      .all();
    expect(audit.map((row) => row.event_type).sort()).toEqual([
      "watch-instructions-change-approved",
      "watch-instructions-change-requested",
      "watch-instructions-saved",
    ]);
    expect(audit.every((row) => !row.detail.includes("invoice"))).toBe(true);
  });

  test("keeping the current version drops the change", async () => {
    const changeId = seed();
    const kept = await call("POST", "/decide", { changeId, decision: "keep" });
    expect(kept.body).toEqual({
      instructions: "File the fictional invoice.",
      prefer: "same_conversation",
      change: null,
    });
  });

  test("an app request through the relay or from a device that joined on its own is asked for a passkey", async () => {
    const changeId = seed();
    const asked: Array<Record<string, string>> = [
      { "X-Test-App": "admin", "X-Test-Joined": "code", "X-Omnesis-Cloud-Relay": "1" },
      { "X-Test-App": "admin", "X-Test-Joined": "automatic" },
    ];
    for (const headers of asked) {
      expect((await call("GET", "", undefined, "watch-1", headers)).body["change"]).toMatchObject({
        stepUpRequired: true,
      });
      const refused = await call(
        "POST",
        "/decide",
        { changeId, decision: "approve" },
        "watch-1",
        headers,
      );
      expect(refused.status).toBe(428);
      expect(refused.body["code"]).toBe("STEP_UP_REQUIRED");
    }
    // A phone paired by code on the home network is not asked.
    const local = { "X-Test-App": "admin", "X-Test-Joined": "code" };
    expect((await call("GET", "", undefined, "watch-1", local)).body["change"]).toMatchObject({
      stepUpRequired: false,
    });
    const approved = await call(
      "POST",
      "/decide",
      { changeId, decision: "approve" },
      "watch-1",
      local,
    );
    expect(approved.status).toBe(200);
  });

  test("a paired app with the admin scope decides a change, as it approves a watch", async () => {
    const changeId = seed();
    const pending = await call("GET", "", undefined, "watch-1", { "X-Test-App": "admin" });
    expect(pending.body["change"]).toMatchObject({ id: changeId });
    const decided = await call("POST", "/decide", { changeId, decision: "approve" }, "watch-1", {
      "X-Test-App": "admin",
    });
    expect(decided.status).toBe(200);
    expect(decided.body).toMatchObject({ instructions: "Archive the fictional invoice." });
  });

  test("a token without the admin scope cannot decide", async () => {
    const changeId = seed();
    const refused = await call("POST", "/decide", { changeId, decision: "approve" }, "watch-1", {
      "X-Test-App": "read",
    });
    expect(refused.status).toBe(403);
    expect(getWatchInstructions(db, "watch-1")?.change?.id).toBe(changeId);
  });

  test("refuses a decision about a change that no longer waits", async () => {
    const changeId = seed();
    expect(
      (await call("POST", "/decide", { changeId: "wic_other", decision: "approve" })).status,
    ).toBe(404);
    await call("POST", "/decide", { changeId, decision: "keep" });
    expect((await call("POST", "/decide", { changeId, decision: "approve" })).status).toBe(404);
    expect((await call("POST", "/decide", { changeId, decision: "maybe" })).status).toBe(400);
  });

  test("answers 404 for a watch no connection keeps, and while Watches is off", async () => {
    expect((await call("GET", "", undefined, "watch-unknown")).status).toBe(404);
    const changeId = seed();
    enabled = false;
    expect((await call("GET")).status).toBe(404);
    expect((await call("POST", "/decide", { changeId, decision: "approve" })).status).toBe(404);
    expect(getWatchInstructions(db, "watch-1")?.change?.id).toBe(changeId);
  });
});
