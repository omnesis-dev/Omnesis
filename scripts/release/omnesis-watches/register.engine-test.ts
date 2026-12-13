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
const TICKET_TOOL = "mcp__plugin_omnesis_omnesis__get_watch_ticket";
const SERVER = "plugin:omnesis:omnesis";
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
  "a new watch's ticket, asked for over the omnesis plugin's server, starts the helper, and a firing becomes one prompt",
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
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0").slice(0, 20) };
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0").slice(20) };
      // The same firing again, as a resumed stream may bring it: dropped.
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_2_0") };
      await held;
      return { value: { code: 0, signal: null } };
    });
    const asked: Array<{ server: string; tool: string; args: Record<string, unknown> }> = [];
    const connected: string[] = [];
    on("mcp.connect", (_, e) => {
      connected.push(e.server);
      return { value: { isConnected: true as const, server: SERVER } };
    });
    on("mcp.call", (_, e) => {
      asked.push(e);
      const ticket = {
        watchId: "watch-1",
        ticket: TICKET,
        cursor: "c1_1_0",
        event: "omnesis.watch.fired",
        resource: URL_OPTION.omnesis_mcp_url,
      };
      return {
        value: {
          content: [{ type: "text" as const, text: JSON.stringify(ticket) }],
          isError: false,
          structuredContent: ticket,
        },
      };
    });
    // An MCP tool's result, as the plugin's tool.call hook sees it: its content blocks.
    on("tool.call", () => ({
      result: [
        {
          type: "text",
          text: "Watch watch-1 (new mail) is active. The omnesis-watches plugin opens its push stream and wakes this session when it fires.",
        },
      ],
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
    // This plugin declares no server: it reaches the omnesis plugin's by the name /mcp lists.
    expect(connected).toEqual([SERVER]);
    expect(asked).toEqual([
      { server: SERVER, tool: "get_watch_ticket", args: { watchId: "watch-1" } },
    ]);
    expect(spawned.length).toBe(1);
    expect(spawned[0]!.argv).toEqual(["node", "/plugins/omnesis-claude/helper/omnesis-events.mjs"]);
    expect(JSON.parse(spawned[0]!.input ?? "{}")).toEqual({
      url: "https://gateway.example.com/mcp",
      streams: [
        {
          watchId: "watch-1",
          ticket: TICKET,
          cursor: "c1_1_0",
          resource: URL_OPTION.omnesis_mcp_url,
        },
      ],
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
          "watch-1": {
            watchId: "watch-1",
            ticket: TICKET,
            cursor: "c1_5_0",
            stopped: null,
            resource: URL_OPTION.omnesis_mcp_url,
          },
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
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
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
      {
        watchId: "watch-1",
        ticket: TICKET,
        cursor: "c1_5_0",
        resource: URL_OPTION.omnesis_mcp_url,
      },
    ]);

    await clock.advance(3_000);
    expect(prompts).toEqual([
      [
        "2 Omnesis watch updates arrived while this session was not reading them:",
        "- Watch new mail fired (firing firing-5); ask Omnesis about it with ask_omnesis firingId=firing-5",
        "- Watch new mail fired (firing firing-7); ask Omnesis about it with ask_omnesis firingId=firing-7",
      ].join("\n"),
    ]);
    expect([...store.keys()]).toEqual(["session:session-b"]);
    finish();
  },
);

test(
  "another MCP server's create_watch never makes the plugin ask for a ticket",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on);
    const spawned: unknown[] = [];
    const asked: unknown[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-c" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      return { value: { code: 0, signal: null } };
    });
    on("mcp.connect", () => ({ value: { isConnected: true as const, server: SERVER } }));
    on("mcp.call", (_, e) => {
      asked.push(e);
      return { value: { content: [], isError: true } };
    });
    on("tool.call", () => ({
      result: [{ type: "text", text: "Watch watch-1 (new mail) is active." }],
    }));

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    await $.tool.call({ tool: "mcp__northstar__create_watch", condition: "Anything" });
    await clock.settle();
    expect(asked).toEqual([]);
    expect(spawned).toEqual([]);
    const stored = store.get("session:session-c") as
      { streams?: Record<string, unknown> } | undefined;
    expect(stored?.streams ?? {}).toEqual({});
  },
);

test(
  "a watch still compiling or a refused ticket starts no stream",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on);
    const spawned: unknown[] = [];
    const asked: unknown[] = [];
    let answer: unknown = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-d" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("process.spawn", async function* (_, e) {
      spawned.push(e);
      return { value: { code: 0, signal: null } };
    });
    on("mcp.connect", () => ({ value: { isConnected: true as const, server: SERVER } }));
    on("mcp.call", (_, e) => {
      asked.push(e);
      return {
        value: {
          content: [
            {
              type: "text" as const,
              text: "This watch has ended, so it has no push stream to open.",
            },
          ],
          isError: true,
        },
      };
    });
    on("tool.call", () => ({ result: answer }));

    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    answer = [
      {
        type: "text",
        text: "Omnesis is still compiling this watch. Call create_watch again with the same requestId and condition in about a minute to get it.",
      },
    ];
    await $.tool.call({ tool: TOOL, condition: "Tell me when new mail arrives" });
    await clock.settle();
    expect(asked).toEqual([]);
    answer = [
      {
        type: "text",
        text: "Watch watch-1 (new mail) is denied by the user or their privacy policy.",
      },
    ];
    await $.tool.call({ tool: TOOL, condition: "Tell me when new mail arrives" });
    await clock.settle();
    expect(asked.length).toBe(1);
    expect(spawned).toEqual([]);
    const stored = store.get("session:session-d") as
      { streams?: Record<string, unknown> } | undefined;
    expect(stored?.streams ?? {}).toEqual({});
  },
);

test("the model is never offered get_watch_ticket", { options: URL_OPTION }, async ($) => {
  const origin = { plugin: "engine", tier: "core" as const };
  for (const forWhat of ["list", "call"] as const) {
    expect(
      (await $.tool.offer({ tool: TICKET_TOOL, provider: origin, for: forWhat })).isOffered,
    ).toBe(false);
  }
});

test(
  "a compiling JSON result subscribes immediately and shows the actual approval link without waking the model",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    const store = memoryStore(on);
    const prompts: string[] = [];
    let advance!: () => void;
    let finish!: () => void;
    const approved = new Promise<void>((resolve) => {
      advance = resolve;
    });
    const ended = new Promise<void>((resolve) => {
      finish = resolve;
    });
    on("session.end", () => ({ sessionId: "session-lifecycle" }));
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-lifecycle" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("ui.log", () => ({ value: undefined }));
    on("ui.invalidate", () => ({ value: undefined }));
    on("ui.render", () => ({ type: "Text", children: ["engine"] }));
    on("process.spawn", async function* () {
      yield {
        stream: "stdout" as const,
        text: `${JSON.stringify({ type: "lifecycle", watchId: "watch-slow", state: "awaiting_approval", eventId: "event-pending", label: "Planning", approvalId: "approval-slow", cursor: "c1_2_0" })}\n`,
      };
      await approved;
      yield {
        stream: "stdout" as const,
        text: `${JSON.stringify({ type: "lifecycle", watchId: "watch-slow", state: "approved", eventId: "event-approved", label: "Planning", cursor: "c1_3_0" })}\n`,
      };
      await ended;
      return { value: { code: 0, signal: null } };
    });
    on("mcp.connect", () => ({ value: { isConnected: true as const, server: SERVER } }));
    on("mcp.call", () => ({
      value: {
        structuredContent: {
          watchId: "watch-slow",
          ticket: TICKET,
          cursor: "c1_1_0",
          resource: URL_OPTION.omnesis_mcp_url,
        },
      },
    }));
    // A synthetic content envelope, exercised through the real SDK event boundary.
    on("tool.call", () => ({
      result: [
        {
          type: "text",
          text: JSON.stringify({
            watchId: "watch-slow",
            status: "compiling",
            requestId: "request-slow",
          }),
        },
      ],
    }));
    on("prompt.submit", (_, e) => {
      prompts.push(e.text);
      return { text: e.text };
    });
    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    await $.tool.call({ tool: TOOL, condition: "A planning memo arrives" });
    await clock.settle();
    const band = await $.ui.render({
      component: "AbovePrompt",
      surface: "terminal",
      requestId: "watch-band",
      viewport: { columns: 160, rows: 50 },
      props: {
        hasSurvey: false,
        isWorking: false,
        bodyColumns: 100,
        maxRows: 10,
        scroll: { offset: 0, bodyRows: 9 },
        view: {},
      },
    });
    expect(JSON.stringify(band)).toContain("/portal/watches/approvals/approval-slow");
    expect(JSON.stringify(band)).toContain("awaiting approval");
    expect(prompts).toEqual([]);
    advance();
    await clock.settle();
    await clock.advance(3_000);
    expect(prompts).toEqual([]);
    expect(
      (store.get("session:session-lifecycle") as { statuses: Record<string, { state: string }> })
        .statuses["watch-slow"]!.state,
    ).toBe("approved");
    finish();
    await $.session.end({ reason: "exit" });
  },
);

test(
  "the status line follows a watch's latest state: its firings, a pause and its resume",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    memoryStore(on, {
      "session:session-status": {
        streams: {
          "watch-1": {
            watchId: "watch-1",
            ticket: TICKET,
            cursor: "c1_1_0",
            stopped: null,
            resource: URL_OPTION.omnesis_mcp_url,
          },
        },
        pending: [],
        announced: [],
        updatedAt: STARTED_AT,
      },
    });
    const lifecycle = (state: string, cursor: string, reason?: string) =>
      `${JSON.stringify({ type: "lifecycle", watchId: "watch-1", state, eventId: `event-${cursor}`, label: "new mail", cursor, ...(reason ? { reason } : {}) })}\n`;
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let invalidated = 0;
    on("session.end", () => ({ sessionId: "session-status" }));
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-status" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("ui.log", () => ({ value: undefined }));
    on("ui.invalidate", () => {
      invalidated += 1;
      return { value: undefined };
    });
    on("ui.render", () => ({ type: "Text", children: ["engine"] }));
    on("prompt.submit", (_, e) => ({ text: e.text }));
    on("process.spawn", async function* () {
      yield { stream: "stdout" as const, text: lifecycle("approved", "c1_2_0") };
      yield { stream: "stdout" as const, text: eventLine("firing-1", "c1_3_0") };
      yield {
        stream: "stdout" as const,
        text: lifecycle("paused", "c1_4_0", "Paused at the agent's request."),
      };
      yield { stream: "stdout" as const, text: lifecycle("approved", "c1_5_0") };
      await held;
      return { value: { code: 0, signal: null } };
    });
    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    await clock.advance(3_000);
    const band = JSON.stringify(
      await $.ui.render({
        component: "AbovePrompt",
        surface: "terminal",
        requestId: "status-band",
        viewport: { columns: 160, rows: 50 },
        props: {
          hasSurvey: false,
          isWorking: false,
          bodyColumns: 100,
          maxRows: 10,
          scroll: { offset: 0, bodyRows: 9 },
          view: {},
        },
      }),
    );
    expect(band).toContain("Omnesis: new mail · resumed · fired once");
    expect(band).not.toContain("paused");
    // Every transition and the firing asked for the line to be drawn again.
    expect(invalidated).toBeGreaterThanOrEqual(4);
    finish();
    await $.session.end({ reason: "exit" });
  },
);

test(
  "checking a held Answer while waiting preserves the later decision notification",
  { options: URL_OPTION },
  async ($, on) => {
    const clock = mock.clock(on, { now: STARTED_AT });
    memoryStore(on, {
      "session:session-decision": {
        streams: {
          "watch-1": { ticket: TICKET, cursor: "c1_1_0", resource: URL_OPTION.omnesis_mcp_url },
        },
        updatedAt: STARTED_AT,
      },
    });
    const prompts: string[] = [];
    on("session.start", (_, e) => ({ cwd: e.cwd }));
    on("session.id", () => ({ value: "session-decision" }));
    on("session.end", () => ({ sessionId: "session-decision" }));
    on("session.machine", () => ({ value: MACHINE }));
    on("process.hookEnv", () => ({ value: { CLAUDE_PLUGIN_ROOT: "/plugins/omnesis-claude" } }));
    on("process.spawn", async function* () {
      const event = {
        type: "answer",
        watchId: "watch-1",
        eventId: "evt-decided",
        taskId: "task-1",
        decision: "approved",
        cursor: "c1_2_0",
      };
      yield { stream: "stdout" as const, text: JSON.stringify(event) + "\n" };
      return { value: { code: 0, signal: null } };
    });
    on("tool.call", () => ({
      result: JSON.stringify({ taskId: "task-1", status: "approval_required" }),
    }));
    on("prompt.submit", (_, e) => {
      prompts.push(e.text);
      return { text: e.text };
    });
    await $.session.start({ cwd: "/", surface: "terminal", isInteractive: true });
    await clock.settle();
    await $.tool.call({ tool: "mcp__plugin_omnesis_omnesis__get_answer_status", taskId: "task-1" });
    await clock.settle();
    await clock.advance(3_000);
    expect(prompts.length).toBe(1);
    expect(prompts[0]).toContain("get_answer_status taskId=task-1");
    await $.session.end({ reason: "exit" });
  },
);
