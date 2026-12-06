// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  createWatchInputSchema,
  updateWatchInputSchema,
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
      instructions: null,
      prefer: null,
      instructionsChange: null,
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
      changeInstructions: async () => view,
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
  const TICKET = {
    watchId: "watch-1",
    ticket: `omtk_${"a".repeat(43)}`,
    cursor: "c1_5_abc",
    resource: "https://gateway.example.com/mcp",
  };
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
    instructions: null,
    prefer: null,
    instructionsChange: null,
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
    expect(configs.get("get_watch_ticket")?.description).toContain("omnesis-watches");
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

  it("tells such a client, while the watch waits for approval, that its firings will come to this session", async () => {
    const { handlers } = tools({
      create: async () => ({
        status: "ready",
        watch: { ...view, status: "pending_approval", approvalId: "approval-1" },
      }),
      issueTicket: async () => TICKET,
    });
    const answer = await handlers.get("create_watch")!(base);
    // The push stream the plugin opens next is its route, not "none".
    expect(answer["structuredContent"]).toMatchObject({
      status: "pending_approval",
      route: { kind: "stream", open: false },
    });
    const text = JSON.stringify(answer["content"]);
    expect(text).toContain("Once the user approves it, its firings are delivered to this session");
  });

  it("says who declined a watch", async () => {
    const { handlers } = tools({
      get: async () => ({ ...view, status: "denied", deniedBy: "user" }),
    });
    const text = JSON.stringify(
      (await handlers.get("get_watch")!({ watchId: "watch-1" }))["content"],
    );
    expect(text).toContain("is declined by the user.");
  });

  it("leaves another client's create_watch answer telling it to subscribe", async () => {
    const { handlers } = tools({ create: async () => ({ status: "ready", watch: view }) });
    const text = JSON.stringify((await handlers.get("create_watch")!(base))["content"]);
    expect(text).toContain("events/subscribe");
    expect(text).not.toContain("plugin");
  });
});

describe("a watch's instructions and prefer", () => {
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
    instructions: "File the invoice under Bills and post a summary.",
    prefer: "fresh_run",
    instructionsChange: null,
  };

  function tools(client: Partial<McpWatchClient>) {
    const handlers = new Map<string, (args: unknown) => Promise<Record<string, unknown>>>();
    const server = {
      registerTool: (
        name: string,
        _config: unknown,
        handler: (args: unknown) => Promise<Record<string, unknown>>,
      ) => handlers.set(name, handler),
    } as unknown as McpServer;
    registerWatchMcpTools(server, client as McpWatchClient);
    return handlers;
  }

  it("are optional on create_watch, capped, and prefer is one of two values", () => {
    const parsed = createWatchInputSchema.parse({
      ...base,
      instructions: "Draft a reply.",
      prefer: "same_conversation",
    });
    expect(parsed).toMatchObject({ instructions: "Draft a reply.", prefer: "same_conversation" });
    expect(createWatchInputSchema.parse(base)).not.toHaveProperty("instructions");
    for (const extra of [
      { instructions: "" },
      { instructions: "   " },
      { instructions: "x".repeat(2_001) },
      { prefer: "whenever" },
    ]) {
      expect(createWatchInputSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
    expect(
      createWatchInputSchema.safeParse({ ...base, instructions: "x".repeat(2_000) }).success,
    ).toBe(true);
  });

  it("are passed to the gateway trimmed when a watch is created", async () => {
    const created: Array<Parameters<McpWatchClient["create"]>[0]> = [];
    const handlers = tools({
      create: async (input) => {
        created.push(input);
        return { status: "ready", watch: view };
      },
    });
    await handlers.get("create_watch")!({
      ...base,
      instructions: "  Draft a reply.  ",
      prefer: "fresh_run",
    });
    expect(created[0]).toMatchObject({ instructions: "Draft a reply.", prefer: "fresh_run" });
  });

  it("update_watch takes paused, instructions or prefer, and needs one of them", () => {
    expect(updateWatchInputSchema.safeParse({ watchId: "watch-1" }).success).toBe(false);
    expect(updateWatchInputSchema.safeParse({ watchId: "watch-1", paused: true }).success).toBe(
      true,
    );
    expect(
      updateWatchInputSchema.safeParse({ watchId: "watch-1", instructions: null }).success,
    ).toBe(true);
    expect(
      updateWatchInputSchema.safeParse({ watchId: "watch-1", prefer: "fresh_run" }).success,
    ).toBe(true);
    expect(updateWatchInputSchema.safeParse({ watchId: "watch-1", instructions: "" }).success).toBe(
      false,
    );
  });

  it("update_watch asks for a change and says the approved version keeps serving", async () => {
    const changes: unknown[] = [];
    const paused: boolean[] = [];
    const handlers = tools({
      changeInstructions: async (_id, patch) => {
        changes.push(patch);
        return {
          ...view,
          instructionsChange: {
            instructions: "Archive it.",
            prefer: "fresh_run",
            requestedAt: new Date(0).toISOString(),
          },
        };
      },
      setPaused: async (_id, value) => {
        paused.push(value);
        return view;
      },
    });
    const answer = await handlers.get("update_watch")!({
      watchId: "watch-1",
      instructions: " Archive it. ",
    });
    expect(changes).toEqual([{ instructions: "Archive it." }]);
    expect(paused).toEqual([]);
    expect(JSON.stringify(answer["content"])).toContain("waits for the user's approval");

    await handlers.get("update_watch")!({ watchId: "watch-1", instructions: null, paused: true });
    expect(changes[1]).toEqual({ instructions: null });
    expect(paused).toEqual([true]);
  });

  it("are read back by get_watch and list_watches", async () => {
    const handlers = tools({ get: async () => view, list: async () => [view] });
    const got = await handlers.get("get_watch")!({ watchId: "watch-1" });
    expect(got["structuredContent"]).toMatchObject({
      instructions: view.instructions,
      prefer: "fresh_run",
    });
    const listed = await handlers.get("list_watches")!({});
    expect(listed["structuredContent"]).toEqual({ watches: [view] });
  });
});

describe("watch metadata disclosure boundary", () => {
  it.each(["pending_approval", "denied", "active"] as const)(
    "omits owner replay evidence from every tool when the watch is %s",
    async (status) => {
      for (const plugin of [false, true]) {
        const handlers = new Map<string, (args: unknown) => Promise<unknown>>();
        const server = {
          registerTool: (
            name: string,
            _config: unknown,
            handler: (args: unknown) => Promise<unknown>,
          ) => handlers.set(name, handler),
        } as unknown as McpServer;
        const view = {
          watchId: "watch-private",
          condition: base.condition,
          label: null,
          purpose: null,
          status,
          createdAt: new Date(0).toISOString(),
          lastFiredAt: null,
          firingCount: 0,
          route: { kind: "none" as const },
          deliverTo: null,
          thread: null,
          instructions: null,
          prefer: null,
          instructionsChange: null,
          firingEstimate: { perDay: 37.625, basis: "nominations", samples: [{ seq: 724 }] },
          corpusPayload: "Fictional replay evidence",
        };
        registerWatchMcpTools(server, {
          create: async () => ({ status: "ready", watch: view }),
          list: async () => [view],
          get: async () => view,
          setPaused: async () => view,
          changeInstructions: async () => view,
          delete: async () => {},
          testRoute: async () => ({ route: { kind: "none" }, results: [] }),
          ...(plugin
            ? {
                issueTicket: async () => ({
                  watchId: view.watchId,
                  ticket: `omtk_${"a".repeat(43)}`,
                  cursor: "c1_5_abc",
                  resource: "https://gateway.example.com/mcp",
                }),
              }
            : {}),
        });
        const requests = [
          ["create_watch", base],
          ["get_watch", { watchId: view.watchId }],
          ["list_watches", {}],
          ["update_watch", { watchId: view.watchId, paused: true }],
          [
            "update_watch",
            { watchId: view.watchId, instructions: "Summarize the approved firing." },
          ],
        ] as const;
        for (const [tool, input] of requests) {
          const result = await handlers.get(tool)!(input);
          expect(result).not.toHaveProperty("isError", true);
          expect(JSON.stringify(result)).not.toMatch(
            /"firingEstimate"|"perDay"|"samples"|"corpusPayload"|Fictional replay evidence|Replay estimates|37\.6/,
          );
        }
      }
    },
  );
});
