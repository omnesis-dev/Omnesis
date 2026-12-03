// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { connect, createServer as createNetServer } from "node:net";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import { attachClientErrorResponses } from "./client-error.js";
import { REQUEST_BODY_INCOMPLETE, REQUEST_BODY_INCOMPLETE_MESSAGE } from "./incomplete-body.js";
import type { AddressInfo } from "node:net";

let server: ServerType | undefined;

afterEach(async () => {
  const open = server;
  server = undefined;
  if (open) await new Promise((resolve) => open.close(resolve));
});

async function listen(): Promise<number> {
  const app = new Hono();
  app.post("/echo", async (c) => c.json(await c.req.json()));
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  attachClientErrorResponses(server);
  await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
  return (server.address() as AddressInfo).port;
}

/** Send raw bytes, close our side, and collect whatever comes back. */
function exchange(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(request);
      socket.end();
    });
    let received = "";
    socket.on("data", (chunk) => (received += chunk.toString()));
    socket.on("close", () => resolve(received));
    // A server that answers before reading everything resets the rest; the
    // answer it already sent is what counts.
    socket.on("error", (err) => (received ? resolve(received) : reject(err)));
  });
}

describe("attachClientErrorResponses", () => {
  test("a body cut off by the client closing is a retryable 408, not a bare 400", async () => {
    // What a client suspended mid-upload, or a proxy abandoning it, leaves the
    // server with: a declared length, part of the bytes, then end of stream.
    const port = await listen();
    const response = await exchange(
      port,
      "POST /echo HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n" +
        'Content-Length: 1000\r\n\r\n{"x":4',
    );
    expect(response.startsWith("HTTP/1.1 408 ")).toBe(true);
    expect(response).toContain('"code":"REQUEST_BODY_INCOMPLETE"');
  });

  test("a buffered parser-error response is flushed before closing the connection", async () => {
    const emitter = new EventEmitter();
    attachClientErrorResponses(emitter as unknown as ServerType);
    const transport = createNetServer((socket) => {
      socket.on("error", () => {});
      // Force the response into the writable queue instead of relying on the
      // operating system to buffer it synchronously.
      socket.cork();
      emitter.emit(
        "clientError",
        Object.assign(new Error("incomplete body"), {
          code: "HPE_INVALID_EOF_STATE",
        }),
        socket,
      );
    });
    await new Promise<void>((resolve) => transport.listen(0, "127.0.0.1", resolve));
    try {
      const port = (transport.address() as AddressInfo).port;
      const response = await new Promise<string>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1");
        let received = "";
        socket.on("data", (chunk) => (received += chunk.toString()));
        socket.on("close", () => resolve(received));
        socket.on("error", reject);
      });
      expect(response.startsWith("HTTP/1.1 408 "), response).toBe(true);
      expect(response).toContain(REQUEST_BODY_INCOMPLETE);
    } finally {
      await new Promise<void>((resolve) => transport.close(() => resolve()));
    }
  });

  test("a parser-error response that cannot flush has a bounded lifetime", async () => {
    vi.useFakeTimers();
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, _complete) {},
    });
    socket.on("error", () => {});
    try {
      const emitter = new EventEmitter();
      attachClientErrorResponses(emitter as unknown as ServerType);
      emitter.emit(
        "clientError",
        Object.assign(new Error("incomplete body"), {
          code: "HPE_INVALID_EOF_STATE",
        }),
        socket,
      );
      await vi.advanceTimersByTimeAsync(999);
      expect(socket.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(socket.destroyed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      socket.destroy();
      vi.useRealTimers();
    }
  });

  test("a peer that closes during a stalled flush clears the cleanup deadline", async () => {
    vi.useFakeTimers();
    const socket = new Duplex({
      read() {},
      write(_chunk, _encoding, _complete) {},
    });
    socket.on("error", () => {});
    try {
      const emitter = new EventEmitter();
      attachClientErrorResponses(emitter as unknown as ServerType);
      emitter.emit(
        "clientError",
        Object.assign(new Error("incomplete body"), {
          code: "HPE_INVALID_EOF_STATE",
        }),
        socket,
      );
      expect(vi.getTimerCount()).toBe(1);
      const closed = new Promise<void>((resolve) => socket.once("close", resolve));
      socket.destroy();
      await closed;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      socket.destroy();
      vi.useRealTimers();
    }
  });

  test("a request that is not HTTP keeps Node's 400", async () => {
    const port = await listen();
    const response = await exchange(port, "NOT HTTP AT ALL\r\n\r\n");
    expect(response.startsWith("HTTP/1.1 400 ")).toBe(true);
  });

  test("oversized headers keep Node's 431", async () => {
    const port = await listen();
    const response = await exchange(
      port,
      `GET / HTTP/1.1\r\nHost: localhost\r\nX-Big: ${"a".repeat(64 * 1024)}\r\n\r\n`,
    );
    expect(response.startsWith("HTTP/1.1 431 ")).toBe(true);
  });

  test("a complete request is untouched", async () => {
    const port = await listen();
    const response = await exchange(
      port,
      "POST /echo HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n" +
        'Connection: close\r\nContent-Length: 7\r\n\r\n{"x":4}',
    );
    expect(response.startsWith("HTTP/1.1 200 ")).toBe(true);
    expect(response).toContain('{"x":4}');
  });
});

describe("the clientError answer for each parser error", () => {
  /** The listener attached to a stand-in server, and a socket that records what it is sent. */
  function harness(socketState: { writable?: boolean; headersSent?: boolean } = {}) {
    const emitter = new EventEmitter();
    attachClientErrorResponses(emitter as unknown as ServerType);
    const written: string[] = [];
    const destroyed: unknown[] = [];
    const ended: boolean[] = [];
    const events = new EventEmitter();
    const socket = {
      once: events.once.bind(events),
      off: events.off.bind(events),
      writable: socketState.writable ?? true,
      _httpMessage: socketState.headersSent === undefined ? undefined : { headersSent: true },
      end: (chunk: string, finished: () => void) => {
        written.push(chunk);
        ended.push(true);
        finished();
      },
      destroy: (err: unknown) => {
        destroyed.push(err);
        events.emit("close");
      },
    };
    const fire = (code: string | undefined) => {
      const err = Object.assign(new Error("parse error"), code ? { code } : {});
      emitter.emit("clientError", err, socket);
      return { written, destroyed, ended, err };
    };
    return fire;
  }

  test.each([
    ["HPE_INVALID_EOF_STATE", 408],
    ["HPE_HEADER_OVERFLOW", 431],
    ["HPE_CHUNK_EXTENSIONS_OVERFLOW", 413],
    ["ERR_HTTP_REQUEST_TIMEOUT", 408],
    ["HPE_INVALID_METHOD", 400],
    [undefined, 400],
  ])("%s is answered %i and the socket is closed", (code, status) => {
    const { written, destroyed, ended } = harness()(code);
    expect(written).toHaveLength(1);
    expect(written[0]!.startsWith(`HTTP/1.1 ${status} `)).toBe(true);
    expect(written[0]).toContain("Connection: close\r\n");
    expect(ended).toEqual([true]);
    expect(destroyed).toEqual([undefined]);
  });

  test("a flushed response clears its cleanup deadline", () => {
    vi.useFakeTimers();
    try {
      harness()("HPE_INVALID_EOF_STATE");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the cut-off body's 408 carries the app's own envelope", () => {
    const { written } = harness()("HPE_INVALID_EOF_STATE");
    const body = written[0]!.split("\r\n\r\n")[1]!;
    expect(JSON.parse(body)).toEqual({
      error: REQUEST_BODY_INCOMPLETE_MESSAGE,
      code: REQUEST_BODY_INCOMPLETE,
    });
    expect(written[0]).toContain(`Content-Length: ${Buffer.byteLength(body)}\r\n`);
  });

  test("nothing is written once a response has started, or to a socket that cannot take it", () => {
    for (const state of [{ headersSent: true }, { writable: false }]) {
      const { written, destroyed, ended } = harness(state)("HPE_INVALID_EOF_STATE");
      expect(written).toEqual([]);
      expect(destroyed).toHaveLength(1);
      expect(ended).toEqual([]);
    }
  });
});
