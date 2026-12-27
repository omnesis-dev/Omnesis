// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import {
  isWsCommand,
  makeCommand,
  makeResponseErr,
  makeResponseOk,
  type WsCommand,
  type WsResponse,
} from "@omnesis/core";
import { GatewayWsClient } from "./gateway-ws-client.js";
import type { AddressInfo } from "node:net";

/** A gateway that accepts or refuses each hello when the test says so. */
class FakeGateway {
  readonly connections: Array<{
    socket: ServerSocket;
    hello: WsCommand;
    responses: WsResponse[];
  }> = [];
  private readonly server = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    handleProtocols: (protocols) => [...protocols][0] ?? false,
  });

  constructor() {
    this.server.on("connection", (socket) => {
      socket.on("message", (data) => {
        const frame = JSON.parse(String(data)) as WsCommand | WsResponse;
        if (isWsCommand(frame)) {
          this.connections.push({ socket, hello: frame, responses: [] });
        } else {
          this.connections.find((c) => c.socket === socket)?.responses.push(frame as WsResponse);
        }
      });
    });
  }

  async url(): Promise<string> {
    if (!this.server.address()) await once(this.server, "listening");
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async connection(index: number) {
    await vi.waitFor(() => expect(this.connections.length).toBeGreaterThan(index));
    return this.connections[index];
  }

  accept({ socket, hello }: { socket: ServerSocket; hello: WsCommand }): void {
    socket.send(
      JSON.stringify(
        makeResponseOk(hello.id, {
          deviceId: "dev-1",
          scopes: ["write:*"],
          deviceName: "study",
          deviceKind: "collector",
          protocolVersion: 1,
        }),
      ),
    );
  }

  async close(): Promise<void> {
    for (const socket of this.server.clients) socket.terminate();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

describe("a command received before the socket closed", () => {
  let gateway: FakeGateway;
  let client: GatewayWsClient;
  let finish: (() => void) | undefined;
  let carriedOut: number;
  const command = makeCommand("source.sync", { sourceId: "obsidian:notes" });

  beforeEach(async () => {
    gateway = new FakeGateway();
    carriedOut = 0;
    finish = undefined;
    client = new GatewayWsClient(await gateway.url(), "k", { reconnectDelay: 20 });
    client.onCommand(async () => {
      carriedOut += 1;
      await new Promise<void>((resolve) => (finish = resolve));
      return { ok: true };
    });
    client.connect();
    const first = await gateway.connection(0);
    expect((first.hello.payload as { openCommands: unknown }).openCommands).toEqual([]);
    gateway.accept(first);
    first.socket.send(JSON.stringify(command));
    await vi.waitFor(() => expect(finish).toBeDefined());
    first.socket.close();
    await vi.waitFor(() => expect(client.isAuthenticated()).toBe(false));
  });

  afterEach(async () => {
    client.disconnect();
    await gateway.close();
  });

  test("is named in the next hello and answered there once it is done", async () => {
    const second = await gateway.connection(1);
    expect((second.hello.payload as { openCommands: unknown }).openCommands).toEqual([command.id]);
    gateway.accept(second);
    await vi.waitFor(() => expect(client.isAuthenticated()).toBe(true));
    finish!();
    await vi.waitFor(() => expect(second.responses).toHaveLength(1));
    expect(second.responses[0]).toMatchObject({ correlationId: command.id, ok: true });
    expect(carriedOut).toBe(1);

    // Answered commands are not named again.
    second.socket.close();
    const third = await gateway.connection(2);
    expect((third.hello.payload as { openCommands: unknown }).openCommands).toEqual([]);
  });

  test("done before the hello is accepted, is answered only after it", async () => {
    const second = await gateway.connection(1);
    finish!();
    // A frame the client sent before it answers this ping arrives before the pong.
    const pong = once(second.socket, "pong");
    second.socket.ping();
    await pong;
    expect(second.responses).toEqual([]);
    gateway.accept(second);
    await vi.waitFor(() => expect(second.responses).toHaveLength(1));
  });

  test("keeps its answer when the gateway refuses a hello in between", async () => {
    finish!();
    const second = await gateway.connection(1);
    second.socket.send(
      JSON.stringify(makeResponseErr(second.hello.id, "handler_error", "collector setup failed")),
    );
    second.socket.close();
    const third = await gateway.connection(2);
    expect((third.hello.payload as { openCommands: unknown }).openCommands).toEqual([command.id]);
    gateway.accept(third);
    await vi.waitFor(() => expect(third.responses).toHaveLength(1));
    expect(second.responses).toEqual([]);
  });
});
