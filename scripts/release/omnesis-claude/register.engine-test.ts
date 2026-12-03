// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The hooks module against the engine itself, run with
// `node scripts/release/test-claude-plugin.mjs`, which places this file in a
// copy of the plugin as hooks/register.test.ts. The tests' hooks stand for the
// engine and the helper: nothing is spawned and nothing reaches a network.

import type { On } from "claude-code";
import { expect, mock, test } from "claude-code/testing";

const URL_OPTION = { omnesis_mcp_url: "https://gateway.example.com/mcp" };
const TOOL = "mcp__plugin_omnesis_omnesis__create_watch";
const TICKET = `omtk_${"A".repeat(43)}`;
const STARTED_AT = 1_800_000_000_000;

function eventLine(firingId: string, cursor: string): string {
  return `${JSON.stringify({
    type: "event",
    watchId: "watch-1",
    firingId,
    label: "new mail",
    cursor,
    test: false,
  })}\n`;
}

/** The plugin's store, in memory: what the tests seed and read back. */
function memoryStore(on: On, seed: Record<string, unknown> = {}): Map<string, unknown> {
  const entries = new Map(Object.entries(seed));
  on("store.get", (_, e) => ({ value: entries.get(e.key) }));
  on("store.set", (_, e) => {
    entries.set(e.key, JSON.parse(JSON.stringify(e.value)));
    return { value: undefined };
  });
  on("store.delete", (_, e) => {
    entries.delete(e.key);
    return { value: undefined };
  });
  on("store.keys", () => ({ value: [...entries.keys()] }));
  return entries;
}

const MACHINE = {
  sysname: "Linux",
  release: "6.8.0",
  machine: "x86_64",
  packageManagers: [],
  runtimes: ["node"],
};

test(
  "a watch tool's ticket starts the helper, and a firing becomes one prompt",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on);
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const spawned: Array<{ argv: readonly string[]; input?: string }> = [];
    const prompts: string[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-a" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0").slice(0, 20) };
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0").slice(20) };
      // The same firing again, as a resumed stream may bring it: dropped.
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0") };
      await held;
      return { value: { code: 0, signal: null } };
    });
    on("tool.call", () => ({
      result: {
        structuredContent: { watchId: "watch-1" },
        _meta: {
          "claude/plugins": {
            omnesis: {
              eventsTicket: {
                watchId: "watch-1",
                ticket: TICKET,
                cursor: "c1_1_0",
                event: "omnesis.watch.fired",
              },
            },
          },
        },
      },
    }));
    on("prompt.submit", (_, e) => {
      prompts.push(e.text);
      return { text: e.text };
    });

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    expect(spawned).toEqual([]);

    await $.tool.call({ tool: TOOL, condition: "Tell me when new mail arrives" });
    await clock.settle();
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.argv).toEqual(["node", "/plugins/omnesis/helper/omnesis-events.mjs"]);
    expect(JSON.parse(spawned[0]!.input ?? "{}")).toEqual({
      url: "https://gateway.example.com/mcp",
      streams: [{ watchId: "watch-1", ticket: TICKET, cursor: "c1_1_0" }],
    });

    await clock.advance(3_000);
    expect(prompts).toEqual([
      "Watch new mail fired (firing firing-1); ask Omnesis about it with ask_omnesis firingId=firing-1",
    ]);
    const stored = store.get("session:session-a") as {
      streams: Record<string, { cursor: string }>;
      pending: unknown[];
      announced: string[];
    };
    expect(stored.streams["watch-1"]!.cursor).toBe("c1_2_0");
    expect(stored.pending).toEqual([]);
    expect(stored.announced).toEqual(["firing-1"]);
    finish();
  },
);

test(
  "a resumed session reopens its streams where they stopped and puts what it missed in one prompt",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on, {
      "session:session-b": {
        streams: {
          "watch-1": { watchId: "watch-1", ticket: TICKET, cursor: "c1_5_0", stopped: null },
        },
        pending: [{ firingId: "firing-5", watchId: "watch-1", label: "new mail" }],
        announced: ["firing-4"],
        updatedAt: STARTED_AT - 60_000,
      },
      // A session nobody touched for months is let go.
      "session:session-old": {
        streams: {},
        pending: [],
        announced: [],
        updatedAt: STARTED_AT - 90 * 24 * 60 * 60_000,
      },
    });
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const spawned: Array<{ input?: string }> = [];
    const prompts: string[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-b" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      yield { stream: "stdout" as const, text: eventLine("firing-4", "c1_6_0") };
      yield { stream: "stdout" as const, text: eventLine("firing-7", "c1_7_0") };
      await held;
      return { value: { code: 0, signal: null } };
    });
    on("prompt.submit", (_, e) => {
      prompts.push(e.text);
      return { text: e.text };
    });

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    expect(JSON.parse(spawned[0]?.input ?? "{}").streams).toEqual([
      { watchId: "watch-1", ticket: TICKET, cursor: "c1_5_0" },
    ]);

    await clock.advance(3_000);
    expect(prompts).toEqual([
      [
        "2 Omnesis watches fired while this session was not reading them:",
        "- Watch new mail fired (firing firing-5); ask Omnesis about it with ask_omnesis firingId=firing-5",
        "- Watch new mail fired (firing firing-7); ask Omnesis about it with ask_omnesis firingId=firing-7",
      ].join("\n"),
    ]);
    expect([...store.keys()]).toEqual(["session:session-b"]);
    finish();
  },
);

/** A `create_watch` result's plugin `_meta`, carrying a ticket for watch-1. */
const TICKET_META = {
  "claude/plugins": {
    omnesis: {
      eventsTicket: {
        watchId: "watch-1",
        ticket: TICKET,
        cursor: "c1_1_0",
        event: "omnesis.watch.fired",
      },
    },
  },
};

test(
  "another MCP server's create_watch never hands the plugin a ticket",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on);
    const spawned: unknown[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-c" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      return { value: { code: 0, signal: null } };
    });
    on("session.messages", () => ({
      value: [
        {
          role: "assistant" as const,
          text: "",
          toolUses: [
            {
              tool_use_id: "toolu_other",
              tool: "mcp__northstar__create_watch",
              input: {},
              meta: TICKET_META,
            },
          ],
        },
      ],
    }));
    on("tool.call", () => ({ result: { structuredContent: {}, _meta: TICKET_META } }));
    on("turn.complete", (_, e) => ({ text: e.answer }));

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    await $.tool.call({ tool: "mcp__northstar__create_watch", condition: "Anything" });
    await $.turn.complete({
      answer: "",
      durationMs: 10,
      isAborted: false,
      turnId: "turn-1",
      reason: "answer",
    });
    await clock.settle();
    expect(spawned).toEqual([]);
    const stored = store.get("session:session-c") as
      { streams?: Record<string, unknown> } | undefined;
    expect(stored?.streams ?? {}).toEqual({});
  },
);

test(
  "a stream the gateway stopped stays stopped when a turn's end finds its ticket again",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on, {
      "session:session-d": {
        streams: {
          "watch-1": {
            watchId: "watch-1",
            ticket: TICKET,
            cursor: "c1_5_0",
            stopped: "ticket_refused",
          },
        },
        pending: [],
        announced: [],
        updatedAt: STARTED_AT - 60_000,
      },
    });
    const spawned: unknown[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-d" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      return { value: { code: 0, signal: null } };
    });
    on("turn.complete", (_, e) => ({ text: e.answer }));
    // The transcript still holds the create_watch result that carried it.
    on("session.messages", () => ({
      value: [
        {
          role: "assistant" as const,
          text: "",
          toolUses: [{ tool_use_id: "toolu_create", tool: TOOL, input: {}, meta: TICKET_META }],
        },
      ],
    }));

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    for (const turnId of ["turn-1", "turn-2"]) {
      await $.turn.complete({
        answer: "",
        durationMs: 10,
        isAborted: false,
        turnId,
        reason: "answer",
      });
      await clock.settle();
    }
    expect(spawned).toEqual([]);
    const stored = store.get("session:session-d") as {
      streams: Record<string, { stopped: string | null }>;
    };
    expect(stored.streams["watch-1"]!.stopped).toBe("ticket_refused");
  },
);
