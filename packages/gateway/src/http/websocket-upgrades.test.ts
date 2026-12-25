// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The upgrade path wired as the runtime wires it: the startup server's HTTPS
 * listener with its shutdown tracker, and a second listener (the embedded
 * Tailscale device's private socket) that admits upgrades through the startup
 * server. Both hand them to one dispatcher in front of the real app.
 */

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createAlternateServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTcp, type AddressInfo, type Server, type Socket } from "node:net";
import { connect as connectTls, type ConnectionOptions } from "node:tls";
import { upgradeWebSocket } from "@hono/node-server";
import { makeCommand, PROTOCOL_VERSION, websocketAuthProtocol } from "@omnesis/core";
import { SCOPE_ADMIN } from "@omnesis/types";
import { WebSocket } from "ws";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { createToken, listTokens, revokeToken } from "../data/repositories/TokenRepository.js";
import { mountDeviceWsRoute } from "../device-ws-route.js";
import { createServer } from "../server.js";
import { StartupManager } from "../startup/manager.js";
import { StartupServer } from "../startup/server.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { resolveTlsBundle } from "../tls.js";
import { directWriteGate } from "../write-gate.js";
import { DeviceWsServer } from "../ws.js";
import { createUpgradeDispatcher } from "./websocket-upgrades.js";

const directory = mkdtempSync(join(tmpdir(), "omnesis-upgrades-"));
const dbPath = join(directory, `${randomUUID()}.db`);
let db: ReturnType<typeof createFreshTestDatabase>;
let tls: Awaited<ReturnType<typeof resolveTlsBundle>>;
let token: string;
let revokedToken: string;

beforeAll(async () => {
  db = createFreshTestDatabase(dbPath);
  tls = await resolveTlsBundle({ configDir: directory });
  const device = createDevice(db, { name: "fictional-cli", kind: "cli" });
  token = createToken(db, device.id, [SCOPE_ADMIN]).token;
  const revoked = createToken(db, device.id, [SCOPE_ADMIN]);
  revokedToken = revoked.token;
  revokeToken(db, revoked.id);
  expect(listTokens(db, device.id).filter((t) => t.id === revoked.id)).toEqual([]);
});

afterAll(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

async function gateway() {
  const wsServer = new DeviceWsServer({ db, writeGate: directWriteGate(db) });
  // Relay exposure marks the request's bindings object, which the adapter reads back.
  const app = createServer(db, dbPath, { wsServer, cloudRelayExposure: () => true });
  mountDeviceWsRoute(app, wsServer, upgradeWebSocket);
  const dispatch = createUpgradeDispatcher((request, env) => app.fetch(request, env));
  const startup = new StartupServer(new StartupManager());
  await startup.listen({ port: 0, hostname: "127.0.0.1", cert: tls.cert, key: tls.key });
  startup.activate(
    (request, env) => app.fetch(request, env),
    (server) => server.on("upgrade", dispatch),
  );
  const alternate = createAlternateServer();
  alternate.on("upgrade", (request, socket, head) =>
    startup.admitUpgrade(request, socket, () => dispatch(request, socket, head)),
  );
  startup.shutdown.attach(alternate);
  alternate.listen(0, "127.0.0.1");
  await once(alternate, "listening");
  const port = (server: Server) => (server.address() as AddressInfo).port;
  return {
    startup,
    wsServer,
    listeners: {
      https: {
        server: startup.server as Server,
        url: `wss://127.0.0.1:${port(startup.server)}/device/ws`,
        // Its write side stays open after the gateway ends the connection, so only
        // the gateway destroying the socket releases it.
        open: (): Socket => {
          // Node passes `allowHalfOpen` to the TLS socket; its types leave it out.
          const options: ConnectionOptions & { allowHalfOpen: boolean } = {
            host: "127.0.0.1",
            port: port(startup.server),
            rejectUnauthorized: false,
            allowHalfOpen: true,
          };
          return connectTls(options);
        },
      },
      alternate: {
        server: alternate as Server,
        url: `ws://127.0.0.1:${port(alternate)}/device/ws`,
        open: (): Socket =>
          connectTcp({ host: "127.0.0.1", port: port(alternate), allowHalfOpen: true }),
      },
    },
    client(url: string): WebSocket {
      return new WebSocket(url, websocketAuthProtocol(token), { rejectUnauthorized: false });
    },
    async close(): Promise<void> {
      wsServer.stop();
      alternate.closeAllConnections();
      alternate.close();
      await startup.shutdown.close(startup.server, 1_000);
    },
  };
}

const connectionCount = (server: Server) =>
  new Promise<number>((resolve, reject) => {
    server.getConnections((error, count) => (error ? reject(error) : resolve(count)));
  });

/** Sends an upgrade request and returns everything the gateway wrote before ending it. */
async function exchange(socket: Socket, headers: string[]): Promise<string> {
  let received = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    received += chunk;
  });
  const ended = once(socket, "end");
  socket.write(
    ["GET /device/ws HTTP/1.1", "Host: localhost", "Connection: Upgrade", ...headers, "", ""].join(
      "\r\n",
    ),
  );
  await ended;
  return received;
}

const websocketHeaders = [
  "Upgrade: websocket",
  "Sec-WebSocket-Version: 13",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
];

describe.each(["https", "alternate"] as const)("upgrades on the %s listener", (name) => {
  test("completes the handshake for a paired device", async () => {
    const g = await gateway();
    const client = g.client(g.listeners[name].url);
    try {
      await once(client, "open");
      const reply = once(client, "message");
      client.send(JSON.stringify(makeCommand("hello", { protocolVersion: PROTOCOL_VERSION })));
      expect(JSON.parse(String((await reply)[0]))).toMatchObject({ ok: true });
    } finally {
      client.terminate();
      await g.close();
    }
  });

  test("gives the device server a liveness probe on the device's own socket", async () => {
    const g = await gateway();
    const opened = vi.spyOn(g.wsServer, "onOpen");
    const answered = vi.spyOn(g.wsServer, "onPong");
    const client = g.client(g.listeners[name].url);
    try {
      const pinged = once(client, "ping");
      await once(client, "open");
      await vi.waitFor(() => expect(opened).toHaveBeenCalled());
      opened.mock.calls[0]?.[3]?.ping();
      await pinged;
      await vi.waitFor(() => expect(answered).toHaveBeenCalled());
    } finally {
      client.terminate();
      await g.close();
    }
  });

  test.each([
    ["no token", () => websocketHeaders, "401 Unauthorized"],
    [
      "an unknown token",
      () => [...websocketHeaders, `Sec-WebSocket-Protocol: ${websocketAuthProtocol("omn_nobody")}`],
      "401 Unauthorized",
    ],
    [
      "a revoked token",
      () => [...websocketHeaders, `Authorization: Bearer ${revokedToken}`],
      "401 Unauthorized",
    ],
    ["a protocol other than websocket", () => ["Upgrade: h2c"], "400 Bad Request"],
  ])("answers %s and releases the connection", async (_case, headers, status) => {
    const g = await gateway();
    const listener = g.listeners[name];
    const socket = listener.open();
    try {
      const response = await exchange(socket, headers());
      expect(response.split("\r\n")[0]).toBe(`HTTP/1.1 ${status}`);
      expect(response).toContain("Connection: close\r\n");
      expect(response).toContain("Content-Length: 0\r\n");
      expect(response.endsWith("\r\n\r\n")).toBe(true);
      await vi.waitFor(async () => expect(await connectionCount(listener.server)).toBe(0));
    } finally {
      socket.destroy();
      await g.close();
    }
  });

  test("shutdown disconnects a connected device without waiting for the drain", async () => {
    const g = await gateway();
    const client = g.client(g.listeners[name].url);
    client.on("error", () => {});
    try {
      await once(client, "open");
      const closed = once(client, "close");
      expect(await g.startup.shutdown.close(g.startup.server, 5_000)).toBe(true);
      await closed;
    } finally {
      client.terminate();
      await g.close();
    }
  });
});
