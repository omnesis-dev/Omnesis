// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The gateway client on a machine with no Cloudflare Access service token,
 * against an ordinary gateway: each call is one request with the headers it
 * always carried, the WebSocket upgrade carries no Access header, and the
 * gateway's own errors reach the caller in the words they always had.
 */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { isCloudflareRefusalError, isWsCommand, isWsEnvelope, makeResponseOk } from "@omnesis/core";
import { GatewayWsClient } from "./gateway-ws-client.js";
import { HttpGatewayClient } from "./http-gateway-client.js";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const DEVICE_TOKEN = "omn_fictional_device_token";

let server: Server;
let gatewayUrl: string;
const requests: Array<{ path: string; headers: Record<string, string> }> = [];

async function waitFor(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

beforeAll(async () => {
  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });
  app.use("*", async (c, next) => {
    requests.push({ path: new URL(c.req.url).pathname, headers: c.req.header() });
    await next();
  });
  app.get("/config", (c) => c.json({ config: {}, version: 7 }));
  app.get("/admin/config", (c) => c.json({ error: "Unauthorized" }, 401));
  app.get(
    "/device/ws",
    upgradeWebSocket(() => ({
      onMessage(e, ws) {
        const envelope = JSON.parse(String(e.data));
        if (isWsEnvelope(envelope) && isWsCommand(envelope) && envelope.type === "hello") {
          ws.send(
            JSON.stringify(
              makeResponseOk(envelope.id, {
                deviceId: "dev-1",
                scopes: ["write:*"],
                deviceName: "field-station",
                deviceKind: "collector",
                protocolVersion: 1,
              }),
            ),
          );
        }
      },
    })),
  );
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
  injectWebSocket(server);
  await new Promise<void>((resolve) => {
    if (server.listening) resolve();
    else server.once("listening", () => resolve());
  });
  gatewayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  requests.length = 0;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
});

const accessHeaders = (headers: Record<string, string>) =>
  Object.keys(headers).filter((name) => name.toLowerCase().startsWith("cf-access-"));

describe("HttpGatewayClient with no service token", () => {
  test("one request per call, with the device token and no Access header", async () => {
    const client = new HttpGatewayClient(gatewayUrl, DEVICE_TOKEN);
    await expect(client.getConfig()).resolves.toEqual({ config: {}, version: 7 });
    expect(requests.map((r) => r.path)).toEqual(["/config"]);
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${DEVICE_TOKEN}`);
    expect(requests[0]?.headers["user-agent"]).toBe("omnesis-collector");
    expect(accessHeaders(requests[0]!.headers)).toEqual([]);
  });

  test("the gateway's own 401 is its error, not a Cloudflare refusal", async () => {
    const client = new HttpGatewayClient(gatewayUrl, DEVICE_TOKEN);
    const err = await client.getAdminConfig().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(isCloudflareRefusalError(err)).toBe(false);
    expect((err as Error).message).toBe('Gateway error 401: {"error":"Unauthorized"}');
    expect(requests.map((r) => r.path)).toEqual(["/admin/config"]);
  });
});

describe("GatewayWsClient with no service token", () => {
  test("the upgrade carries no Access header and the hello is answered", async () => {
    const client = new GatewayWsClient(gatewayUrl, DEVICE_TOKEN, { reconnectDelay: 50 });
    client.connect();
    try {
      await waitFor(() => client.isAuthenticated());
      const upgrade = requests.find((r) => r.path === "/device/ws");
      expect(upgrade).toBeDefined();
      expect(accessHeaders(upgrade!.headers)).toEqual([]);
    } finally {
      client.disconnect();
    }
  });
});
