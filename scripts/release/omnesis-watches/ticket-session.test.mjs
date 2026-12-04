// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";

describe("ticket issuance belongs to its original session and configuration", () => {
  it("drops a ticket queued behind a store read when its session changes", async () => {
    vi.resetModules();
    const { register } = await import("../../../plugins/omnesis-claude/hooks/register.ts");
    const handlers = new Map();
    const on = (name, ...args) => {
      handlers.set(name, args.at(-1));
      return { catch() {} };
    };
    let id = "session-a";
    let holdRead = false;
    let readStarted = false;
    let release;
    const blocked = new Promise((resolve) => {
      release = resolve;
    });
    const writes = [];
    const engine = {
      session: { id: () => Promise.resolve(id) },
      clock: { now: () => Promise.resolve(1) },
      store: {
        keys: () => Promise.resolve([]),
        get: () => {
          if (!holdRead) return Promise.resolve(undefined);
          readStarted = true;
          return blocked;
        },
        set: (...args) => {
          writes.push(args);
          return Promise.resolve();
        },
      },
      mcp: {
        connect: () => Promise.resolve({ isConnected: true, server: "opaque-a" }),
        call: () =>
          Promise.resolve({
            structuredContent: {
              watchId: "watch-a",
              ticket: "fixture-ticket-a",
              cursor: "c1_0",
              resource: "https://gateway-a.example.org/mcp",
            },
          }),
      },
      ui: { log() {}, toast() {} },
    };
    register(on, { omnesis_mcp_url: "https://gateway-a.example.org/mcp" });
    await handlers.get("session.start")(engine, {}, async (e) => e);
    await new Promise(setImmediate);
    holdRead = true;
    await handlers.get("tool.call")(
      engine,
      { tool: "mcp__plugin_omnesis_omnesis__create_watch" },
      async () => ({ result: { structuredContent: { watchId: "watch-a", status: "active" } } }),
    );
    await vi.waitFor(() => expect(readStarted).toBe(true));
    id = "session-b";
    await handlers.get("session.start")(engine, {}, async (e) => e);
    holdRead = false;
    release(undefined);
    await new Promise(setImmediate);
    await handlers.get("session.end")(engine, {}, async (e) => e);
    expect(writes).toEqual([]);
  });
  it("does not request an A watch ticket when create_watch settles after session B loads", async () => {
    vi.resetModules();
    const { register } = await import("../../../plugins/omnesis-claude/hooks/register.ts");
    const handlers = new Map();
    const on = (name, ...args) => {
      handlers.set(name, args.at(-1));
      return { catch() {} };
    };
    let id = "session-a";
    let complete;
    const result = new Promise((resolve) => {
      complete = resolve;
    });
    const connect = vi.fn(() => Promise.resolve({ isConnected: true, server: "opaque-a" }));
    const writes = [];
    const engine = {
      session: { id: () => Promise.resolve(id) },
      clock: { now: () => Promise.resolve(1) },
      store: {
        keys: () => Promise.resolve([]),
        get: () => Promise.resolve(undefined),
        set: (...args) => {
          writes.push(args);
          return Promise.resolve();
        },
      },
      mcp: { connect },
      ui: { log() {}, toast() {} },
    };
    register(on, { omnesis_mcp_url: "https://gateway-a.example.org/mcp" });
    await handlers.get("session.start")(engine, {}, async (e) => e);
    await new Promise(setImmediate);
    const pending = handlers.get("tool.call")(
      engine,
      { tool: "mcp__plugin_omnesis_omnesis__create_watch" },
      () => result,
    );
    id = "session-b";
    await handlers.get("session.start")(engine, {}, async (e) => e);
    await new Promise(setImmediate);
    complete({ result: { structuredContent: { watchId: "watch-a", status: "active" } } });
    await pending;
    await new Promise(setImmediate);
    await handlers.get("session.end")(engine, {}, async (e) => e);
    expect(connect).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
  it.each(["session", "resource", "mismatch"])(
    "drops delayed issuance after a %s change",
    async (change) => {
      vi.resetModules();
      const { register } = await import("../../../plugins/omnesis-claude/hooks/register.ts");
      const handlers = new Map();
      const on = (name, ...args) => {
        handlers.set(name, args.at(-1));
        return { catch() {} };
      };
      let id = "session-a";
      let complete;
      const issued = new Promise((resolve) => {
        complete = resolve;
      });
      const writes = [];
      const call = vi.fn(() => issued);
      const engine = {
        session: { id: () => Promise.resolve(id) },
        clock: { now: () => Promise.resolve(1) },
        store: {
          keys: () => Promise.resolve([]),
          get: () => Promise.resolve(undefined),
          set: (...args) => {
            writes.push(args);
            return Promise.resolve();
          },
        },
        mcp: {
          connect: () => Promise.resolve({ isConnected: true, server: "opaque-server-a" }),
          call,
        },
        ui: { log() {}, toast() {} },
      };
      register(on, {
        omnesis_mcp_url:
          change === "mismatch"
            ? "https://gateway-b.example.org/mcp"
            : "https://gateway-a.example.org/mcp",
      });
      await handlers.get("session.start")(engine, {}, async (e) => e);
      await new Promise(setImmediate);
      await handlers.get("tool.call")(
        engine,
        { tool: "mcp__plugin_omnesis_omnesis__create_watch" },
        async () => ({ result: { structuredContent: { watchId: "watch-a", status: "active" } } }),
      );
      await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
      if (change === "session") {
        id = "session-b";
        await handlers.get("session.start")(engine, {}, async (e) => e);
      } else if (change === "resource") {
        register(on, { omnesis_mcp_url: "https://gateway-b.example.org/mcp" });
      }
      complete({
        structuredContent: {
          watchId: "watch-a",
          ticket: "fixture-ticket-a",
          cursor: "c1_0",
          resource: "https://gateway-a.example.org/mcp",
        },
      });
      await new Promise(setImmediate);
      await handlers.get("session.end")(engine, {}, async (e) => e);
      expect(writes).toEqual([]);
    },
  );
});
