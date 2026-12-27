// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { startPortalBridge, type PortalBridgeEnvironment } from "./portal-bridge.js";

const ORIGIN = "https://gateway.example.com";
const SOURCE = "omnesis-sign-in";

function open(answer: unknown = true) {
  const listeners = new Set<(event: MessageEvent) => void>();
  const page = {
    addEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      void listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
      void listeners.delete(listener),
    postMessage: vi.fn(),
  };
  type Listener = (value: unknown, sender: { id?: string }, respond: (v: unknown) => void) => void;
  let fromWorker: Listener = () => undefined;
  const runtime: { id?: string; sendMessage: ReturnType<typeof vi.fn>; onMessage: unknown } = {
    id: "extension-id",
    sendMessage: vi.fn(() => Promise.resolve(answer)),
    onMessage: { addListener: (listener: Listener) => void (fromWorker = listener) },
  };
  startPortalBridge({
    window: page,
    origin: ORIGIN,
    runtime,
  } as unknown as PortalBridgeEnvironment);
  return {
    page,
    runtime,
    listeners,
    say: async (data: unknown, { source = page as unknown, origin = ORIGIN } = {}) => {
      for (const listener of [...listeners]) listener({ data, source, origin } as MessageEvent);
      await new Promise((resolve) => setImmediate(resolve));
    },
    worker: (value: unknown, id = "extension-id") => {
      const respond = vi.fn();
      fromWorker(value, { id }, respond);
      return respond;
    },
  };
}

const returned = { type: "sign-in-returned", id: "a", address: "http://localhost:4100/callback" };
const expectation = { source: SOURCE, type: "expect", id: "a", url: "https://example.com/" };

describe("portal bridge", () => {
  it("greets and confirms once the worker accepts, to this page's origin only", async () => {
    const bridge = open();
    await bridge.say({ source: SOURCE, type: "hello", id: "a", extra: "dropped" });
    await bridge.say(expectation);
    expect(bridge.runtime.sendMessage).toHaveBeenNthCalledWith(1, {
      type: "portal-sign-in",
      message: { type: "hello", id: "a" },
    });
    expect(bridge.page.postMessage.mock.calls).toEqual([
      [{ source: SOURCE, type: "ready", id: "a", version: 1 }, ORIGIN],
      [{ source: SOURCE, type: "expecting", id: "a" }, ORIGIN],
    ]);
  });

  it("says nothing when the worker refuses", async () => {
    const bridge = open(false);
    await bridge.say({ source: SOURCE, type: "hello", id: "a" });
    await bridge.say(expectation);
    expect(bridge.page.postMessage).not.toHaveBeenCalled();
    expect(bridge.worker(returned)).not.toHaveBeenCalled();
  });

  it("ignores other windows, other origins, other messages and malformed ones", async () => {
    const bridge = open();
    await bridge.say(expectation, { source: {} });
    await bridge.say(expectation, { origin: "https://example.org" });
    await bridge.say({ type: "expect", id: "a", url: "https://example.com/" });
    await bridge.say({ source: SOURCE, type: "expect", id: "a" });
    await bridge.say({ source: SOURCE, type: "hello", id: "x".repeat(129) });
    await bridge.say({ source: SOURCE, type: "finished", id: "a", outcome: "unknown" });
    await bridge.say(null);
    expect(bridge.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("takes an address once, and only for a sign-in this page still expects", async () => {
    const bridge = open();
    expect(bridge.worker(returned)).not.toHaveBeenCalled();
    await bridge.say(expectation);
    expect(bridge.worker(returned, "another")).not.toHaveBeenCalled();
    expect(bridge.worker(returned)).toHaveBeenCalledExactlyOnceWith(true);
    expect(bridge.page.postMessage).toHaveBeenLastCalledWith(
      { source: SOURCE, type: "returned", id: "a", address: returned.address },
      ORIGIN,
    );
    expect(bridge.worker(returned)).not.toHaveBeenCalled();
    await bridge.say(expectation);
    await bridge.say({ source: SOURCE, type: "cancel", id: "a" });
    expect(bridge.worker(returned)).not.toHaveBeenCalled();
  });

  it("stops listening once its extension is gone", async () => {
    const bridge = open();
    bridge.runtime.id = undefined;
    await bridge.say({ source: SOURCE, type: "hello", id: "a" });
    expect(bridge.listeners.size).toBe(0);
    expect(bridge.runtime.sendMessage).not.toHaveBeenCalled();
  });
});
