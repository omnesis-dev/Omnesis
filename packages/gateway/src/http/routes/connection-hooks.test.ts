// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner's routes for a connection's hook, over a real schema and writer,
 * with a transport that records what it would send. Fixture data is invented.
 */

import Database from "better-sqlite3";
import { Hono } from "hono";
import { Scope, TokenId } from "@omnesis/types";
import { beforeEach, describe, expect, test } from "vitest";

import { createAccessLevel, defaultAuthorizationScope } from "../../access/store.js";
import { authorizeInteractiveAccess } from "../../access/test-utils.js";
import { runSchemaSetup } from "../../data/schema.js";
import { signWebhook } from "../../mcp/events/webhook-signing.js";
import { directWriteGate } from "../../write-gate.js";
import { errorResponse, HttpError } from "../errors.js";
import { mountConnectionHookRoutes } from "./connection-hooks.js";
import type { WebhookTransport } from "../../mcp/events/webhook-transport.js";
import type { Db } from "../../data/types.js";
import type { AppEnv } from "./types.js";

const ORIGIN = "https://omnesis.example.org";
const CSRF = "csrf-test-token";
const PORTAL = { "X-Test-Portal": "yes", "X-Omnesis-CSRF": CSRF };

let db: Db;
let app: Hono<AppEnv>;
let connectionId: string;
let enabled: boolean;
let sent: Array<{ url: string; headers: Record<string, string>; body: string; owner: boolean }>;

const transport: WebhookTransport = {
  acceptsUrl: (url, options) => {
    if (!URL.canParse(url)) return false;
    const { protocol } = new URL(url);
    return protocol === "https:" || (protocol === "http:" && options?.ownerEntered === true);
  },
  post: async (url, headers, body, options) => {
    sent.push({ url, headers, body, owner: options?.ownerEntered === true });
    return { ok: true, status: 204, body: Buffer.alloc(0), headers: {} };
  },
};

beforeEach(() => {
  enabled = true;
  sent = [];
  db = new Database(":memory:") as unknown as Db;
  db.pragma("foreign_keys = ON");
  runSchemaSetup(db);
  const level = createAccessLevel(db, {
    name: "Agent host",
    rules: [{ capability: "direct", sources: { mode: "all", sourceIds: [] } }],
    actorTokenId: "portal-token",
  });
  if (!level.ok) throw new Error(level.error);
  connectionId = authorizeInteractiveAccess(db, {
    selection: {
      kind: "new-connection",
      name: "Fictional agent host",
      level: { kind: "existing", levelId: level.value.id, expectedLevelRevision: 1 },
    },
    resource: `${ORIGIN}/mcp`,
    scope: defaultAuthorizationScope(),
  }).principalId;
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
  mountConnectionHookRoutes(app, {
    db,
    writer: directWriteGate(db),
    transport,
    isEnabled: () => enabled,
    now: () => 1_800_000_000_000,
  });
});

async function call(method: string, path = "", body?: unknown, id = connectionId) {
  const response = await app.request(`${ORIGIN}/admin/access/connections/${id}/hook${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...PORTAL },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("a connection's hook, from Settings → Access", () => {
  test("is set at an address the owner typed, private or not, and its secret is shown once", async () => {
    expect(await call("GET")).toEqual({ status: 200, body: { hook: null } });

    const made = await call("PUT", "", { url: "http://agents.internal.example/omnesis" });
    expect(made.status).toBe(201);
    expect(made.body.secret).toMatch(/^whsec_/);
    expect(made.body.hook).toMatchObject({ host: "agents.internal.example", suspended: false });

    const read = await call("GET");
    expect(read.body.hook).toMatchObject({ url: "http://agents.internal.example/omnesis" });
    expect(JSON.stringify(read.body)).not.toContain(made.body.secret);

    // Moving it keeps the secret, and says nothing of it.
    const moved = await call("PUT", "", { url: "https://agents.example.com/omnesis" });
    expect(moved.status).toBe(200);
    expect(moved.body).not.toHaveProperty("secret");
  });

  test("refuses an address no transport sends to", async () => {
    for (const url of ["ftp://agents.example.com/x", "not a url"]) {
      const refused = await call("PUT", "", { url });
      expect(refused.status).toBe(400);
    }
    expect((await call("GET")).body.hook).toBeNull();
  });

  test("hands out a new secret on rotation", async () => {
    const made = await call("PUT", "", { url: "https://agents.example.com/omnesis" });
    const rotated = await call("POST", "/rotate");
    expect(rotated.status).toBe(200);
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(made.body.secret);
    expect(rotated.body.hook.previousSecretSigning).toBe(true);
  });

  test("sends a signed test firing, as an address the owner typed", async () => {
    const made = await call("PUT", "", { url: "http://agents.internal.example/omnesis" });
    const tested = await call("POST", "/test");
    expect(tested).toEqual({
      status: 200,
      body: { result: { host: "agents.internal.example", delivered: true } },
    });
    const [post] = sent;
    expect(post).toMatchObject({ url: "http://agents.internal.example/omnesis", owner: true });
    expect(JSON.parse(post!.body)).toMatchObject({
      name: "omnesis.watch.fired",
      data: { test: true },
    });
    const expected = signWebhook({
      secrets: [made.body.secret],
      webhookId: post!.headers["webhook-id"]!,
      timestampSeconds: Number(post!.headers["webhook-timestamp"]),
      body: post!.body,
    });
    expect(post!.headers["webhook-signature"]).toBe(expected);
    // A second test straight after is refused, and nothing more is sent.
    expect((await call("POST", "/test")).status).toBe(429);
    expect(sent).toHaveLength(1);
  });

  test("is removed, and every route says so after", async () => {
    await call("PUT", "", { url: "https://agents.example.com/omnesis" });
    expect(await call("DELETE")).toEqual({ status: 200, body: { removed: true } });
    expect((await call("GET")).body.hook).toBeNull();
    for (const [method, path] of [
      ["DELETE", ""],
      ["POST", "/rotate"],
      ["POST", "/test"],
    ] as const) {
      expect((await call(method, path)).status).toBe(404);
    }
  });

  test("is not there for an unknown connection, or while Watches is off", async () => {
    expect((await call("GET", "", undefined, "00000000-0000-4000-8000-0000000000ff")).status).toBe(
      404,
    );
    expect((await call("GET", "", undefined, "not-a-connection")).status).toBe(404);
    enabled = false;
    expect((await call("GET")).status).toBe(404);
    expect((await call("PUT", "", { url: "https://agents.example.com/omnesis" })).status).toBe(404);
    expect((await call("GET")).status).toBe(404);
  });

  test("while Watches is off, a hook set before can be read and removed, and nothing else", async () => {
    await call("PUT", "", { url: "https://agents.example.com/omnesis" });
    enabled = false;
    for (const [method, path, body] of [
      ["PUT", "", { url: "https://agents.example.com/elsewhere" }],
      ["POST", "/rotate", undefined],
      ["POST", "/test", undefined],
    ] as const) {
      expect((await call(method, path, body)).status).toBe(404);
    }
    expect(sent).toHaveLength(0);
    expect((await call("GET")).body.hook).toMatchObject({
      url: "https://agents.example.com/omnesis",
    });
    expect(await call("DELETE")).toEqual({ status: 200, body: { removed: true } });
    expect((await call("GET")).status).toBe(404);
  });
});
