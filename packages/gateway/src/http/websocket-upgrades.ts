// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createAdaptorServer, type upgradeWebSocket } from "@hono/node-server";
import { WebSocketServer } from "ws";
import type { WSContext } from "hono/ws";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";

/** The Node adapter's `upgradeWebSocket`, as the WebSocket routes receive it. */
export type NodeUpgradeWebSocket = typeof upgradeWebSocket;

type UpgradeDispatcher = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/**
 * The `upgrade` listener for every server that carries the app: it runs the request
 * through `fetch`, then completes the WebSocket handshake or writes the app's refusal
 * and closes the connection.
 *
 * `@hono/node-server` answers a refusal only when its listener is the server's sole
 * `upgrade` listener, and the gateway's servers also carry the shutdown tracker. The
 * adapter therefore listens on a server of its own, which is never bound, and the
 * real servers hand their upgrades to it.
 */
export function createUpgradeDispatcher(
  fetch: Parameters<typeof createAdaptorServer>[0]["fetch"],
): UpgradeDispatcher {
  const adapter = createAdaptorServer({
    fetch,
    websocket: { server: new WebSocketServer({ noServer: true }) },
  });
  return (request, socket, head) => {
    adapter.emit("upgrade", request, socket, head);
  };
}

/**
 * The `ws` socket under a route's connection. The adapter's `raw` is that socket, and
 * its types name only what the adapter itself calls.
 */
export function nodeSocket(connection: WSContext<unknown>): WebSocket | undefined {
  return connection.raw as WebSocket | undefined;
}
