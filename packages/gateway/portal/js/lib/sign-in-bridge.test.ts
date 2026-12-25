// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
// @ts-expect-error — sibling .js module, no .d.ts in the portal tree.
import { watchSignIn } from "./sign-in-bridge.js";

type Message = Record<string, unknown>;

/** A window whose messages an extension answers. */
function windowWith(extension: (message: Message, answer: (m: Message) => void) => void) {
  const origin = "https://omnesis.example.com";
  const listeners = new Set<(event: unknown) => void>();
  const said: Message[] = [];
  const view = {
    crypto: globalThis.crypto,
    location: { origin },
    addEventListener: (_: string, listener: (event: unknown) => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: (event: unknown) => void) =>
      listeners.delete(listener),
    postMessage(data: Message) {
      said.push(data);
      queueMicrotask(() => extension(data, (m) => deliver({ id: data.id, ...m })));
    },
  };
  const deliver = (data: Message, from: { source?: unknown; origin?: string } = {}) => {
    const event = { source: view, origin, ...from, data: { source: "omnesis-sign-in", ...data } };
    for (const listener of [...listeners]) listener(event);
  };
  return { view, said, deliver, listeners };
}

const willing = (message: Message, answer: (m: Message) => void) => {
  if (message.type === "hello") answer({ type: "ready", version: 1 });
  if (message.type === "expect") answer({ type: "expecting" });
};

afterEach(() => vi.useRealTimers());

describe("watching a sign-in through the browser extension", () => {
  test("hands over the address once and reports how the sign-in ended", async () => {
    const { view, said, deliver, listeners } = windowWith(willing);
    const returned = vi.fn();
    const watch = await watchSignIn("https://provider.example/authorize", returned, { view });
    const id = said[0]!.id;
    expect(said.map((m) => m.type)).toEqual(["hello", "expect"]);
    expect(said[1]!.url).toBe("https://provider.example/authorize");

    deliver({ type: "returned", id, address: "http://localhost:3000/cb?code=c" });
    deliver({ type: "returned", id, address: "http://localhost:3000/cb?code=other" });
    expect(returned.mock.calls).toEqual([["http://localhost:3000/cb?code=c"]]);

    watch.finish("done");
    watch.cancel();
    expect(said.slice(2)).toEqual([
      { source: "omnesis-sign-in", id, type: "finished", outcome: "done" },
    ]);
    expect(listeners.size).toBe(0);
  });

  test("ignores another sign-in, another window and another origin", async () => {
    const { view, said, deliver } = windowWith(willing);
    const returned = vi.fn();
    await watchSignIn("https://provider.example/authorize", returned, { view });
    const message = { type: "returned", id: said[0]!.id, address: "http://localhost:3000/cb" };
    deliver({ ...message, id: "someone-else" });
    deliver(message, { source: {} });
    deliver(message, { origin: "https://elsewhere.example.com" });
    expect(returned).not.toHaveBeenCalled();
  });

  test("answers null without an extension, and leaves nothing listening", async () => {
    vi.useFakeTimers();
    const { view, said, listeners } = windowWith(() => {});
    const watch = watchSignIn("https://provider.example/authorize", vi.fn(), { view });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await watch).toBeNull();
    expect(said.map((m) => m.type)).toEqual(["hello"]);
    expect(listeners.size).toBe(0);
  });

  test("answers null when the extension speaks another version or declines", async () => {
    vi.useFakeTimers();
    const newer = windowWith((message, answer) => {
      if (message.type === "hello") answer({ type: "ready", version: 2 });
    });
    expect(await watchSignIn("https://p.example/", vi.fn(), { view: newer.view })).toBeNull();

    const declining = windowWith((message, answer) => {
      if (message.type === "hello") answer({ type: "ready", version: 1 });
    });
    const watch = watchSignIn("https://p.example/", vi.fn(), { view: declining.view });
    await vi.advanceTimersByTimeAsync(1500);
    expect(await watch).toBeNull();
    expect(declining.said.map((m) => m.type)).toEqual(["hello", "expect", "cancel"]);
  });
});
