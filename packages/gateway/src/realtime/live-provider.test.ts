// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import Ws, { WebSocketServer } from "ws";
import { MAX_LIVE_MESSAGE_BYTES, OpenAILiveProvider } from "./live-provider.js";
import { LiveMedia } from "./live-media.js";

class Socket extends EventEmitter {
  readyState = Ws.CONNECTING as number;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  terminate = vi.fn(() => {
    this.readyState = Ws.CLOSED;
    this.emit("close");
  });
  close = vi.fn(() => {
    this.readyState = Ws.CLOSED;
    this.emit("close");
  });
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  open() {
    this.readyState = Ws.OPEN;
    this.emit("open");
  }
  event(value: unknown) {
    this.emit("message", Buffer.from(JSON.stringify(value)));
  }
}
function fixture(options: { timeoutMs?: number; manualOpen?: boolean } = {}) {
  const socket = new Socket();
  const connect = vi.fn((_url: string, _options: Ws.ClientOptions) => {
    if (!options.manualOpen)
      queueMicrotask(() => {
        socket.open();
        socket.event({ type: "session.started", session: { id: "live_example" } });
      });
    return socket as unknown as Ws;
  });
  const callbacks = { onEvent: vi.fn(), onFailure: vi.fn() };
  const provider = new OpenAILiveProvider({
    apiKey: "test-secret",
    connect,
    timeoutMs: options.timeoutMs ?? 1000,
  });
  const start = (signal?: AbortSignal) =>
    provider.create({ instructions: "Delegate work.", signal }, callbacks);
  return { socket, connect, callbacks, provider, start };
}

describe("OpenAILiveProvider primary WebSocket", () => {
  it("relays multi-second PCM chunks through the provider socket and device media boundary", async () => {
    const pcm = Buffer.alloc(3 * 24000 * 2);
    const audio = { type: "session.output_audio.delta", delta: pcm.toString("base64") };
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture listener");
    server.on("connection", (socket) => {
      socket.on("message", (raw) => {
        const event = JSON.parse(raw.toString()) as { type: string };
        if (event.type === "session.start") {
          socket.send(JSON.stringify({ type: "session.started", session: { id: "fixture-live" } }));
          socket.send(JSON.stringify(audio));
        } else if (event.type === "session.close") {
          socket.send(JSON.stringify({ type: "session.closed", usage: { seconds: 3 } }));
        }
      });
    });
    const fail = vi.fn();
    const media = new LiveMedia(fail);
    const peer = { send: vi.fn(), close: vi.fn(), bufferedAmount: 0 };
    media.attach(peer);
    const provider = new OpenAILiveProvider({
      apiKey: "fixture-key",
      connect: (_url, options) => new Ws(`ws://127.0.0.1:${address.port}`, options),
    });
    try {
      const session = await provider.create(
        { instructions: "" },
        { onEvent: (event) => media.publish(event), onFailure: fail },
      );
      await vi.waitFor(() => expect(peer.send).toHaveBeenCalledWith(JSON.stringify(audio)));
      expect(fail).not.toHaveBeenCalled();
      await expect(session.close()).resolves.toEqual({ usageConfirmed: true, seconds: 3 });
    } finally {
      media.close();
      for (const socket of server.clients) socket.terminate();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it("starts server-owned PCM client delegation and waits for session.started", async () => {
    const f = fixture({ manualOpen: true });
    const pending = f.start();
    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });
    f.socket.open();
    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(f.connect.mock.calls[0]).toMatchObject([
      "wss://api.openai.com/v1/live/sessions",
      { headers: { Authorization: "Bearer test-secret" }, maxPayload: MAX_LIVE_MESSAGE_BYTES },
    ]);
    expect(f.socket.sent).toEqual([
      {
        type: "session.start",
        session: {
          model: "gpt-live-1",
          store: false,
          instructions: "Delegate work.",
          input: [],
          delegation: { type: "client" },
          audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
        },
      },
    ]);
    f.socket.event({ type: "session.started", session: { id: "live_example" } });
    const session = await pending;
    expect(session.id).toBe("live_example");
    session.send({ type: "session.input_audio.append", audio: "AAA=" });
    expect(f.socket.sent.at(-1)).toEqual({ type: "session.input_audio.append", audio: "AAA=" });
    f.socket.event({ type: "session.output_audio.delta", delta: "AAA=" });
    expect(f.callbacks.onEvent).toHaveBeenCalledWith({
      type: "session.output_audio.delta",
      delta: "AAA=",
    });
  });

  it.each([
    [401, "authentication_failed"],
    [403, "authentication_failed"],
    [404, "model_unavailable"],
    [429, "rate_limited"],
    [503, "provider_error"],
  ])("maps handshake HTTP%s without exposing provider prose", async (status, code) => {
    const f = fixture({ manualOpen: true });
    const pending = expect(f.start()).rejects.toMatchObject({ detail: { code } });
    const response = Object.assign(new PassThrough(), { statusCode: status });
    f.socket.emit("unexpected-response", {}, response);
    f.socket.emit("error", new Error("PRIVATE_SENTINEL"));
    f.socket.emit("close");
    response.end("PRIVATE_SENTINEL");
    await pending;
    expect(f.callbacks.onFailure).not.toHaveBeenCalled();
  });

  it("preserves typed quota failure ahead of generic handshake close", async () => {
    const f = fixture({ manualOpen: true });
    const pending = expect(f.start()).rejects.toMatchObject({
      detail: { code: "quota_exhausted", retryable: false },
    });
    const response = Object.assign(new PassThrough(), { statusCode: 429 });
    f.socket.emit("unexpected-response", {}, response);
    f.socket.emit("close");
    response.end(
      JSON.stringify({ error: { code: "insufficient_quota", message: "PRIVATE_SENTINEL" } }),
    );
    await pending;
  });

  it("rejects malformed startup and closes the primary connection", async () => {
    const f = fixture({ manualOpen: true });
    const pending = expect(f.start()).rejects.toMatchObject({ detail: { code: "protocol_error" } });
    f.socket.open();
    f.socket.event({ type: "session.started", session: { id: 42 } });
    await pending;
    expect(f.socket.terminate).toHaveBeenCalledOnce();
  });

  it("aborts pending startup and closes the socket", async () => {
    const f = fixture({ manualOpen: true });
    const abort = new AbortController();
    const pending = expect(f.start(abort.signal)).rejects.toMatchObject({
      detail: { code: "timeout" },
    });
    abort.abort();
    await pending;
    expect(f.socket.terminate).toHaveBeenCalledOnce();
  });

  it("bounds history before opening a socket and uses output_text for assistant context", async () => {
    const f = fixture();
    await expect(
      f.provider.create(
        {
          instructions: "",
          input: [{ role: "user", content: [{ type: "input_text", text: "x".repeat(8193) }] }],
        },
        f.callbacks,
      ),
    ).rejects.toMatchObject({ detail: { code: "protocol_error" } });
    expect(f.connect).not.toHaveBeenCalled();
    await f.provider.create(
      {
        instructions: "",
        input: [{ role: "assistant", content: [{ type: "input_text", text: "Which workshop?" }] }],
      },
      f.callbacks,
    );
    expect(f.socket.sent[0]).toMatchObject({
      session: {
        input: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Which workshop?" }],
          },
        ],
      },
    });
  });

  it("validates raw PCM frames and bounds outgoing buffering", async () => {
    const f = fixture();
    const session = await f.start();
    for (const audio of ["x", "AAAA", "=".repeat(4), "A".repeat(65540)])
      expect(() => session.send({ type: "session.input_audio.append", audio })).toThrow();
    expect(() =>
      session.send({
        type: "session.commentary.append",
        delegation_id: null,
        event_id: "too_large",
        content: "x".repeat(501),
      }),
    ).toThrow();
    expect(f.socket.sent).toHaveLength(1);
    f.socket.bufferedAmount = 3 * 1024 * 1024;
    expect(() => session.send({ type: "session.input_audio.append", audio: "AAA=" })).toThrow();
    expect(f.callbacks.onFailure).toHaveBeenCalledWith(
      expect.objectContaining({ code: "connection_error" }),
    );
  });

  it("correlates append commands and confirms final cumulative usage before closing", async () => {
    const f = fixture();
    const session = await f.start();
    session.send({
      type: "session.commentary.append",
      event_id: "result_1",
      delegation_id: "del_example",
      content: "The task is complete.",
    });
    const closing = session.close();
    expect(session.close()).toBe(closing);
    f.socket.event({ type: "session.usage.updated", usage: { seconds: 3 } });
    f.socket.event({ type: "session.closed", usage: { seconds: 4 } });
    await expect(closing).resolves.toEqual({ usageConfirmed: true, seconds: 4 });
    expect(f.socket.sent.filter((event) => event.type === "session.close")).toHaveLength(1);
  });

  it("reports incomplete finalization and terminates on a bounded deadline", async () => {
    const f = fixture({ timeoutMs: 10 });
    const session = await f.start();
    await expect(session.close()).resolves.toEqual({ usageConfirmed: false, seconds: undefined });
    expect(f.socket.terminate).toHaveBeenCalledOnce();
  });

  it("does not expose malformed frames or socket exception text", async () => {
    const f = fixture();
    await f.start();
    f.socket.emit("message", Buffer.from("PRIVATE_SENTINEL"));
    f.socket.emit("error", new Error("PRIVATE_SENTINEL"));
    expect(f.callbacks.onFailure).toHaveBeenCalledTimes(1);
    expect(f.callbacks.onFailure.mock.calls[0][0]).toMatchObject({ code: "protocol_error" });
    expect(JSON.stringify(f.callbacks.onFailure.mock.calls)).not.toContain("PRIVATE_SENTINEL");
  });
});
