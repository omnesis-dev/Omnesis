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
    await next();
  });
  mountWatchInstructionsRoutes(app, {
    writer: directWriteGate(db),
    connectionWatches: () => watches,
    isEnabled: () => enabled,
    now: () => NOW,
  });
});

async function call(method: string, path = "", body?: unknown, watchId = "watch-1") {
  const response = await app.request(
    `${ORIGIN}/admin/watch/watches/${watchId}/instructions${path}`,
    {
      method,
      headers: { "Content-Type": "application/json", ...PORTAL },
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
      },
    });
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
