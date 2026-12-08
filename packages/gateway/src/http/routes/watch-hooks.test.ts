// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner's routes for a watch's own hook, over a real schema and writer,
 * with a transport that records what it would send. Fixture data is invented.
 */

import Database from "better-sqlite3";
import { Hono } from "hono";
import { Scope, TokenId } from "@omnesis/types";
import { beforeEach, describe, expect, test } from "vitest";

import { createAccessLevel, defaultAuthorizationScope } from "../../access/store.js";
import { authorizeInteractiveAccess } from "../../access/test-utils.js";
import { runSchemaSetup } from "../../data/schema.js";
import { proposeWatchHook, watchHookApprovalDestination } from "../../mcp/events/watch-hook.js";
import { directWriteGate } from "../../write-gate.js";
import { errorResponse, HttpError } from "../errors.js";
import { mountWatchHookRoutes } from "./watch-hooks.js";
import type { ConnectionWatchService } from "../../subscriptions/connection-watches.js";
import type { WebhookTransport } from "../../mcp/events/webhook-transport.js";
import type { Db } from "../../data/types.js";
import type { AppEnv } from "./types.js";

const ORIGIN = "https://omnesis.example.org";
const CSRF = "csrf-test-token";
const PORTAL = { "X-Test-Portal": "yes", "X-Omnesis-CSRF": CSRF };
const TRIGGER = "https://api.anthropic.com/v1/claude_code/routines/trig_01RouteTask/fire";
const TOKEN = "sk-example-route-token-0123456789";
const NOW = 1_800_000_000_000;

let db: Db;
let app: Hono<AppEnv>;
let grantId: string;
let otherGrantId: string;
let enabled: boolean;
let clock: number;
let sent: Array<{ url: string; headers: Record<string, string>; body: string; owner: boolean }>;

const transport: WebhookTransport = {
  acceptsUrl: (url, options) => {
    if (!URL.canParse(url)) return false;
    const { protocol } = new URL(url);
    return protocol === "https:" || (protocol === "http:" && options?.ownerEntered === true);
  },
  post: async (url, headers, body, options) => {
    sent.push({ url, headers, body, owner: options?.ownerEntered === true });
    return { ok: true, status: 200, body: Buffer.alloc(0), headers: {} };
  },
};

function connection(name: string, levelId: string): string {
  const principalId = authorizeInteractiveAccess(db, {
    selection: {
      kind: "new-connection",
      name,
      level: { kind: "existing", levelId, expectedLevelRevision: 1 },
    },
    resource: `${ORIGIN}/mcp`,
    scope: defaultAuthorizationScope(),
  }).principalId;
  return db
    .prepare<[string], { id: string }>("SELECT id FROM access_grants WHERE principal_id = ?")
    .get(principalId)!.id;
}

beforeEach(() => {
  enabled = true;
  clock = NOW;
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
  grantId = connection("Fictional agent host", level.value.id);
  otherGrantId = connection("Research assistant", level.value.id);
  const watches = {
    claudeTaskOrigin: "https://api.anthropic.com",
    hookSubject: (watchId: string) =>
      watchId === "watch-1"
        ? { grantId, label: "Parcel shipped", purpose: "Tell me when a parcel ships" }
        : null,
  } as unknown as ConnectionWatchService;
  app = new Hono<AppEnv>();
  app.onError((error, c) => {
    if (error instanceof HttpError) return errorResponse(c, error);
    throw error;
  });
  app.use("*", async (c, next) => {
    // A gateway that requires a passkey step-up for loosening actions.
    if (c.req.header("X-Test-Step-Ups") === "required")
      c.set("stepUps", { required: () => true, available: () => true, take: () => false } as never);
    if (c.req.header("X-Test-App") === "yes") {
      c.set("auth", {
        authMethod: "bearer",
        deviceId: null,
        credentialDeviceId: null,
        tokenId: TokenId("00000000-0000-4000-8000-000000000002"),
        scopes: [Scope("admin")],
      } as never);
    } else if (c.req.header("X-Test-Portal") === "yes") {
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
  mountWatchHookRoutes(app, {
    db,
    writer: directWriteGate(db),
    transport,
    connectionWatches: () => watches,
    isEnabled: () => enabled,
    now: () => clock,
  });
});

async function call(method: string, path = "", body?: unknown, watchId = "watch-1") {
  const response = await app.request(`${ORIGIN}/admin/watch/watches/${watchId}/hook${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...PORTAL },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, any> };
}

describe("a watch's hook, from its watch page", () => {
  test("is a signed webhook at an address the owner typed, its secret shown once", async () => {
    const empty = await call("GET");
    expect(empty.body.hook).toBeNull();
    expect(empty.body.askConnections.map((c: { grantId: string }) => c.grantId)).toEqual(
      expect.arrayContaining([grantId, otherGrantId]),
    );

    const made = await call("PUT", "", {
      format: "signed",
      url: "http://receiver.internal.example/omnesis",
    });
    expect(made.status).toBe(201);
    expect(made.body.secret).toMatch(/^whsec_/);
    expect(JSON.stringify((await call("GET")).body)).not.toContain(made.body.secret);

    const rotated = await call("POST", "/rotate");
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(made.body.secret);
  });

  test("is a Claude task at Anthropic's trigger address only, its token never sent back", async () => {
    for (const url of [
      "https://hooks.example.com/v1/claude_code/routines/trig_01RouteTask/fire",
      "https://api.anthropic.com/v1/claude_code/routines/trig_01RouteTask/fire/",
      "http://api.anthropic.com/v1/claude_code/routines/trig_01RouteTask/fire",
    ]) {
      expect((await call("PUT", "", { format: "claude_task", url, token: TOKEN })).status).toBe(
        400,
      );
    }
    expect(
      (await call("PUT", "", { format: "claude_task", url: TRIGGER, token: "short" })).status,
    ).toBe(400);
    expect(
      (
        await call("PUT", "", {
          format: "claude_task",
          url: TRIGGER,
          token: TOKEN,
          askGrantId: "grant-unknown",
        })
      ).status,
    ).toBe(400);

    const made = await call("PUT", "", {
      format: "claude_task",
      url: TRIGGER,
      token: TOKEN,
      askGrantId: otherGrantId,
    });
    expect(made.status).toBe(200);
    expect(made.body).not.toHaveProperty("secret");
    expect(made.body.hook).toMatchObject({
      triggerId: "trig_01RouteTask",
      askGrantId: otherGrantId,
    });
    expect(JSON.stringify(made.body)).not.toContain(TOKEN);
    expect(JSON.stringify((await call("GET")).body)).not.toContain(TOKEN);
    // A task has no signing secret to rotate.
    expect((await call("POST", "/rotate")).status).toBe(404);
  });

  test("sends a test that says it is a test, spaced ten seconds apart", async () => {
    await call("PUT", "", { format: "claude_task", url: TRIGGER, token: TOKEN });
    const tested = await call("POST", "/test");
    expect(tested.status).toBe(200);
    expect(tested.body.result).toMatchObject({ delivered: true, host: "api.anthropic.com" });
    const [post] = sent;
    expect(post!.url).toBe(TRIGGER);
    expect(post!.owner).toBe(false);
    expect(post!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    const text = JSON.parse(post!.body).text as string;
    expect(text).toContain("test");
    expect(text).not.toContain("firingId");
    expect(JSON.stringify(tested.body)).not.toContain(TOKEN);

    expect((await call("POST", "/test")).status).toBe(429);
    clock += 10_000;
    expect((await call("POST", "/test")).status).toBe(200);

    clock += 10_000;
    await call("PUT", "", { format: "signed", url: "http://receiver.internal.example/omnesis" });
    await call("POST", "/test");
    const signed = sent[sent.length - 1]!;
    expect(signed.owner).toBe(true);
    expect(signed.headers["webhook-signature"]).toMatch(/^v1,/);
    expect(JSON.parse(signed.body)).toMatchObject({ data: { test: true } });
  });

  test("confirms an agent's task with the connection the owner picks", async () => {
    proposeWatchHook(db, {
      grantId,
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    expect((await call("GET")).body.hook).toMatchObject({
      awaitingOwner: true,
      suppliedBy: "agent",
    });
    expect((await call("POST", "/confirm", { askGrantId: "grant-unknown" })).status).toBe(400);
    const confirmed = await call("POST", "/confirm", { askGrantId: otherGrantId });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.hook).toMatchObject({ awaitingOwner: false, askGrantId: otherGrantId });
    expect((await call("POST", "/confirm", {})).status).toBe(404);
  });

  test("lets an app confirm or remove an agent's task with its admin token", async () => {
    const asApp = async (method: string, path: string, body?: unknown) => {
      const response = await app.request(`${ORIGIN}/admin/watch/watches/watch-1/hook${path}`, {
        method,
        headers: { "Content-Type": "application/json", "X-Test-App": "yes" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };
    proposeWatchHook(db, {
      grantId,
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    expect(
      (await asApp("PUT", "", { format: "signed", url: "https://receiver.example.com/x" })).status,
    ).toBe(403);
    const confirmed = await asApp("POST", "/confirm", {});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.hook).toMatchObject({ awaitingOwner: false, askGrantId: grantId });
    expect(await asApp("DELETE", "")).toEqual({ status: 200, body: { removed: true } });
  });

  test("asks an app for the passkey to confirm a task, whatever the app says it can do", async () => {
    proposeWatchHook(db, {
      grantId,
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    const appHeaderCases: Record<string, string>[] = [{}, { "X-Omnesis-App-Step-Up": "1" }];
    for (const appHeaders of appHeaderCases) {
      const response = await app.request(`${ORIGIN}/admin/watch/watches/watch-1/hook/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Test-App": "yes",
          "X-Test-Step-Ups": "required",
          ...appHeaders,
        },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(428);
      expect(((await response.json()) as { code: string }).code).toBe("STEP_UP_REQUIRED");
    }
    expect((await call("GET")).body.hook).toMatchObject({ awaitingOwner: true });
  });

  test("removes the task an app names only while it still waits", async () => {
    proposeWatchHook(db, {
      grantId,
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    const waiting = watchHookApprovalDestination(db, "watch-1", NOW)!.hookId!;
    const remove = async (query: string) => {
      const response = await app.request(`${ORIGIN}/admin/watch/watches/watch-1/hook${query}`, {
        method: "DELETE",
        headers: { "X-Test-App": "yes" },
      });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };

    expect((await remove("?awaitingHookId=hook-unknown")).status).toBe(409);
    expect((await remove("?awaitingHookId=")).status).toBe(400);
    // Confirmed in the portal meanwhile: the app's Remove leaves it.
    expect((await call("POST", "/confirm", {})).status).toBe(200);
    const raced = await remove(`?awaitingHookId=${encodeURIComponent(waiting)}`);
    expect(raced.status).toBe(409);
    expect(raced.body.code).toBe("TASK_NOT_AWAITING");
    expect((await call("GET")).body.hook).toMatchObject({ id: waiting, awaitingOwner: false });

    // Nothing left: 404, as for an app that names no task.
    expect(await remove("")).toEqual({ status: 200, body: { removed: true } });
    expect((await remove(`?awaitingHookId=${encodeURIComponent(waiting)}`)).status).toBe(404);

    proposeWatchHook(db, {
      grantId,
      watchId: "watch-1",
      url: TRIGGER,
      token: TOKEN,
      purpose: null,
      now: NOW,
    });
    const next = watchHookApprovalDestination(db, "watch-1", NOW)!.hookId!;
    expect(await remove(`?awaitingHookId=${encodeURIComponent(next)}`)).toEqual({
      status: 200,
      body: { removed: true },
    });
    expect((await call("GET")).body.hook).toBeNull();
  });

  test("is removed, and is only a connection watch's", async () => {
    await call("PUT", "", { format: "signed", url: "https://receiver.example.com/omnesis" });
    expect(await call("DELETE")).toEqual({ status: 200, body: { removed: true } });
    expect((await call("DELETE")).status).toBe(404);
    expect((await call("GET", "", undefined, "watch-other")).status).toBe(404);
  });

  test("while Watches is off, a hook set before can be read and removed, and nothing else", async () => {
    await call("PUT", "", { format: "claude_task", url: TRIGGER, token: TOKEN });
    enabled = false;
    for (const [method, path, body] of [
      ["PUT", "", { format: "signed", url: "https://receiver.example.com/omnesis" }],
      ["POST", "/test", undefined],
      ["POST", "/confirm", {}],
    ] as const) {
      expect((await call(method, path, body)).status).toBe(404);
    }
    expect(sent).toHaveLength(0);
    const read = await call("GET");
    expect(read.body.hook).toMatchObject({ triggerId: "trig_01RouteTask" });
    expect(read.body.askConnections).toEqual([]);
    expect(await call("DELETE")).toEqual({ status: 200, body: { removed: true } });
    expect((await call("GET")).status).toBe(404);
  });
});
