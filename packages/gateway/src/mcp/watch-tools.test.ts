// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  createWatchInputSchema,
  McpWatchToolError,
  registerWatchMcpTools,
  type McpWatchClient,
} from "./watch-tools.js";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ConnectionWatchView } from "../subscriptions/connection-watches.js";

const base = { condition: "A fictional invoice arrives.", requestId: "request-0001" };

describe("create_watch's target", () => {
  it("is optional, and names the agent host's thread", () => {
    expect(createWatchInputSchema.parse(base)).not.toHaveProperty("target");
    expect(
      createWatchInputSchema.parse({ ...base, target: { thread: "thread-42" } }).target,
    ).toEqual({ thread: "thread-42" });
  });

  it("refuses a blank or overlong thread, and anything else in the target", () => {
    for (const target of [
      { thread: "" },
      { thread: "   " },
      { thread: "t".repeat(201) },
      { thread: "thread-42", agent: "instance:planner" },
      {},
    ]) {
      expect(
        createWatchInputSchema.safeParse({ ...base, target }).success,
        JSON.stringify(target),
      ).toBe(false);
    }
  });
});

const TRIGGER = "https://api.anthropic.com/v1/claude_code/routines/trig_01ToolTask/fire";
const TOKEN = "sk-example-tool-token-0123456789";

describe("create_watch's deliverTo", () => {
  it("takes a Claude task only, with its address and token and nothing else", () => {
    const parsed = createWatchInputSchema.parse({
      ...base,
      deliverTo: { kind: "claude_task", url: TRIGGER, token: TOKEN },
    });
    expect(parsed.deliverTo).toEqual({ kind: "claude_task", url: TRIGGER, token: TOKEN });
    for (const deliverTo of [
      { kind: "webhook", url: TRIGGER, token: TOKEN },
      { kind: "claude_task", url: TRIGGER },
      { kind: "claude_task", url: TRIGGER, token: TOKEN, askGrantId: "grant-a" },
    ]) {
      expect(createWatchInputSchema.safeParse({ ...base, deliverTo }).success).toBe(false);
    }
  });

  it("passes the task to the gateway and answers with its trigger id, never its token", async () => {
    const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (args: unknown) => Promise<unknown>,
      ) => handlers.set(name, handler),
    } as unknown as McpServer;
    const created: Array<Parameters<McpWatchClient["create"]>[0]> = [];
    const view: ConnectionWatchView = {
      watchId: "watch-1",
      condition: base.condition,
      label: null,
      purpose: null,
      status: "pending_approval",
      createdAt: new Date(0).toISOString(),
      lastFiredAt: null,
      firingCount: 0,
      route: { kind: "none" },
      deliverTo: { kind: "claude_task", triggerId: "trig_01ToolTask", confirmed: false },
      thread: null,
    };
    registerWatchMcpTools(server, {
      create: async (input) => {
        created.push(input);
        return { status: "ready", watch: view };
      },
      testRoute: async () => ({ route: { kind: "none" }, results: [] }),
      list: async () => [view],
      get: async () => view,
      setPaused: async () => view,
      delete: async () => {},
    });
    const answer = await handlers.get("create_watch")!({
      ...base,
      deliverTo: { kind: "claude_task", url: ` ${TRIGGER} `, token: ` ${TOKEN} ` },
    });
    expect(created[0]?.deliverTo).toEqual({ kind: "claude_task", url: TRIGGER, token: TOKEN });
    const text = JSON.stringify(answer);
    expect(text).toContain("trig_01ToolTask");
    expect(text).toContain("waits for the user to confirm it");
    expect(text).not.toContain(TOKEN);
    // The watch has a destination, so the agent is not told to subscribe.
    expect(text).not.toContain("events/subscribe");
  });

  it("passes a refusal through as a tool error", async () => {
    const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (args: unknown) => Promise<unknown>,
      ) => handlers.set(name, handler),
    } as unknown as McpServer;
    registerWatchMcpTools(server, {
      create: async () => {
        throw new McpWatchToolError(
          "deliverTo accepts only a Claude scheduled task's API trigger address.",
        );
      },
    } as unknown as McpWatchClient);
    const answer = (await handlers.get("create_watch")!({
      ...base,
      deliverTo: { kind: "claude_task", url: "https://hooks.example.com/x", token: TOKEN },
    })) as { isError: boolean; content: Array<{ text: string }> };
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("trigger address");
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
  });
});

describe("get_watch_ticket", () => {
  const TICKET = { watchId: "watch-1", ticket: `omtk_${"a".repeat(43)}`, cursor: "c1_5_abc" };
  const view: ConnectionWatchView = {
    watchId: "watch-1",
    condition: base.condition,
    label: "Invoices",
    purpose: null,
    status: "active",
    createdAt: new Date(0).toISOString(),
    lastFiredAt: null,
    firingCount: 0,
    route: { kind: "none" },
    deliverTo: null,
    thread: null,
  };

  function tools(client: Partial<McpWatchClient>) {
    const handlers = new Map<string, (args: unknown) => Promise<Record<string, unknown>>>();
    const configs = new Map<string, { description?: string }>();
    const server = {
      registerTool: (
        name: string,
        config: { description?: string },
        handler: (args: unknown) => Promise<Record<string, unknown>>,
      ) => {
        handlers.set(name, handler);
        configs.set(name, config);
      },
    } as unknown as McpServer;
    registerWatchMcpTools(server, client as McpWatchClient);
    return { handlers, configs };
  }

  it("exists only for a client that is offered tickets", () => {
    expect(tools({}).handlers.has("get_watch_ticket")).toBe(false);
    const { handlers, configs } = tools({ issueTicket: async () => TICKET });
    expect(handlers.has("get_watch_ticket")).toBe(true);
    expect(configs.get("get_watch_ticket")?.description).toContain("Omnesis plugin");
  });

  it("answers with the ticket and the event its stream carries, as structured content and as JSON text", async () => {
    const asked: string[] = [];
    const { handlers } = tools({
      issueTicket: async (watchId) => {
        asked.push(watchId);
        return TICKET;
      },
    });
    const answer = (await handlers.get("get_watch_ticket")!({ watchId: "watch-1" })) as {
      content: Array<{ text: string }>;
      structuredContent: unknown;
    };
    const expected = { ...TICKET, event: "omnesis.watch.fired" };
    expect(asked).toEqual(["watch-1"]);
    expect(answer.structuredContent).toEqual(expected);
    expect(JSON.parse(answer.content[0]!.text)).toEqual(expected);
  });

  it("passes a refusal through as a tool error", async () => {
    const { handlers } = tools({
      issueTicket: async () => {
        throw new McpWatchToolError("No watch with that id belongs to this connection.");
      },
    });
    const answer = (await handlers.get("get_watch_ticket")!({ watchId: "watch-9" })) as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
    expect(answer.isError).toBe(true);
    expect(answer.content[0]!.text).toContain("No watch with that id");
  });

  it("is never put in create_watch's answer, which tells such a client its plugin opens the stream", async () => {
    const { handlers } = tools({
      create: async () => ({ status: "ready", watch: view }),
      issueTicket: async () => TICKET,
    });
    const answer = await handlers.get("create_watch")!(base);
    expect(answer["_meta"]).toBeUndefined();
    const text = JSON.stringify(answer["content"]);
    expect(text).toMatch(/^\[\{"type":"text","text":"Watch watch-1 \(Invoices\) is active\./);
    expect(text).toContain("plugin opens its push stream");
    expect(text).not.toContain("events/subscribe");
  });

  it("leaves another client's create_watch answer telling it to subscribe", async () => {
    const { handlers } = tools({ create: async () => ({ status: "ready", watch: view }) });
    const text = JSON.stringify((await handlers.get("create_watch")!(base))["content"]);
    expect(text).toContain("events/subscribe");
    expect(text).not.toContain("plugin");
  });
});
