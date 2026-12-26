// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connect, type Socket, type TcpNetConnectOpts } from "node:net";
import { pin } from "./public.js";
import type { Duplex } from "node:stream";

// A single extractor invocation may follow several provider redirects. Pass
// only its approved TLS destinations through a short-lived CONNECT proxy,
// enforcing DNS and byte limits on the actual connections.
export async function withMediaProxy<T>(
  hosts: readonly string[],
  signal: AbortSignal,
  run: (proxy: string) => Promise<T>,
  transport: { pin: typeof pin; connect: (options: TcpNetConnectOpts) => Socket } = {
    pin,
    connect,
  },
): Promise<T> {
  signal.throwIfAborted();
  const token = randomBytes(24).toString("hex");
  const auth = "Basic " + Buffer.from("share:" + token).toString("base64");
  const sockets = new Set<Duplex>();
  const track = (socket: Duplex) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  let count = 0,
    bytes = 0,
    closed = false;
  const server = createServer({ maxHeaderSize: 4096 }, (_req, res) => {
    res.writeHead(403, { Connection: "close" }).end();
  });
  server.maxConnections = 12;
  server.on("connection", (socket) => {
    track(socket);
    socket.setTimeout(8000, () => socket.destroy());
  });
  server.on("connect", (req, client, head) => {
    const host = hosts.find((host) => host + ":443" === req.url);
    if (!host || req.headers["proxy-authorization"] !== auth || head.length || ++count > 32) {
      client.destroy();
      return;
    }
    void transport
      .pin(host, signal)
      .then(({ address }) => {
        if (closed || signal.aborted || client.destroyed) return;
        const remote = transport.connect({ host: address, port: 443 });
        track(remote);
        remote.setTimeout(8000, () => remote.destroy());
        remote.once("close", () => client.destroy());
        client.once("close", () => remote.destroy());
        remote.once("connect", () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          const measure = (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 16 * 1024 * 1024) {
              client.destroy();
              remote.destroy();
            }
          };
          client.on("data", measure);
          remote.on("data", measure);
          client.pipe(remote).pipe(client);
        });
      })
      .catch(() => client.destroy());
  });
  const stop = () => {
    if (closed) return;
    closed = true;
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Cannot bind link helper proxy");
    return await run("http://share:" + token + "@127.0.0.1:" + address.port);
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
