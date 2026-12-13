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
  it.each(["session", "resource", "mismatch", "disconnected", "refused"])(
    "holds delivery on a %s failure and only alerts the issuing session",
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
      const toast = vi.fn();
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
          connect: () =>
            Promise.resolve({ isConnected: change !== "disconnected", server: "opaque-server-a" }),
          call,
        },
        ui: { log() {}, toast },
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
      if (change !== "disconnected") await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
      if (change === "session") {
        id = "session-b";
        await handlers.get("session.start")(engine, {}, async (e) => e);
      } else if (change === "resource") {
        register(on, { omnesis_mcp_url: "https://gateway-b.example.org/mcp" });
      }
      complete({
        isError: change === "refused",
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
      if (change === "disconnected" || change === "refused") {
        expect(toast).toHaveBeenCalledWith(expect.stringContaining("same request ID"));
      } else if (change === "mismatch") {
        expect(toast).toHaveBeenCalledWith(expect.stringContaining("MCP URL"));
      } else {
        expect(toast).not.toHaveBeenCalled();
      }
    },
  );
});

describe("watch notices in the active Claude session", () => {
  const resource = "https://gateway.example.org/mcp";

  async function resume(url = resource) {
    vi.resetModules();
    const { register } = await import("../../../plugins/omnesis-claude/hooks/register.ts");
    const handlers = new Map();
    register(
      (name, ...args) => {
        handlers.set(name, args.at(-1));
        return { catch() {} };
      },
      { omnesis_mcp_url: url },
    );

    const stored = {
      streams: { a: { ticket: "fixture-ticket", resource, cursor: "c1_1" } },
      statuses: {
        a: { label: "New bulletin", state: "awaiting_approval", approvalId: "approval-a" },
      },
      pending: [{ watchId: "a", firingId: "first", label: "New bulletin" }],
      announced: [],
    };
    const submit = vi.fn();
    const sleep = vi.fn();
    const engine = {
      session: { id: () => "fixture", machine: () => ({ runtimes: ["node"] }) },
      clock: { now: () => 1, sleep },
      store: {
        get: () => stored,
        keys: () => [],
        set: (_, state) => Object.assign(stored, state),
      },
      ui: { log() {}, invalidate() {} },
      prompt: { submit },
      process: {
        hookEnv: () => ({ CLAUDE_PLUGIN_ROOT: "/fixture" }),
        async *spawn() {
          yield {
            stream: "stdout",
            text:
              JSON.stringify({ type: "event", watchId: "a", firingId: "second", cursor: "c1_2" }) +
              "\n",
          };
          return { code: 0 };
        },
      },
    };
    const run = (name, input = {}) => handlers.get(name)(engine, input, async () => "host");
    return { run, submit, sleep, stored };
  }

  it("delivers a firing received while a previous prompt is still being submitted", async () => {
    const { run, submit, stored } = await resume();
    const pending = Promise.withResolvers();
    submit.mockReturnValueOnce(pending.promise);
    await run("session.start");
    await new Promise(setImmediate);
    expect(submit).toHaveBeenCalledOnce();
    expect(stored.pending).toHaveLength(2);
    pending.resolve();
    await new Promise(setImmediate);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1][0].text).toContain("firingId=second");
    expect(stored.announced).toEqual(["first", "second"]);
    await run("session.end");
  });

  it("holds the old gateway's pending prompts and approval links on a new resource", async () => {
    const { run, submit, stored } = await resume(resource + "?workspace=other");
    await run("session.start");
    await new Promise(setImmediate);
    expect(submit).not.toHaveBeenCalled();
    expect(stored.pending).toHaveLength(1);
    expect(await run("ui.render", { surface: "terminal", props: {} })).toBe("host");
    await run("session.end");
  });

  it("does not prompt a session that ended during the gathering delay", async () => {
    const { run, sleep, submit, stored } = await resume();
    const delay = Promise.withResolvers();
    sleep.mockReturnValueOnce(delay.promise);
    await run("session.start");
    await new Promise(setImmediate);
    await run("session.end");
    delay.resolve();
    await new Promise(setImmediate);
    expect(submit).not.toHaveBeenCalled();
    expect(stored.pending).toHaveLength(2);
  });
});
