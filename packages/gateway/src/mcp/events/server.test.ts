// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHmac } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSchemaSetup } from "../../data/schema.js";
import { answersChallenge, eventsCapabilities, registerMcpEventsHandlers } from "./server.js";
import { subscribeWebhook, unsubscribeWebhook } from "./store.js";
import { WATCH_FIRED_EVENT, type EventsDialect } from "./protocol.js";
import { parseWebhookSecret } from "./webhook-signing.js";
import type { Db } from "../../data/types.js";
import type { WebhookPostResult, WebhookTransport } from "./webhook-transport.js";

const NOW = 1_800_000_000_000;
const SECRET = `whsec_${Buffer.alloc(32, 3).toString("base64")}`;
const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "fixture-client", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {
    extensions: { "io.modelcontextprotocol/events": {} },
  },
};

let db: Db;
let posts: Array<{ url: string; headers: Record<string, string>; body: string }>;
let reply: (body: string) => WebhookPostResult;
let admitted: boolean;
/** Sent as `Mcp-Name` instead of `params.name`; null sends no header. */
let nameHeader: string | null | undefined;

const transport: WebhookTransport = {
  acceptsUrl: (url) => url.startsWith("https://"),
  async post(url, headers, body) {
    posts.push({ url, headers, body });
    return reply(body);
  },
};

const echo = (body: string): WebhookPostResult => ({
  ok: true,
  status: 200,
  body: Buffer.from(
    JSON.stringify({ challenge: (JSON.parse(body) as { challenge: string }).challenge }),
  ),
});

function handler(dialect: EventsDialect) {
  return createMcpHandler(
    async () => {
      const server = new McpServer(
        { name: "omnesis-test", version: "1" },
        {
          capabilities: { tools: { listChanged: false }, ...eventsCapabilities() } as never,
          supportedProtocolVersions: ["2026-07-28", "2025-11-25", "2025-03-26"],
        },
      );
      registerMcpEventsHandlers(server, {
        connection: { grantId: "grant-a", principalId: "principal-a", credentialId: "cred-a" },
        dialect,
        db,
        writer: {
          subscribeWebhook: async (input) => subscribeWebhook(db, input),
          unsubscribeWebhook: async (input) => unsubscribeWebhook(db, input),
        },
        transport,
        admitVerification: () => admitted,
        now: () => NOW,
      });
      return server;
    },
    { legacy: "stateless", responseMode: "json", maxSubscriptions: 0 } as never,
  );
}

async function call(
  method: string,
  params: Record<string, unknown>,
  modern = true,
  dialect: EventsDialect = "mcp",
): Promise<{ result?: Record<string, unknown>; error?: { code: number; data?: unknown } }> {
  const response = await handler(dialect).fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": modern ? "2026-07-28" : "2025-03-26",
        ...(modern ? { "mcp-method": method } : {}),
        ...(modern && nameHeader !== null
          ? { "mcp-name": nameHeader ?? String(params["name"] ?? "") }
          : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: modern ? { ...params, _meta: MODERN_META } : params,
      }),
    }),
    {},
  );
  const text = await response.text();
  const json = text.startsWith("{")
    ? JSON.parse(text)
    : JSON.parse(
        text
          .split("\n")
          .find((line) => line.startsWith("data:"))!
          .slice(5),
      );
  return json as { result?: Record<string, unknown>; error?: { code: number; data?: unknown } };
}

beforeEach(() => {
  db = new Database(":memory:");
  runSchemaSetup(db);
  db.pragma("foreign_keys = OFF");
  db.prepare(
    "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-a', 'events-agent', 'interactive', ?, ?)",
  ).run(NOW, NOW);
  db.prepare(
    "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-a', 'principal-a', 'Riverside', ?, ?)",
  ).run(NOW, NOW);
  posts = [];
  reply = echo;
  admitted = true;
  nameHeader = undefined;
});

afterEach(() => db.close());

describe("events/list", () => {
  it("offers the watch event with the delivery modes this gateway can serve", async () => {
    const { result } = await call("events/list", {});
    expect(result?.["events"]).toEqual([
      expect.objectContaining({ name: WATCH_FIRED_EVENT, delivery: ["webhook", "push", "poll"] }),
    ]);
  });
});

describe("events/subscribe", () => {
  const subscribeParams = (overrides: Record<string, unknown> = {}) => ({
    name: WATCH_FIRED_EVENT,
    arguments: {},
    delivery: { mode: "webhook", url: "https://hooks.example.com/omnesis", secret: SECRET },
    cursor: null,
    ...overrides,
  });

  it("verifies the endpoint with a signed challenge before subscribing", async () => {
    const { result } = await call("events/subscribe", subscribeParams());
    expect(result).toMatchObject({ truncated: false });
    expect(String(result?.["id"])).toMatch(/^sub_[0-9a-f]{32}$/u);
    expect(typeof result?.["refreshBefore"]).toBe("string");
    expect(posts).toHaveLength(1);
    const [challenge] = posts;
    expect(JSON.parse(challenge!.body)).toMatchObject({ type: "verification" });
    expect(challenge!.headers["X-MCP-Subscription-Id"]).toBe(result?.["id"]);
    const signed = `${challenge!.headers["webhook-id"]}.${challenge!.headers["webhook-timestamp"]}.${challenge!.body}`;
    const expected = createHmac("sha256", parseWebhookSecret(SECRET)!)
      .update(signed)
      .digest("base64");
    expect(challenge!.headers["webhook-signature"]).toBe(`v1,${expected}`);

    // A refresh within the reuse window sends no second challenge.
    await call("events/subscribe", subscribeParams());
    expect(posts).toHaveLength(1);
  });

  it("limits new endpoints, but not refreshes of a verified one", async () => {
    await call("events/subscribe", subscribeParams());
    admitted = false;
    expect((await call("events/subscribe", subscribeParams())).result).toBeDefined();
    expect(
      (
        await call(
          "events/subscribe",
          subscribeParams({
            delivery: { mode: "webhook", url: "https://other.example.com/hook", secret: SECRET },
          }),
        )
      ).error,
    ).toMatchObject({ code: -32025, data: { limit: "verification_rate" } });
    expect(posts).toHaveLength(1);
  });

  it("holds a 2026-07-28 request to an Mcp-Name header matching the event", async () => {
    for (const header of ["other.event", null]) {
      nameHeader = header;
      expect((await call("events/subscribe", subscribeParams())).error?.code).toBe(-32020);
    }
    expect(posts).toHaveLength(0);
  });

  it("takes an Mcp-Name header in the protocol's Base64 form", async () => {
    nameHeader = `=?base64?${Buffer.from(WATCH_FIRED_EVENT).toString("base64")}?=`;
    expect((await call("events/subscribe", subscribeParams())).result).toBeDefined();
  });

  it("refuses unknown events, arguments and cursors with the extension's codes", async () => {
    expect(
      (await call("events/subscribe", subscribeParams({ name: "other.event" }))).error,
    ).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect(
      (await call("events/subscribe", subscribeParams({ arguments: { from: "x" } }))).error?.code,
    ).toBe(-32602);
    expect(
      (await call("events/subscribe", subscribeParams({ cursor: "forged" }))).error?.code,
    ).toBe(-32602);
  });

  it("numbers a failed verification by dialect", async () => {
    reply = () => ({ ok: true, status: 200, body: Buffer.from("{}") });
    expect((await call("events/subscribe", subscribeParams())).error).toMatchObject({
      code: -32027,
      data: { reason: "challenge_failed" },
    });
    reply = () => ({ ok: false, failure: "timeout" });
    expect(
      (await call("events/subscribe", subscribeParams(), false, "chatgpt")).error,
    ).toMatchObject({
      code: -32015,
      data: { reason: "timeout" },
    });
  });

  it("refuses an endpoint that reflects the request instead of answering it", async () => {
    reply = (body) => ({ ok: true, status: 200, body: Buffer.from(body) });
    expect((await call("events/subscribe", subscribeParams())).error).toMatchObject({
      code: -32027,
      data: { reason: "challenge_failed" },
    });
  });

  it("refuses a plain-http URL, a malformed secret and a mode it does not offer", async () => {
    expect(
      (
        await call(
          "events/subscribe",
          subscribeParams({
            delivery: { mode: "webhook", url: "http://hooks.example.com/x", secret: SECRET },
          }),
        )
      ).error?.code,
    ).toBe(-32602);
    expect(
      (
        await call(
          "events/subscribe",
          subscribeParams({
            delivery: { mode: "webhook", url: "https://hooks.example.com/x", secret: "hunter2" },
          }),
        )
      ).error?.code,
    ).toBe(-32602);
    expect(
      (
        await call(
          "events/subscribe",
          subscribeParams({ delivery: { mode: "push", url: "https://hooks.example.com/x" } }),
        )
      ).error,
    ).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
    expect(posts).toHaveLength(0);
  });
});

describe("events/unsubscribe", () => {
  it("removes a subscription by its key and reports an unknown one", async () => {
    await call("events/subscribe", {
      name: WATCH_FIRED_EVENT,
      arguments: {},
      delivery: { mode: "webhook", url: "https://hooks.example.com/omnesis", secret: SECRET },
      cursor: null,
    });
    const unsubscribe = {
      name: WATCH_FIRED_EVENT,
      arguments: {},
      delivery: { mode: "webhook", url: "https://hooks.example.com/omnesis" },
    };
    expect((await call("events/unsubscribe", unsubscribe)).result).toBeDefined();
    expect((await call("events/unsubscribe", unsubscribe)).error).toMatchObject({
      code: -32023,
      data: { kind: "subscription" },
    });
  });
});

describe("answersChallenge", () => {
  const sent = JSON.stringify({ type: "verification", challenge: "nonce-1" });
  it("accepts the challenge answered on its own", () => {
    expect(answersChallenge("nonce-1", sent, Buffer.from('{"challenge":"nonce-1"}'))).toBe(true);
  });
  it("refuses the envelope reflected back, byte for byte or re-serialized", () => {
    expect(answersChallenge("nonce-1", sent, Buffer.from(sent))).toBe(false);
    expect(
      answersChallenge(
        "nonce-1",
        sent,
        Buffer.from('{ "challenge": "nonce-1", "type": "verification" }'),
      ),
    ).toBe(false);
  });
  it("refuses a wrong challenge, a non-object and invalid JSON", () => {
    expect(answersChallenge("nonce-1", sent, Buffer.from('{"challenge":"nonce-2"}'))).toBe(false);
    expect(answersChallenge("nonce-1", sent, Buffer.from('["nonce-1"]'))).toBe(false);
    expect(answersChallenge("nonce-1", sent, Buffer.from("nonce-1"))).toBe(false);
  });
});
