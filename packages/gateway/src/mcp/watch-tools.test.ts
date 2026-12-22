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
      checkFirings: async () => ({ firings: [], more: false }),
      plugin: false,
      issueTicket: async () => {
        throw new Error("not issued in this test");
      },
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

  it("is offered to every client, for a helper that streams or polls without the sign-in", () => {
    const { handlers, configs } = tools({});
    expect(handlers.has("get_watch_ticket")).toBe(true);
    const description = configs.get("get_watch_ticket")?.description ?? "";
    expect(description).toContain("events/poll");
    expect(description).toContain("Mcp-Method (the method) and Mcp-Name (omnesis.watch.fired)");
    expect(description).toContain("revokes the oldest");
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
      plugin: true,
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
      plugin: true,
      issueTicket: async () => TICKET,
    });
    const answer = await handlers.get("create_watch")!(base);
    // The push stream the plugin opens next is its route, not "none".
    expect(answer["structuredContent"]).toMatchObject({
      status: "pending_approval",
      route: { kind: "stream" },
    });
    // Whether a stream is open says nothing about this session: it is not told.
    expect((answer["structuredContent"] as { route: object }).route).not.toHaveProperty("open");
    const text = JSON.stringify(answer["content"]);
    expect(text).toContain("Once the user approves it, its firings are delivered to this session");
  });

  it("never tells the plugin's session that another session's stream is closed", async () => {
    const earlier = {
      ...view,
      watchId: "watch-earlier",
      route: { kind: "stream" as const, open: false },
    };
    const plugin = tools({ plugin: true, list: async () => [earlier] });
    const listed = await plugin.handlers.get("list_watches")!({});
    const text = JSON.stringify(listed["content"]);
    expect(text).not.toContain("closed");
    expect(text).toContain("the session that created the watch");
    expect(listed["structuredContent"]).toEqual({
      watches: [expect.objectContaining({ route: { kind: "stream" } })],
    });
    // A client holding its own stream is still told whether it is open.
    const own = tools({ list: async () => [earlier] });
    const ownText = JSON.stringify((await own.handlers.get("list_watches")!({}))["content"]);
    expect(ownText).toContain("which is closed now");
    // A stream open now is reported open to the plugin as well.
    const opened = tools({
      get: async () => ({ ...earlier, route: { kind: "stream" as const, open: true } }),
      plugin: true,
    });
    expect(
      (await opened.handlers.get("get_watch")!({ watchId: "watch-earlier" }))["structuredContent"],
    ).toMatchObject({ route: { kind: "stream", open: true } });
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
          checkFirings: async () => ({ firings: [], more: false }),
          plugin,
          issueTicket: async () => ({
            watchId: view.watchId,
            ticket: `omtk_${"a".repeat(43)}`,
            cursor: "c1_5_abc",
            resource: "https://gateway.example.com/mcp",
          }),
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

describe("a watch still compiling", () => {
  const compiling = {
    status: "compiling" as const,
    requestId: "request-0001",
    watchId: "watch-slow",
  };
  const request = {
    watchId: "watch-slow",
    condition: base.condition,
    label: null,
    purpose: null,
    createdAt: new Date(0).toISOString(),
    lastFiredAt: null,
    firingCount: 0,
    route: { kind: "none" as const },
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

  const textOf = (answer: Record<string, unknown>) =>
    (answer["content"] as Array<{ text: string }>).map((part) => part.text).join("\n");

  it("is answered with its id, how long compiling takes, and to follow it with get_watch", async () => {
    const { handlers } = tools({ create: async () => compiling });
    const answer = await handlers.get("create_watch")!(base);
    expect(answer["isError"]).toBeUndefined();
    const text = textOf(answer);
    // Clients that show only structured content get the same next step.
    expect(answer["structuredContent"]).toEqual({
      ...compiling,
      next: text.slice("Watch watch-slow is compiling. ".length),
    });
    // The plugin reads the id from this opening, whichever client it is.
    expect(text).toMatch(/^Watch watch-slow is compiling\./);
    expect(text).toContain("one to several minutes");
    expect(text).toContain("get_watch (watchId watch-slow) about once a minute");
    expect(text).toContain("never with the condition in other words");
    expect(text).not.toContain("plugin");
  });

  it("tells the plugin's session that its plugin follows it, and that it may create others", async () => {
    const { handlers } = tools({ create: async () => compiling, plugin: true });
    const answer = await handlers.get("create_watch")!(base);
    const next =
      "The plugin follows compilation and approval automatically; do not poll or ask the user to report approval. You may create other watches meanwhile.";
    expect(textOf(answer)).toBe(`Watch watch-slow (plugin) is compiling. ${next}`);
    expect(answer["structuredContent"]).toMatchObject({ next });
  });

  it("says a request waits its turn, and how many wait ahead of it", async () => {
    const { handlers } = tools({
      create: async (input) => ({ ...compiling, requestId: input.requestId, queuedAhead: 2 }),
    });
    const answer = await handlers.get("create_watch")!({
      condition: "A fictional invoice of any kind arrives.",
      requestId: "request-0002",
    });
    expect(answer["structuredContent"]).toEqual({
      ...compiling,
      requestId: "request-0002",
      queuedAhead: 2,
      next: expect.stringContaining("It is queued, 2 ahead of it"),
    });
    const text = textOf(answer);
    expect(text).toMatch(/^Watch watch-slow is compiling\./);
    expect(text).toContain("starts by itself");
    expect(text).toContain("You may create other, different watches meanwhile.");
    // Nothing points the agent anywhere but these tools.
    expect(text).not.toMatch(/\bomnesis watch/);
  });

  it("names the next request to start as next in line", async () => {
    const { handlers } = tools({
      get: async () => ({ ...request, status: "compiling" as const, queuedAhead: 0 }),
    });
    const answer = await handlers.get("get_watch")!({ watchId: "watch-slow" });
    expect(answer["structuredContent"]).toMatchObject({ status: "compiling", queuedAhead: 0 });
    expect(textOf(answer)).toContain("It is queued: it starts as soon as one of the compiles");
  });

  it("gets a request id when the client gave none, and returns it", async () => {
    const asked: string[] = [];
    const { handlers } = tools({
      create: async (input) => {
        asked.push(input.requestId);
        return { ...compiling, requestId: input.requestId };
      },
    });
    const answer = await handlers.get("create_watch")!({ condition: base.condition });
    expect(asked[0]).toMatch(/^req-[0-9a-f-]{36}$/u);
    expect(answer["structuredContent"]).toMatchObject({ requestId: asked[0] });
    expect(createWatchInputSchema.safeParse({ condition: base.condition }).success).toBe(true);
  });

  it("is read by get_watch and list_watches as compiling, then refused with its reason", async () => {
    const refused = {
      ...request,
      status: "refused" as const,
      refusedReason: "Omnesis cannot read that kind of data.",
      refusalAnswerTaskId: "task-refusal-1",
    };
    let current: typeof refused | (typeof request & { status: "compiling" }) = {
      ...request,
      status: "compiling",
    };
    const { handlers } = tools({ get: async () => current, list: async () => [current] });

    const first = await handlers.get("get_watch")!({ watchId: "watch-slow" });
    expect(first["isError"]).toBeUndefined();
    expect(first["structuredContent"]).toMatchObject({ status: "compiling" });
    expect(textOf(first)).toContain("is still compiling");
    expect(textOf(first)).toContain("get_watch in about a minute");
    const listed = await handlers.get("list_watches")!({});
    expect(listed["structuredContent"]).toMatchObject({ watches: [{ status: "compiling" }] });

    current = refused;
    const later = await handlers.get("get_watch")!({ watchId: "watch-slow" });
    expect(later["structuredContent"]).toMatchObject({
      status: "refused",
      refusedReason: "Omnesis cannot read that kind of data.",
    });
    expect(textOf(later)).toContain("Omnesis cannot read that kind of data.");
    expect(textOf(later)).toContain("get_answer_status taskId=task-refusal-1");
  });

  it("answers with the watch it made even when describing it fails", async () => {
    const { handlers } = tools({
      create: async () => ({
        status: "ready",
        // A view the tool cannot describe stands for any failure after the watch exists.
        watch: { ...request, status: "unknown" } as unknown as ConnectionWatchView,
      }),
    });
    const answer = await handlers.get("create_watch")!(base);
    expect(answer["isError"]).toBeUndefined();
    expect(answer["structuredContent"]).toMatchObject({ watchId: "watch-slow" });
    expect(textOf(answer)).toContain("Watch watch-slow was created");
  });

  it("describes compiling for every client, and following it with get_watch only for those without the plugin", () => {
    const generic = tools({}).configs;
    expect(generic.get("create_watch")?.description).toContain("one to several minutes");
    expect(generic.get("create_watch")?.description).toContain("get_watch about once a minute");
    expect(generic.get("get_watch")?.description).toContain("still compiling");
    const plugin = tools({ plugin: true }).configs;
    expect(plugin.get("create_watch")?.description).toContain("plugin follows compilation");
    expect(plugin.get("create_watch")?.description).not.toContain("get_watch about once a minute");
  });
});

describe("create_watch's registered schema", () => {
  function createSchema(options?: { push: boolean; hostBound?: boolean }) {
    let schema: { safeParse: (value: unknown) => { success: boolean } } | undefined;
    const server = {
      registerTool: (name: string, config: { inputSchema: typeof schema }) => {
        if (name === "create_watch") schema = config.inputSchema;
      },
    } as unknown as McpServer;
    registerWatchMcpTools(server, {} as McpWatchClient, options);
    return schema!;
  }
  const withThread = { ...base, target: { thread: "thread-42" } };

  it("refuses target on a connection not bound to an agent host", () => {
    expect(createSchema().safeParse(base).success).toBe(true);
    expect(createSchema().safeParse(withThread).success).toBe(false);
    expect(createSchema({ push: false }).safeParse(withThread).success).toBe(false);
  });

  it("accepts target from an agent host's agent", () => {
    expect(createSchema({ push: true, hostBound: true }).safeParse(withThread).success).toBe(true);
  });
});

describe("check_watch_firings", () => {
  function tools(client: Partial<McpWatchClient>, options?: { push: boolean }) {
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
    registerWatchMcpTools(server, client as McpWatchClient, options);
    return { handlers, configs };
  }
  const textOf = (answer: Record<string, unknown>) =>
    (answer["content"] as Array<{ text: string }>)[0]!.text;
  const firing = {
    watchId: "watch-1",
    firingId: "firing-1",
    firedAt: "2026-03-02T09:30:00.000Z",
    condition: base.condition,
    label: "Invoices",
    matchCount: 1,
    seenBefore: false,
  };

  it("is not offered to a session of the watches plugin, which brings firings itself", () => {
    expect(tools({ plugin: true }).handlers.has("check_watch_firings")).toBe(false);
    expect(tools({}).handlers.has("check_watch_firings")).toBe(true);
  });

  it("answers an empty inbox in a few words, so a check on every run costs almost nothing", async () => {
    const { handlers } = tools({ checkFirings: async () => ({ firings: [], more: false }) });
    const answer = await handlers.get("check_watch_firings")!({});
    expect(textOf(answer)).toBe("No new firings.");
    expect(answer["structuredContent"]).toEqual({ firings: [], more: false });
  });

  it("lists each firing with the firingId to ask Omnesis about, and passes a watch filter through", async () => {
    const asked: Array<string | undefined> = [];
    const { handlers } = tools({
      checkFirings: async (watchId) => {
        asked.push(watchId);
        return {
          firings: [firing, { ...firing, firingId: "firing-2", seenBefore: true }],
          more: true,
        };
      },
    });
    const answer = await handlers.get("check_watch_firings")!({ watchId: "watch-1" });
    expect(asked).toEqual(["watch-1"]);
    const text = textOf(answer);
    expect(text).toMatch(/^2 firings to handle\./);
    expect(text).toContain("ask_omnesis with firingId firing-1");
    expect(text).toContain("firingId firing-2 (seen before)");
    expect(text).toContain("More firings wait");
    expect(answer["structuredContent"]).toMatchObject({ more: true });
  });

  it("passes a refusal through as a tool error", async () => {
    const { handlers } = tools({
      checkFirings: async () => {
        throw new McpWatchToolError("This connection may not receive watch firings now.");
      },
    });
    const answer = await handlers.get("check_watch_firings")!({});
    expect(answer["isError"]).toBe(true);
    expect(textOf(answer)).toContain("may not receive watch firings now");
  });

  it("tells a client that cannot receive pushed events to check, never to subscribe", async () => {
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
    const { handlers, configs } = tools(
      { create: async () => ({ status: "ready", watch: view }) },
      { push: false },
    );
    const description = configs.get("create_watch")?.description ?? "";
    expect(description).toContain("check_watch_firings");
    expect(description).not.toContain("events/subscribe");
    const text = textOf(await handlers.get("create_watch")!(base));
    expect(text).toContain("call check_watch_firings");
    expect(text).not.toContain("events/subscribe");
    // A client that can be pushed to is told to subscribe, with checking as its fallback.
    const push = tools({ create: async () => ({ status: "ready", watch: view }) });
    const pushText = textOf(await push.handlers.get("create_watch")!(base));
    expect(pushText).toContain("events/subscribe");
    expect(pushText).toContain("check_watch_firings");
  });

  it("describes a poll route, and sends no test through it", async () => {
    const polled = { route: { kind: "poll" as const }, results: [] };
    const { handlers } = tools({ testRoute: async () => polled });
    const text = textOf(await handlers.get("test_watch_route")!({ watchId: "watch-1" }));
    expect(text).toContain("Nothing was sent");
    expect(text).toContain("wait in Omnesis for the app's next check");
  });
});
