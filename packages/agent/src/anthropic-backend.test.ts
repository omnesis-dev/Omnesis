// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { searchModelContextResult } from "./test-fixtures/search-model-context.js";
import {
  AnthropicBackend,
  anthropicErrorMetadata,
  anthropicFailureMessage,
  anthropicProviderFailure,
  convertHistoryToAnthropic,
  supportsAdaptiveThinking,
  type AnthropicClientLike,
} from "./anthropic-backend.js";
import { dispatchContext } from "./backend.js";
import type {
  MessageCountTokensParams,
  MessageCreateParamsStreaming,
  RawMessageStreamEvent,
  StopReason,
} from "@anthropic-ai/sdk/resources/messages/messages.js";

import type { AgentEvent, ToolResult } from "@omnesis/core";

import type { LlmRequestTiming, ToolContext, ToolHandle } from "./backend.js";

interface RecordedCall {
  messages: MessageCreateParamsStreaming["messages"];
  tools: MessageCreateParamsStreaming["tools"];
  system: MessageCreateParamsStreaming["system"];
  model: string;
  maxTokens: number;
  thinking: MessageCreateParamsStreaming["thinking"];
}

function stubClient(
  scripts: RawMessageStreamEvent[][],
  tokenCounts?: Array<number | Error>,
): {
  client: AnthropicClientLike;
  calls: RecordedCall[];
  countCalls: MessageCountTokensParams[];
} {
  const calls: RecordedCall[] = [];
  const countCalls: MessageCountTokensParams[] = [];
  let i = 0;
  let countIndex = 0;
  const messages: AnthropicClientLike["messages"] = {
    create(params: MessageCreateParamsStreaming) {
      // Deep-clone the messages snapshot — the backend mutates its own
      // `messages` array between iterations.
      calls.push({
        messages: JSON.parse(JSON.stringify(params.messages)),
        tools: params.tools,
        system: params.system,
        model: params.model,
        maxTokens: params.max_tokens,
        thinking: params.thinking,
      });
      const events = scripts[i++];
      if (!events) throw new Error("script exhausted");
      return (async function* () {
        for (const e of events) yield e;
      })();
    },
  };
  if (tokenCounts) {
    messages.countTokens = (params) => {
      countCalls.push(JSON.parse(JSON.stringify(params)) as MessageCountTokensParams);
      const next = tokenCounts[countIndex++];
      if (next instanceof Error) return Promise.reject(next);
      if (next === undefined) return Promise.reject(new Error("count script exhausted"));
      return Promise.resolve({ input_tokens: next });
    };
  }
  const client: AnthropicClientLike = {
    messages,
  };
  return { client, calls, countCalls };
}

function fakeToolHandle(
  name: string,
  fn: (args: unknown, context: ToolContext) => ToolResult,
): ToolHandle {
  return {
    name,
    description: `mock ${name}`,
    schema: z.object({ query: z.string() }),
    async invoke(args, context) {
      return fn(args, context);
    },
  };
}

const baseInput = (overrides: Partial<Parameters<AnthropicBackend["runTurn"]>[0]> = {}) => ({
  sessionId: "S",
  messageId: "M",
  history: [],
  userMessage: "hi",
  tools: [],
  systemPrompt: "you are an agent",
  ...overrides,
});

// Build a synthetic text-only Anthropic stream.
function textOnlyStream(fragments: string[]): RawMessageStreamEvent[] {
  return [
    {
      type: "message_start",
      message: {
        id: "m_anthropic",
        type: "message",
        role: "assistant",
        model: "test",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 50,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_creation: null,
          server_tool_use: null,
          service_tier: null,
        },
        container: null,
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "", citations: null },
    },
    ...fragments.map(
      (text) =>
        ({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        }) as RawMessageStreamEvent,
    ),
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: {
        input_tokens: 0,
        output_tokens: 20,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

function outputUsageStream(
  values: number[],
  stopReason: StopReason = "end_turn",
): RawMessageStreamEvent[] {
  const base = textOnlyStream(["partial"]).filter((event) => event.type !== "message_delta");
  const stopIndex = base.findIndex((event) => event.type === "message_stop");
  base.splice(
    stopIndex,
    0,
    ...values.map(
      (outputTokens) =>
        ({
          type: "message_delta",
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage: {
            input_tokens: 0,
            output_tokens: outputTokens,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_creation: null,
            server_tool_use: null,
          },
        }) as RawMessageStreamEvent,
    ),
  );
  return base;
}

// Build a synthetic tool-use stream that calls `toolName` with `args` then stops.
function toolUseStream(toolName: string, args: unknown, index = 0): RawMessageStreamEvent[] {
  const argsJson = JSON.stringify(args);
  return [
    {
      type: "message_start",
      message: {
        id: "m_a",
        type: "message",
        role: "assistant",
        model: "test",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 30,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_creation: null,
          server_tool_use: null,
          service_tier: null,
        },
        container: null,
      },
    },
    {
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: "toolu_" + (index + 1),
        name: toolName,
        input: {},
        caller: { type: "code" },
      } as unknown as RawMessageStreamEvent["content_block"] extends never
        ? never
        : Extract<RawMessageStreamEvent, { type: "content_block_start" }>["content_block"],
    },
    {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: argsJson },
    },
    { type: "content_block_stop", index },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: {
        input_tokens: 0,
        output_tokens: 15,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

// A stream that emits a `thinking` block (with a signature) at index 0, then a
// `tool_use` block at index 1, and stops with `tool_use` — the shape adaptive
// thinking produces when the model reasons before calling a tool.
function thinkingThenToolUseStream(
  thinkingText: string,
  signature: string,
  toolName: string,
  args: unknown,
): RawMessageStreamEvent[] {
  return [
    {
      type: "message_start",
      message: {
        id: "m_a",
        type: "message",
        role: "assistant",
        model: "test",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 30,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_creation: null,
          server_tool_use: null,
          service_tier: null,
        },
        container: null,
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "thinking", thinking: "", signature: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking: thinkingText },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "signature_delta", signature },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "tool_use",
        id: "toolu_1",
        name: toolName,
        input: {},
      } as unknown as Extract<
        RawMessageStreamEvent,
        { type: "content_block_start" }
      >["content_block"],
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: {
        input_tokens: 0,
        output_tokens: 15,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

// A stream that emits a `redacted_thinking` block (delivered whole, no deltas)
// at index 0, then a `tool_use` at index 1, and stops with `tool_use`.
function redactedThinkingThenToolUseStream(
  data: string,
  toolName: string,
  args: unknown,
): RawMessageStreamEvent[] {
  return [
    {
      type: "message_start",
      message: {
        id: "m_a",
        type: "message",
        role: "assistant",
        model: "test",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 30,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_creation: null,
          server_tool_use: null,
          service_tier: null,
        },
        container: null,
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "redacted_thinking", data },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "tool_use",
        id: "toolu_1",
        name: toolName,
        input: {},
      } as unknown as Extract<
        RawMessageStreamEvent,
        { type: "content_block_start" }
      >["content_block"],
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(args) },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "message_delta",
      delta: { stop_reason: "tool_use", stop_sequence: null },
      usage: {
        input_tokens: 0,
        output_tokens: 15,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_creation: null,
        server_tool_use: null,
      },
    },
    { type: "message_stop" },
  ];
}

describe("AnthropicBackend", () => {
  it.each(["replaced", "omitted", "uncounted", "moving", "over limit", "incomplete", "canceled"])(
    "measures source passages but confirms only the complete generation (%s)",
    async (mode) => {
      const stream = textOnlyStream(["ok"]);
      if (mode === "incomplete") stream.pop();
      const late = mode === "uncounted" || mode === "moving";
      const { client, countCalls, calls } = stubClient(
        [stream],
        [30, mode === "over limit" || mode === "moving" ? 5001 : 40],
      );
      const backend = new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        client,
        modelLimits: { maxInputTokens: 5000 },
        contextSafetyMarginTokens: 0,
      });
      const controller = new AbortController();
      const measured = vi.fn();
      const generated = vi.fn();
      const input = baseInput({
        caller: { kind: "operator" },
        [dispatchContext]: {
          read: () => ({ systemPrompt: "base", userMessage: "question" }),
          sourcePassages: () => {
            if (!countCalls.length) return { section: "previous", confirm: measured };
            if (mode === "omitted") return;
            if (countCalls.length === 1) return { section: "replacement", confirm: measured };
            return { section: late ? "late" : "replacement", confirm: generated };
          },
        },
      });
      for await (const event of backend.runTurn(input, controller.signal)) {
        if (event.type === "agent.text.delta") {
          expect(generated).not.toHaveBeenCalled();
          if (mode === "canceled") controller.abort();
        }
      }
      expect(countCalls).toHaveLength(2);
      expect(countCalls[0]?.system).toMatchObject([{ text: "base\n\nprevious" }]);
      expect(countCalls[1]?.system).toMatchObject([
        { text: mode === "omitted" ? "base" : "base\n\nreplacement" },
      ]);
      expect(calls).toHaveLength(mode === "over limit" ? 0 : 1);
      if (calls.length)
        expect(calls[0]?.system).toMatchObject([
          {
            text: mode === "omitted" || late ? "base" : "base\n\nreplacement",
          },
        ]);
      expect(JSON.stringify([calls, countCalls])).not.toMatch(
        /confirm|sourcePassages|dispatchContext/,
      );
      expect(measured).not.toHaveBeenCalled();
      expect(generated).toHaveBeenCalledTimes(mode === "replaced" ? 1 : 0);
    },
  );

  it.each([true, false])(
    "confirms structured data only on a complete continuation (complete=%s)",
    async (complete) => {
      const continuation = textOnlyStream(["done"]);
      if (!complete) continuation.pop();
      const { client } = stubClient([toolUseStream("read", { query: "index" }), continuation]);
      const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
      const delivered = vi.fn();
      const tool = fakeToolHandle("read", (_, ctx) => {
        const data = { items: [] };
        if (ctx.structuredReadDelivery) ctx.structuredReadDelivery.stage(data, delivered);
        else delivered();
        return { kind: "structured", resultType: "read", data };
      });
      const results = [];
      for await (const event of backend.runTurn(
        baseInput({ caller: { kind: "operator" }, tools: [tool] }),
      )) {
        if (event.type === "agent.tool.result") results.push(delivered.mock.calls.length);
      }
      expect(results).toEqual([0]);
      expect(delivered).toHaveBeenCalledTimes(complete ? 1 : 0);
    },
  );

  it.each(["complete", "message", "block", "tool"])(
    "requires a complete continuation after the first confirmed passage (%s)",
    async (ending) => {
      const continuation =
        ending === "tool" ? toolUseStream("check", { query: "again" }) : textOnlyStream(["done"]);
      if (ending === "message" || ending === "tool") continuation.pop();
      const { client } = stubClient([
        toolUseStream("check", { query: "fixture" }),
        continuation.filter((e) => ending !== "block" || e.type !== "content_block_stop"),
      ]);
      const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
      const order: string[] = [];
      const tool = fakeToolHandle("check", (_, ctx) => {
        order.push("tool");
        ctx.deliverDocumentRead!("document", () => order.push("explicit"));
        return {
          kind: "document",
          ref: { documentId: "document", sourceId: "studio", sourceType: "fixture" },
          document: { id: "document", content: "complete document" },
        };
      });
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            caller: { kind: "operator" },
            tools: [tool],
            [dispatchContext]: {
              read: () => ({ systemPrompt: "base", userMessage: "question" }),
              sourcePassages: () => ({ section: "passage", confirm: () => order.push("passage") }),
            },
          }),
        ),
      );
      expect(order).toEqual(
        ending === "complete" ? ["passage", "tool", "explicit"] : ["passage", "tool"],
      );
      expect(events.at(-1)?.payload).toMatchObject(
        ending === "complete"
          ? { stopReason: "end_turn" }
          : { stopReason: "error", failure: { code: "anthropic_stream_error" } },
      );
    },
  );

  it.each([false, true])(
    "revalidates only the original overview across a count wait (restored after count=%s)",
    async (restored) => {
      const { client, countCalls, calls } = stubClient([textOnlyStream(["ok"])], [40, 60]);
      const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
      let visible = false;
      const versions: number[] = [];
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              refresh: async () => {
                await Promise.resolve();
                versions.push(countCalls.length);
                visible = !restored || countCalls.length > 0;
              },
              read: () => ({
                systemPrompt: visible ? "original overview" : "bare",
                userMessage: "question",
              }),
            },
          }),
        ),
      );
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
      expect(versions).toContain(0);
      expect(versions).toContain(1);
      expect(countCalls).toHaveLength(restored ? 2 : 1);
      expect(countCalls.at(-1)?.system).toEqual(calls[0]?.system);
      expect(calls[0]?.system).toMatchObject([{ text: "original overview" }]);
    },
  );

  it("prevents SDK retries of private request bodies without changing ordinary retries", async () => {
    const { client } = stubClient([textOnlyStream(["ok"]), textOnlyStream(["ok"])], [30, 30]);
    const count = vi.spyOn(client.messages, "countTokens");
    const create = vi.spyOn(client.messages, "create");
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const context = {
      read: () => ({ systemPrompt: "current", userMessage: "current question" }),
      guardStart: () => () => true,
    };
    await Array.fromAsync(backend.runTurn(baseInput({ [dispatchContext]: context })));
    await Array.fromAsync(backend.runTurn(baseInput()));
    for (const calls of [count.mock.calls, create.mock.calls]) {
      expect(calls).toHaveLength(2);
      expect(calls[0]![1]).toStrictEqual({ signal: undefined, maxRetries: 0 });
      expect(calls[1]![1]).not.toHaveProperty("maxRetries");
      expect(Object.getOwnPropertySymbols(calls[0]![0])).toEqual([]);
    }
  });

  describe("SDK transport", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    function endpoint(url: string | URL | Request) {
      return (url instanceof Request ? url.url : String(url)).endsWith("/count_tokens")
        ? "count"
        : "generate";
    }

    // Exercise SDK serialization, asynchronous request preparation and SSE parsing.
    // Only the final fetch is replaced. Never capture authentication headers.
    function scriptedSdk(scripts: RawMessageStreamEvent[][], redirect = false) {
      const sent: { endpoint: string; redirect: RequestInit["redirect"]; body: string }[] = [];
      vi.stubEnv("ANTHROPIC_BASE_URL", "https://example.invalid");
      vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", undefined);
      vi.stubEnv("ANTHROPIC_LOG", "off");
      vi.stubGlobal("fetch", async (url: URL | string | Request, init?: RequestInit) => {
        const method = endpoint(url);
        sent.push({ endpoint: method, redirect: init?.redirect, body: String(init?.body) });
        // Fetch in error mode rejects before replaying a 307/308 body.
        if (redirect && init?.redirect === "error") throw new TypeError("redirect rejected");
        if (method === "count") return Response.json({ input_tokens: 30 });
        const events = scripts.shift();
        if (!events) throw new Error("script exhausted");
        return new Response(
          events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      });
      const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test" });
      return { backend, sent };
    }

    it.each([
      { stage: "count", plan: ["count"] },
      { stage: "recount", plan: ["count", "count"] },
      { stage: "generation", plan: ["count", "generate"] },
      { stage: "tool count", plan: ["count", "generate", "count"] },
      { stage: "tool continuation", plan: ["count", "generate", "count", "generate"] },
    ])("stops a revoked $stage after serialization and before fetch", async ({ stage, plan }) => {
      const { backend, sent } = scriptedSdk([
        toolUseStream("read", { query: "fixture" }),
        textOnlyStream(["done"]),
      ]);
      const { default: Anthropic } = await import("@anthropic-ai/sdk");
      const build = Anthropic.prototype.buildRequest;
      let revision = 0;
      let withheld = "";
      const built: string[] = [];
      vi.spyOn(Anthropic.prototype, "buildRequest").mockImplementation(async function (
        this: InstanceType<typeof Anthropic>,
        ...args
      ) {
        const result = await build.call(this, ...args);
        // Revoke exactly once. A fallback generation after a denied count
        // would acquire a new stamp and be visible on the wire.
        built.push(endpoint(result.url));
        if (built.length === plan.length) {
          withheld = String(result.req.body);
          revision++;
        }
        return result;
      });
      const confirm = vi.fn();
      const delivered = vi.fn();
      const tool = fakeToolHandle("read", (_, ctx) => {
        ctx.deliverDocumentRead!("document", delivered);
        return {
          kind: "document",
          ref: { documentId: "document", sourceId: "studio", sourceType: "fixture" },
          document: { id: "document", content: "original text" },
        };
      });
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            caller: { kind: "operator" },
            tools: [tool],
            [dispatchContext]: {
              guardStart() {
                const admitted = revision;
                return () => revision === admitted;
              },
              read: () => ({
                systemPrompt: stage === "recount" && sent.length ? "updated" : "initial",
                userMessage: "question",
              }),
              sourcePassages: () => ({ section: "private passage", confirm }),
            },
          }),
        ),
      );
      expect(built).toEqual(plan);
      expect(withheld).toContain("private passage");
      if (stage === "recount") expect(withheld).toContain("updated");
      if (stage.startsWith("tool")) expect(withheld).toContain("original text");
      expect(sent.map((request) => request.endpoint)).toEqual(plan.slice(0, -1));
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
      expect(JSON.stringify(events)).not.toContain("private passage");
      expect(confirm).toHaveBeenCalledTimes(stage.startsWith("tool") ? 1 : 0);
      expect(delivered).not.toHaveBeenCalled();
    });

    it("isolates simultaneous permissions on one backend and preserves ordinary fetch", async () => {
      const { backend, sent } = scriptedSdk([textOnlyStream(["first"]), textOnlyStream(["ok"])]);
      await Array.fromAsync(backend.runTurn(baseInput()));
      expect(sent.map((call) => call.redirect)).toEqual([undefined, undefined]);
      sent.length = 0;
      const timeline: string[] = [];
      const run = (name: string, allowed: boolean) =>
        Array.fromAsync(
          backend.runTurn(
            baseInput({
              sessionId: name,
              [dispatchContext]: {
                read: () => ({ systemPrompt: name, userMessage: "question" }),
                guardStart() {
                  timeline.push(name);
                  return () => {
                    timeline.push("checked");
                    return allowed;
                  };
                },
              },
            }),
          ),
        );
      const [withheld, delivered] = await Promise.all([
        run("withdrawn", false),
        run("valid", true),
      ]);
      expect(timeline.slice(0, 2)).toEqual(["withdrawn", "valid"]);
      expect(withheld.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
      expect(delivered.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
      expect(sent.map((call) => call.endpoint)).toEqual(["count", "generate"]);
      for (const call of sent) {
        expect(call.body).toContain("valid");
        expect(call.body).not.toMatch(/withdrawn|dispatchContext|guardStart/);
        expect(call.redirect).toBe("error");
      }
    });

    it("binds fresh permission for a changed recount and the eventual generation", async () => {
      const { backend, sent } = scriptedSdk([textOnlyStream(["ok"])]);
      const observed: number[] = [];
      let updated = false;
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              refresh: async () => {
                updated = sent.length > 0;
              },
              guardStart() {
                const start = sent.length;
                return Object.assign(() => start === sent.length, {
                  onDispatch: () => observed.push(start),
                });
              },
              read: () => ({
                systemPrompt: updated ? "updated" : "initial",
                userMessage: "hi",
              }),
            },
          }),
        ),
      );
      expect(sent.map((call) => call.endpoint)).toEqual(["count", "count", "generate"]);
      expect(observed).toEqual([2]);
      expect(sent.map((call) => call.body.includes("updated"))).toEqual([false, true, true]);
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
    });

    it.each(["before count", "after count", "after failed count"] as const)(
      "cancels without retrying or disclosing a failed host refresh %s",
      async (phase) => {
        const { backend, sent } = scriptedSdk(
          [textOnlyStream(["unexpected"])],
          phase === "after failed count",
        );
        const refresh = vi.fn(async () => {
          if (phase === "before count" || sent.length) throw new Error("private supporting record");
        });
        const events = await Array.fromAsync(
          backend.runTurn(
            baseInput({
              [dispatchContext]: {
                refresh,
                read: () => ({ systemPrompt: "context", userMessage: "question" }),
                guardStart: () => () => true,
              },
            }),
          ),
        );
        expect(sent.map((call) => call.endpoint)).toEqual(
          phase === "before count" ? [] : ["count"],
        );
        expect(refresh).toHaveBeenCalledTimes(phase === "before count" ? 1 : 2);
        expect(events.map((event) => event.type)).toEqual([
          "agent.message.start",
          "agent.message.end",
        ]);
        expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
        expect(JSON.stringify(events)).not.toContain("private supporting record");
      },
    );

    it.each(["snapshot", "read", "revocation", "check"])(
      "fails closed at the injected boundary on a permission failure during %s",
      async (phase) => {
        const { client, calls, countCalls } = stubClient([textOnlyStream(["unexpected"])], [30]);
        const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
        let revision = 0;
        const events = await Array.fromAsync(
          backend.runTurn(
            baseInput({
              [dispatchContext]: {
                guardStart() {
                  if (phase === "snapshot") throw new Error("private detail");
                  const admitted = revision;
                  return () => {
                    if (phase === "check") throw new Error("private detail");
                    return admitted === revision;
                  };
                },
                read() {
                  if (phase === "read") throw new Error("private detail");
                  if (phase === "revocation") revision++;
                  return { systemPrompt: "private detail", userMessage: "hi" };
                },
              },
            }),
          ),
        );
        expect(countCalls).toHaveLength(0);
        expect(calls).toHaveLength(0);
        expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
        expect(JSON.stringify(events)).not.toContain("private detail");
      },
    );

    it("rejects redirects for both count and generation, including after count failure", async () => {
      const { backend, sent } = scriptedSdk([textOnlyStream(["unexpected"])], true);
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              read: () => ({ systemPrompt: "private label", userMessage: "question" }),
              guardStart: () => () => true,
            },
          }),
        ),
      );
      expect(sent).toMatchObject([
        { endpoint: "count", redirect: "error" },
        { endpoint: "generate", redirect: "error" },
      ]);
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: "error" });
      expect(JSON.stringify(events)).not.toContain("private label");
    });
  });

  it.each(["system", "note", "still large", "moving"] as const)(
    "checks an over-limit count against the prompt that would actually be sent (%s)",
    async (change) => {
      const tooLarge = change === "still large";
      const { client, countCalls, calls } = stubClient(tooLarge ? [] : [textOnlyStream(["ok"])], [
        5001,
        tooLarge || change === "moving" ? 5001 : 40,
      ]);
      const backend = new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        client,
        modelLimits: { maxInputTokens: 5000 },
        contextSafetyMarginTokens: 0,
      });
      const events = await Array.fromAsync(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              read: () => ({
                systemPrompt:
                  change === "moving"
                    ? `revision ${countCalls.length}`
                    : change !== "note" && !countCalls.length
                      ? "withdrawn"
                      : "current",
                userMessage:
                  change === "note" && !countCalls.length ? "question with hint" : "question",
              }),
            },
          }),
        ),
      );
      expect(countCalls).toHaveLength(2);
      expect(countCalls[1]).toMatchObject({
        system: [{ text: change === "moving" ? "revision 1" : "current" }],
        messages: [{ content: [{ text: "question" }] }],
      });
      expect(calls).toHaveLength(tooLarge ? 0 : 1);
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: tooLarge ? "error" : "end_turn" });
      if (!tooLarge)
        expect(calls[0]).toMatchObject({
          system: [{ text: change === "moving" ? "revision 2" : "current" }],
          messages: [{ content: [{ text: "question" }] }],
        });
    },
  );

  it("withdraws optional context between counting tokens and issuing the model request", async () => {
    const { client, countCalls, calls } = stubClient([textOnlyStream(["ok"])], [30]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events = await Array.fromAsync(
      backend.runTurn(
        baseInput({
          userMessage: "queued",
          systemPrompt: "queued",
          [dispatchContext]: {
            read: () =>
              countCalls.length
                ? { systemPrompt: "safe", userMessage: "question" }
                : { systemPrompt: "fresh", userMessage: "question with hint" },
          },
        }),
      ),
    );
    expect(events.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
    expect(countCalls[0]).toMatchObject({
      system: [{ text: "fresh" }],
      messages: [{ content: [{ text: "question with hint" }] }],
    });
    expect(calls[0]).toMatchObject({
      system: [{ text: "safe" }],
      messages: [{ content: [{ text: "question", cache_control: { type: "ephemeral" } }] }],
    });
    expect(JSON.stringify(calls)).not.toMatch(/queued|dispatchContext|hint/);
  });
  it("commits only delivered reads in tool and item order, even when the last call finishes first", async () => {
    const delivered: string[] = [];
    const doc = (id: string) => ({
      kind: "document" as const,
      ref: { documentId: id, sourceId: "studio", sourceType: "fixture" },
      document: { id, content: "Patterns" },
    });
    const batch: ToolHandle = {
      name: "batch",
      description: "Read samples",
      schema: z.object({}),
      async invoke(_, ctx) {
        await Promise.resolve();
        for (const index of [5, 4, 3, 2, 1, 0]) {
          const commit = () => delivered.push("batch" + index);
          if (ctx.deliverDocumentRead) ctx.deliverDocumentRead("cloth", commit, index);
          else commit();
        }
        return {
          kind: "document.batch",
          items: [
            doc("cloth"),
            { kind: "error", code: "omitted", message: "Trimmed" },
            doc("cloth"),
            doc("wood"),
            { ...doc("cloth"), document: doc("wood").document },
          ],
        };
      },
    };
    const single = fakeToolHandle("single", (_, ctx) => {
      const commit = () => delivered.push("single");
      if (ctx.deliverDocumentRead) ctx.deliverDocumentRead("card", commit);
      else commit();
      return doc("card");
    });
    const first = toolUseStream("batch", {});
    first.splice(-2, 0, ...toolUseStream("single", {}, 1).slice(1, -2));
    const { client } = stubClient([first, textOnlyStream(["Ready."])]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    for await (const event of backend.runTurn(baseInput({ tools: [batch, single] }))) {
      if (event.type === "agent.tool.result") expect(delivered).toEqual([]);
    }
    expect(delivered).toEqual(["batch0", "batch2", "single"]);
  });

  it.each([1, 2])(
    "rejects a truncated citation continuation missing %i terminal events",
    async (missing) => {
      const citation = { documentId: "d", quote: "opening at dawn" };
      const { client } = stubClient([
        toolUseStream("search", {}),
        toolUseStream("annotate_many", {
          annotations: [citation],
          finalAnswer: "Unsent answer.",
        }).slice(0, -missing),
      ]);
      const hit: ToolResult = { kind: "search.results", query: "day", durationMs: 1, results: [] };
      const tool: ToolHandle = {
        ...fakeToolHandle("annotate_many", () => hit),
        canFinishWithCitations: () => true,
      };
      const invoke = vi.spyOn(tool, "invoke");
      const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
      const events: AgentEvent[] = [];
      for await (const e of backend.runTurn(
        baseInput({
          tools: [fakeToolHandle("search", () => hit), tool],
          caller: { kind: "operator" },
        }),
      ))
        events.push(e);
      expect(invoke).not.toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({
        type: "agent.message.end",
        payload: { stopReason: "error" },
      });
      expect(JSON.stringify(events)).not.toContain("Unsent answer.");
    },
  );
  it("can deliver a single verified batch and its answer without a second provider call", async () => {
    const citation = { documentId: "d", quote: "opens at dawn" };
    const { client, calls } = stubClient([
      toolUseStream("annotate_many", { annotations: [citation], finalAnswer: "At dawn." }),
    ]);
    const tool: ToolHandle = {
      ...fakeToolHandle("annotate_many", (args) => {
        expect(args).toEqual({ annotations: [citation] });
        return {
          kind: "annotate.batch",
          items: [
            {
              kind: "annotate.recorded",
              ...citation,
              ref: { documentId: "d", sourceId: "files:a", sourceType: "files" },
            },
          ],
        };
      }),
      canFinishWithCitations: () => true,
    };
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(
      baseInput({ tools: [tool], caller: { kind: "operator" } }),
    ))
      events.push(e);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tools?.[0]).toMatchObject({
      input_schema: { properties: { finalAnswer: { type: "string" } } },
    });
    expect(events.slice(-3)).toMatchObject([
      { type: "agent.tool.result" },
      { type: "agent.text.delta", payload: { delta: "At dawn." } },
      { type: "agent.message.end", payload: { stopReason: "end_turn" } },
    ]);
    expect(JSON.stringify(events.slice(0, -2))).not.toContain("At dawn.");
  });
  it("drops hostile provider metadata from the log line instead of truncating it", () => {
    const metadata = anthropicErrorMetadata({
      status: 400,
      type: `invalid\nrequest ${"x".repeat(200)}`,
      requestID: `req\r\n${"y".repeat(200)}`,
    });

    expect(metadata).not.toMatch(/[\r\n]/);
    // Truncating would have kept the first 120 characters of whatever the
    // provider echoed. A field that is prose, or merely too long to be an
    // identifier, is not a field worth reporting at all.
    expect(metadata).toBe("status=400 type=none requestId=none");
  });

  it("keeps well-formed provider metadata on the failure and the log line", () => {
    const err = { status: 429, type: "rate_limit_error", requestID: "req_01ABC" };
    expect(anthropicErrorMetadata(err)).toBe(
      "status=429 type=rate_limit_error requestId=req_01ABC",
    );
    expect(anthropicProviderFailure(err)).toEqual({
      status: 429,
      type: "rate_limit_error",
      requestId: "req_01ABC",
    });
    expect(anthropicFailureMessage(err)).toContain("rate-limited");
    expect(anthropicFailureMessage(err)).toContain("HTTP 429");
  });

  it("translates a text-only stream into agent.text.delta + agent.message.end", async () => {
    const { client, calls } = stubClient([textOnlyStream(["Hello, ", "world."])]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput())) events.push(e);

    expect(events.map((e) => e.type)).toEqual([
      "agent.message.start",
      "agent.text.delta",
      "agent.text.delta",
      "agent.usage.update",
      "agent.message.end",
    ]);
    const live = events.find((e) => e.type === "agent.usage.update");
    if (live?.type !== "agent.usage.update") throw new Error("expected live usage");
    // The request's full input, as the window sees it, rides beside the spend.
    // The request's output is counted too, so a cancelled turn keeps its spend.
    expect(live.payload.usage).toMatchObject({ inputTokens: 50, outputTokens: 20 });
    expect(live.payload.context).toMatchObject({
      inputTokens: 50,
      peakInputTokens: 50,
      measurement: "provider_reported",
      requestIteration: 1,
    });
    const end = events[events.length - 1]!;
    if (end.type !== "agent.message.end") throw new Error("expected end");
    expect(end.payload.stopReason).toBe("end_turn");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe("claude-test");
    expect(calls[0]!.system).toBeDefined();
  });

  it("reports the request's cache reads to the llmProbe beside its fresh input", async () => {
    const stream = textOnlyStream(["ok"]);
    const start = stream[0];
    if (start?.type !== "message_start") throw new Error("expected message_start");
    start.message.usage.cache_read_input_tokens = 22_000;
    const { client } = stubClient([stream]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const timings: LlmRequestTiming[] = [];
    for await (const _ of backend.runTurn(
      baseInput({ llmProbe: (timing) => timings.push(timing) }),
    )) {
      // drain
    }
    expect(timings).toHaveLength(1);
    expect(timings[0]).toMatchObject({
      inputTokens: 50,
      cacheReadTokens: 22_000,
      outputTokens: 20,
    });
  });

  it("runs the tool-use loop, invokes the handle, and feeds the result back", async () => {
    const toolResult: ToolResult = {
      kind: "search.results",
      query: "Quentin",
      durationMs: 11,
      results: [{ documentId: "d1", sourceType: "gmail", sourceId: "gmail:me", title: "hi" }],
    };
    let invokedWith: unknown;
    const tool = fakeToolHandle("search_documents", (args) => {
      invokedWith = args;
      return toolResult;
    });
    const { client, calls } = stubClient([
      toolUseStream("search_documents", { query: "Quentin" }),
      textOnlyStream(["I found one email from Quentin."]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);

    expect(events.map((e) => e.type)).toEqual([
      "agent.message.start",
      "agent.tool.input_start",
      "agent.tool.start",
      "agent.usage.update",
      "agent.tool.result",
      "agent.text.delta",
      "agent.usage.update",
      "agent.message.end",
    ]);
    expect(invokedWith).toEqual({ query: "Quentin" });
    expect(calls).toHaveLength(2);
    // Second call's messages should include the tool_use + tool_result pair.
    const secondCallMessages = calls[1]!.messages;
    expect(secondCallMessages.length).toBeGreaterThan(1);
    const lastUser = secondCallMessages[secondCallMessages.length - 1]!;
    expect(lastUser.role).toBe("user");
  });

  it("streams batch child progress before its durable tool result", async () => {
    const tool = fakeToolHandle("search_many", (_args, context) => {
      context.onChildStart?.({ index: 0, tool: "search_documents", argsSummary: "budget" });
      context.onChildResult?.({
        index: 0,
        result: { kind: "search.results", query: "budget", durationMs: 1, results: [] },
      });
      return { kind: "search.batch", items: [] };
    });
    const { client } = stubClient([
      toolUseStream("search_many", { query: "budget" }),
      textOnlyStream(["Done."]),
    ]);

    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput({ tools: [tool] }))) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "agent.tool.child.start",
        "agent.tool.child.result",
        "agent.tool.result",
      ]),
    );
    expect(events.findIndex((event) => event.type === "agent.tool.child.start")).toBeLessThan(
      events.findIndex((event) => event.type === "agent.tool.result"),
    );
    expect(events.findIndex((event) => event.type === "agent.tool.child.result")).toBeLessThan(
      events.findIndex((event) => event.type === "agent.tool.result"),
    );
  });

  it("shows the model each instant's local time in the turn's zone", async () => {
    const result: ToolResult = {
      kind: "structured",
      resultType: "document",
      data: { content: "**When:** 2026-10-18T17:28:00Z" },
    } as ToolResult;
    const tool = fakeToolHandle("fetch_document", () => result);
    const { client, calls } = stubClient([
      toolUseStream("fetch_document", { documentId: "cal-1" }),
      textOnlyStream(["18:28."]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const event of backend.runTurn(
      baseInput({ tools: [tool], timeZone: "Europe/London" }),
    )) {
      events.push(event);
    }

    const lastUser = calls[1]!.messages.at(-1);
    const block = Array.isArray(lastUser?.content) ? lastUser.content[0] : undefined;
    expect(String(block && "content" in block ? block.content : "")).toContain(
      "2026-10-18T17:28:00Z (18:28 Sun 18 Oct, Europe/London)",
    );
    // The durable result clients and history read stays as stored.
    const durable = events.find((event) => event.type === "agent.tool.result");
    expect(durable?.payload).toMatchObject({ result });

    const restored = convertHistoryToAnthropic(
      [{ role: "user", parts: [{ kind: "tool_result", toolCallId: "tc", result }] }],
      { timeZone: "Asia/Tokyo" },
    );
    const restoredBlock = (restored[0]!.content as Array<{ content?: unknown }>)[0]!;
    expect(String(restoredBlock.content)).toContain("(02:28 Mon 19 Oct, Asia/Tokyo)");
  });

  it("marks a batch containing a child error as an error for the model", async () => {
    const tool = fakeToolHandle("annotate_many", () => ({
      kind: "annotate.batch",
      items: [
        {
          kind: "error",
          code: "document_not_found",
          message: "Resolve the canonical document id and retry.",
        },
      ],
    }));
    const { client, calls } = stubClient([
      toolUseStream("annotate_many", { query: "cite the project plan" }),
      textOnlyStream(["I corrected the citation."]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    for await (const _event of backend.runTurn(baseInput({ tools: [tool] }))) {
      // Consume the full turn so the second provider request is captured.
    }

    const lastUser = calls[1]!.messages.at(-1);
    expect(lastUser?.role).toBe("user");
    const resultBlock = Array.isArray(lastUser?.content) ? lastUser.content[0] : undefined;
    expect(resultBlock).toMatchObject({
      type: "tool_result",
      is_error: true,
    });
    expect(JSON.parse(String("content" in (resultBlock ?? {}) ? resultBlock.content : ""))).toEqual(
      {
        kind: "annotate.batch",
        items: [
          {
            kind: "error",
            code: "document_not_found",
            message: "Resolve the canonical document id and retry.",
          },
        ],
      },
    );
  });

  it("emits an error tool-result when the model calls an unknown tool", async () => {
    const { client } = stubClient([
      toolUseStream("never_registered", { query: "x" }),
      textOnlyStream(["sorry, that failed"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput())) events.push(e);

    const toolResultEvt = events.find((e) => e.type === "agent.tool.result");
    expect(toolResultEvt).toBeDefined();
    if (toolResultEvt && toolResultEvt.type === "agent.tool.result") {
      expect(toolResultEvt.payload.result.kind).toBe("error");
      if (toolResultEvt.payload.result.kind === "error") {
        expect(toolResultEvt.payload.result.code).toBe("unknown_tool");
      }
    }
  });

  // Like toolUseStream, but carries `rawArgs` verbatim as the accumulated
  // input JSON (lets a test stream malformed or empty arguments).
  function rawArgsToolUseStream(toolName: string, rawArgs: string): RawMessageStreamEvent[] {
    return toolUseStream(toolName, {}).map((event) =>
      event.type === "content_block_delta"
        ? ({
            ...event,
            delta: { type: "input_json_delta", partial_json: rawArgs },
          } as RawMessageStreamEvent)
        : event,
    );
  }

  it("returns tool_args_unparseable instead of invoking when arguments are malformed", async () => {
    const truncated = '{"query":"unfini';
    let invoked = false;
    const tool = fakeToolHandle("search_documents", () => {
      invoked = true;
      return { kind: "search.results", query: "x", durationMs: 0, results: [] };
    });
    const { client, calls } = stubClient([
      rawArgsToolUseStream("search_documents", truncated),
      textOnlyStream(["understood"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);

    expect(invoked).toBe(false);
    const start = events.find((e) => e.type === "agent.tool.start");
    if (start?.type !== "agent.tool.start") throw new Error("expected tool.start");
    expect(start.payload.args).toEqual({});
    const resultEvt = events.find((e) => e.type === "agent.tool.result");
    if (resultEvt?.type !== "agent.tool.result") throw new Error("expected tool.result");
    const result = resultEvt.payload.result;
    if (result.kind !== "error") throw new Error("expected error result");
    expect(result.code).toBe("tool_args_unparseable");
    expect(result.message).toContain(truncated);

    // The wire replay stays valid: the tool_use block carries `{}` input and
    // the fabricated error goes back as an is_error tool_result.
    const secondCallMessages = calls[1]!.messages;
    const assistantMsg = secondCallMessages.find((m) => m.role === "assistant");
    const toolUseBlock = Array.isArray(assistantMsg?.content)
      ? assistantMsg.content.find((block) => typeof block === "object" && block.type === "tool_use")
      : undefined;
    expect(toolUseBlock).toMatchObject({ type: "tool_use", input: {} });
    const lastUser = secondCallMessages.at(-1);
    const resultBlock = Array.isArray(lastUser?.content) ? lastUser.content[0] : undefined;
    expect(resultBlock).toMatchObject({ type: "tool_result", is_error: true });
    if (resultBlock && typeof resultBlock === "object" && "content" in resultBlock) {
      expect(String(resultBlock.content)).toContain("tool_args_unparseable");
    }
  });

  it("still invokes a no-argument tool when the accumulated input JSON is empty", async () => {
    let invokedWith: unknown = "never";
    const tool = fakeToolHandle("search_documents", (args) => {
      invokedWith = args;
      return { kind: "search.results", query: "", durationMs: 0, results: [] };
    });
    const { client } = stubClient([
      rawArgsToolUseStream("search_documents", ""),
      textOnlyStream(["ok"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });

    for await (const _ of backend.runTurn(baseInput({ tools: [tool] }))) {
      // Consume the full turn.
    }

    expect(invokedWith).toEqual({});
  });

  it("surfaces a create() rejection as agent.error + clean end", async () => {
    const client: AnthropicClientLike = {
      messages: {
        create() {
          throw new Error("rate_limited: try again in 30s");
        },
      },
    };
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput())) events.push(e);
    const types = events.map((e) => e.type);
    expect(types).toContain("agent.error");
    expect(types[types.length - 1]).toBe("agent.message.end");
    const err = events.find((e) => e.type === "agent.error");
    if (err && err.type === "agent.error") {
      expect(err.payload.code).toBe("anthropic_api_error");
      expect(err.payload.message).toBe("Anthropic API request failed.");
      expect(err.payload.message).not.toContain("rate_limited");
    }
  });

  it("classifies an abort while create() is pending as canceled", async () => {
    const controller = new AbortController();
    const client: AnthropicClientLike = {
      messages: {
        create(_params, opts) {
          return new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("The operation was aborted", "AbortError")),
              { once: true },
            );
          });
        },
      },
    };
    const events: AgentEvent[] = [];
    const collecting = (async () => {
      for await (const event of new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        client,
      }).runTurn(baseInput(), controller.signal)) {
        events.push(event);
      }
    })();
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await collecting;

    expect(events.some((event) => event.type === "agent.error")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it("classifies an abort while countTokens() is pending as canceled", async () => {
    const controller = new AbortController();
    let markCounting!: () => void;
    const counting = new Promise<void>((resolve) => {
      markCounting = resolve;
    });
    const client: AnthropicClientLike = {
      messages: {
        create() {
          throw new Error("create must not run after token-count cancellation");
        },
        countTokens(_params, opts) {
          markCounting();
          return new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("The operation was aborted", "AbortError")),
              { once: true },
            );
          });
        },
      },
    };
    const events: AgentEvent[] = [];
    const collecting = (async () => {
      for await (const event of new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        client,
      }).runTurn(baseInput(), controller.signal)) {
        events.push(event);
      }
    })();
    await counting;
    controller.abort();
    await collecting;

    expect(events.some((event) => event.type === "agent.error")).toBe(false);
    expect(events.map((event) => event.type)).toEqual(["agent.message.start", "agent.message.end"]);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it.each([
    ["under", 3_999, "end_turn", 1],
    ["equal", 4_000, "end_turn", 1],
    ["over", 4_001, "error", 0],
  ] as const)(
    "enforces the counted context boundary when the request is %s",
    async (_label, count, expectedStop, expectedCreates) => {
      const { client, calls, countCalls } = stubClient(
        expectedCreates === 0 ? [] : [textOnlyStream(["ok"])],
        [count],
      );
      const backend = new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        modelLimits: { contextWindowTokens: 5_000, maxOutputTokens: 1_000 },
        contextSafetyMarginTokens: 0,
        client,
      });

      const events: AgentEvent[] = [];
      for await (const event of backend.runTurn(baseInput())) events.push(event);

      expect(countCalls).toHaveLength(1);
      expect(calls).toHaveLength(expectedCreates);
      const end = events.at(-1);
      if (end?.type !== "agent.message.end") throw new Error("expected message end");
      expect(end.payload.stopReason).toBe(expectedStop);
      if (expectedStop === "error") {
        expect(end.payload.context).toMatchObject({
          inputTokens: count,
          peakInputTokens: count,
          measurement: "provider_count",
          contextWindowTokens: 5_000,
          limitSource: "provider",
        });
        expect(end.payload.failure).toMatchObject({
          code: "context_window_exceeded",
          retryable: false,
        });
      } else {
        expect(end.payload.context).toMatchObject({
          inputTokens: 50,
          peakInputTokens: count,
          measurement: "provider_reported",
          contextWindowTokens: 5_000,
          limitSource: "provider",
        });
      }
    },
  );

  it("does not subtract the output reserve from an Anthropic input-only ceiling", async () => {
    const { client, calls } = stubClient([textOnlyStream(["ok"])], [5_000]);
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      modelLimits: { maxInputTokens: 5_000, maxOutputTokens: 1_000 },
      contextSafetyMarginTokens: 0,
      client,
    });

    const events: AgentEvent[] = [];
    for await (const event of backend.runTurn(baseInput())) events.push(event);

    expect(calls).toHaveLength(1);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.stopReason).toBe("end_turn");
    expect(end.payload.context?.maxInputTokens).toBe(5_000);
    expect(end.payload.context?.contextWindowTokens).toBeUndefined();
  });

  it("publishes the input-only ceiling when Anthropic preflight rejects a request", async () => {
    const { client, calls } = stubClient([], [5_001]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      modelLimits: { maxInputTokens: 5_000, maxOutputTokens: 1_000 },
      contextSafetyMarginTokens: 0,
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }

    expect(calls).toHaveLength(0);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.context).toMatchObject({
      inputTokens: 5_001,
      peakInputTokens: 5_001,
      maxInputTokens: 5_000,
      measurement: "provider_count",
      limitSource: "provider",
    });
    expect(end.payload.context?.contextWindowTokens).toBeUndefined();
  });

  it("counts the complete tool-loop request and blocks growth before the second create", async () => {
    const { client, calls, countCalls } = stubClient(
      [toolUseStream("search_documents", { query: "x" })],
      [100, 4_901],
    );
    const tool = fakeToolHandle("search_documents", () => ({
      kind: "search.results",
      query: "x",
      durationMs: 0,
      results: [],
    }));
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      modelLimits: { contextWindowTokens: 5_000, maxOutputTokens: 100 },
      contextSafetyMarginTokens: 0,
      client,
    });

    const events: AgentEvent[] = [];
    for await (const event of backend.runTurn(baseInput({ tools: [tool] }))) events.push(event);

    expect(countCalls).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(countCalls[1]!.messages.at(-1)?.role).toBe("user");
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.context).toMatchObject({
      inputTokens: 4_901,
      peakInputTokens: 4_901,
      requestIteration: 2,
    });
  });

  it("falls through to the real request when token counting fails", async () => {
    const { client, calls } = stubClient(
      [textOnlyStream(["ok"])],
      [new Error("count endpoint unavailable")],
    );
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      modelLimits: { contextWindowTokens: 5_000 },
      client,
    });

    const events: AgentEvent[] = [];
    for await (const event of backend.runTurn(baseInput())) events.push(event);

    expect(calls).toHaveLength(1);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.stopReason).toBe("end_turn");
    expect(end.payload.context).toMatchObject({
      inputTokens: 50,
      peakInputTokens: 50,
      measurement: "provider_reported",
    });
  });

  it("classifies only a structured Anthropic context rejection as terminal context overflow", async () => {
    const rawMessage = "prompt is too long; private provider detail";
    const client: AnthropicClientLike = {
      messages: {
        create() {
          throw {
            status: 400,
            type: "invalid_request_error",
            error: { message: rawMessage },
            requestID: "req_test",
          };
        },
      },
    };
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }

    const error = events.find((event) => event.type === "agent.error");
    if (error?.type !== "agent.error") throw new Error("expected agent error");
    expect(error.payload.code).toBe("context_window_exceeded");
    expect(error.payload.message).not.toContain(rawMessage);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure).toMatchObject({
      code: "context_window_exceeded",
      retryable: false,
      backend: "anthropic",
      model: "claude-test",
    });
  });

  it("does not misclassify an unrelated invalid Anthropic request as context overflow", async () => {
    const client: AnthropicClientLike = {
      messages: {
        create() {
          throw {
            status: 400,
            type: "invalid_request_error",
            error: { message: "temperature must be between zero and one" },
          };
        },
      },
    };
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("anthropic_api_error");
  });

  it.each([
    [
      "You have reached your specified API usage limits. You will regain access on 2026-11-01 at 00:00 UTC.",
      "Anthropic refused the request: the account's API usage limit is reached.",
    ],
    [
      "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
      "Anthropic refused the request: the account's credit balance is too low.",
    ],
  ])("classifies an account-limit refusal as usage-limited: %s", async (upstream, expected) => {
    const client: AnthropicClientLike = {
      messages: {
        create() {
          throw {
            status: 400,
            type: "invalid_request_error",
            error: { message: upstream },
          };
        },
      },
    };
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }
    const err = events.find((e) => e.type === "agent.error");
    if (err?.type !== "agent.error") throw new Error("expected agent.error");
    expect(err.payload).toMatchObject({ code: "anthropic_usage_limited", message: expected });
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure).toMatchObject({
      code: "anthropic_usage_limited",
      message: expected,
      retryable: true,
      provider: { status: 400, type: "invalid_request_error" },
    });
    expect(end.payload.failure?.message).not.toContain("regain access");
  });

  it("preserves partial output when Anthropic reports model_context_window_exceeded", async () => {
    const { client } = stubClient([outputUsageStream([7], "model_context_window_exceeded")]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }

    expect(
      events
        .filter((event) => event.type === "agent.text.delta")
        .map((event) => (event as Extract<AgentEvent, { type: "agent.text.delta" }>).payload.delta)
        .join(""),
    ).toBe("partial");
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.usage.outputTokens).toBe(7);
  });

  it("ends the turn as an error when Anthropic reports schema_enforcement_failed", async () => {
    const { client } = stubClient([outputUsageStream([7], "schema_enforcement_failed")]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }

    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.stopReason).toBe("error");
  });

  it("uses the last cumulative Anthropic output usage value even when deltas repeat or decrease", async () => {
    const { client } = stubClient([outputUsageStream([20, 20, 15])]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.usage.outputTokens).toBe(15);
  });

  it("marks an Anthropic max_tokens stop as a non-retryable truncation failure", async () => {
    const { client } = stubClient([outputUsageStream([1_000], "max_tokens")]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      modelLimits: { maxOutputTokens: 1_000 },
      client,
    }).runTurn(baseInput())) {
      events.push(event);
    }
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.stopReason).toBe("max_tokens");
    expect(end.payload.failure).toMatchObject({
      code: "output_truncated",
      retryable: false,
    });
  });

  it("surfaces a mid-stream throw as agent.error + clean end", async () => {
    const client: AnthropicClientLike = {
      messages: {
        create() {
          // eslint-disable-next-line require-yield
          return (async function* (): AsyncGenerator<RawMessageStreamEvent> {
            throw new Error("connection reset");
          })();
        },
      },
    };
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput())) events.push(e);
    const err = events.find((e) => e.type === "agent.error");
    expect(err).toBeDefined();
    if (err && err.type === "agent.error") {
      expect(err.payload.code).toBe("anthropic_stream_error");
    }
  });

  it("classifies an abort-rejected response stream as canceled", async () => {
    const controller = new AbortController();
    const client: AnthropicClientLike = {
      messages: {
        create(_params, opts) {
          return (async function* (): AsyncGenerator<RawMessageStreamEvent> {
            yield textOnlyStream(["partial"])[0]!;
            await new Promise<void>((_resolve, reject) => {
              opts?.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("The operation was aborted", "AbortError")),
                { once: true },
              );
            });
          })();
        },
      },
    };
    const events: AgentEvent[] = [];
    const collecting = (async () => {
      for await (const event of new AnthropicBackend({
        apiKey: "test",
        model: "claude-test",
        client,
      }).runTurn(baseInput(), controller.signal)) {
        events.push(event);
      }
    })();
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await collecting;

    expect(events.some((event) => event.type === "agent.error")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it("uses the tool handle's own summarize() to render argsSummary", async () => {
    const tool: ToolHandle = {
      name: "search_documents",
      description: "mock search_documents",
      schema: z.object({ query: z.string() }),
      async invoke() {
        return { kind: "search.results", query: "x", durationMs: 0, results: [] };
      },
      summarize(args: unknown): string | undefined {
        if (!args || typeof args !== "object") return undefined;
        const a = args as Record<string, unknown>;
        const extras: string[] = [];
        if (typeof a.limit === "number") extras.push(`limit=${a.limit}`);
        return extras.length > 0 ? `${a.query} (${extras.join(", ")})` : String(a.query);
      },
    };
    const { client } = stubClient([
      toolUseStream("search_documents", { query: "Quentin", limit: 3 }),
      textOnlyStream(["done"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);
    const start = events.find((e) => e.type === "agent.tool.start");
    if (!start || start.type !== "agent.tool.start") throw new Error("no tool.start");
    expect(start.payload.argsSummary).toBe("Quentin (limit=3)");
  });

  it("falls back to a truncated JSON dump when the handle declines to summarize", async () => {
    const tool = fakeToolHandle("search_documents", () => ({
      kind: "search.results",
      query: "x",
      durationMs: 0,
      results: [],
    }));
    const { client } = stubClient([
      toolUseStream("search_documents", { query: "Quentin" }),
      textOnlyStream(["done"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);
    const start = events.find((e) => e.type === "agent.tool.start");
    if (!start || start.type !== "agent.tool.start") throw new Error("no tool.start");
    expect(start.payload.argsSummary).toBe('{"query":"Quentin"}');
  });

  it("places exactly one cache_control marker per request and shifts it across iterations", async () => {
    // Tests the history-prefix caching: the system prompt already carries
    // one cache_control marker; the messages array should carry exactly
    // one more (on the last block of the last message). Across the
    // multi-iteration tool-use loop the marker should advance, not
    // accumulate — Anthropic caps breakpoints at 4 per request and we
    // want budget for future features.
    const tool = fakeToolHandle("search_documents", () => ({
      kind: "search.results",
      query: "x",
      durationMs: 0,
      results: [],
    }));
    const { client, calls } = stubClient([
      toolUseStream("search_documents", { query: "x" }),
      textOnlyStream(["ok"]),
    ]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-test", client });
    for await (const _ of backend.runTurn(baseInput({ tools: [tool] }))) {
      /* drain */
    }
    expect(calls).toHaveLength(2);

    function countMarkers(messages: unknown): number {
      let n = 0;
      for (const m of messages as Array<{ content: unknown }>) {
        if (typeof m.content === "string") continue;
        for (const b of m.content as Array<{ cache_control?: unknown }>) {
          if (b?.cache_control) n++;
        }
      }
      return n;
    }

    expect(countMarkers(calls[0]!.messages)).toBe(1);
    expect(countMarkers(calls[1]!.messages)).toBe(1);

    // Marker on call 2 is on the tool_result (user-role) message, not on
    // the prior assistant block.
    const c2 = calls[1]!.messages as Array<{ role: string; content: unknown }>;
    const last = c2[c2.length - 1]!;
    expect(last.role).toBe("user");
    const lastBlocks = last.content as Array<{ cache_control?: unknown }>;
    expect(lastBlocks[lastBlocks.length - 1]!.cache_control).toEqual({ type: "ephemeral" });
  });

  it("hits the iteration cap when the model loops on tool_use", async () => {
    const looping = Array.from({ length: 5 }, () =>
      toolUseStream("search_documents", { query: "x" }),
    );
    const { client } = stubClient(looping);
    const tool = fakeToolHandle("search_documents", () => ({
      kind: "search.results",
      query: "x",
      durationMs: 0,
      results: [],
    }));
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
      maxToolIterations: 2,
    });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);

    const error = events.find((e) => e.type === "agent.error");
    expect(error).toBeDefined();
    if (error && error.type === "agent.error") {
      expect(error.payload.code).toBe("tool_iteration_cap");
    }
  });

  it("requests adaptive+summarized thinking on a model that supports it", async () => {
    const { client, calls } = stubClient([textOnlyStream(["ok"])]);
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-sonnet-4-6", client });

    for await (const _ of backend.runTurn(baseInput())) {
      // drain
    }

    expect(calls[0].thinking).toEqual({ type: "adaptive", display: "summarized" });
  });

  it("omits thinking on a model that does not support adaptive thinking", async () => {
    const { client, calls } = stubClient([textOnlyStream(["ok"])]);
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-haiku-4-5-20251001",
      client,
    });

    for await (const _ of backend.runTurn(baseInput())) {
      // drain
    }

    expect(calls[0].thinking).toBeUndefined();
  });

  it("prefers live Models API capability metadata over model-name detection", async () => {
    const enabled = stubClient([textOnlyStream(["ok"])]);
    const disabled = stubClient([textOnlyStream(["ok"])]);
    const enabledBackend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-future-model",
      adaptiveThinking: true,
      client: enabled.client,
    });
    const disabledBackend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-sonnet-5",
      adaptiveThinking: false,
      client: disabled.client,
    });

    for await (const _ of enabledBackend.runTurn(baseInput())) {
      // drain
    }
    for await (const _ of disabledBackend.runTurn(baseInput())) {
      // drain
    }

    expect(enabled.calls[0].thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    });
    expect(disabled.calls[0].thinking).toBeUndefined();
  });

  it("caps the requested output tokens to the model-advertised maximum", async () => {
    const { client, calls } = stubClient([textOnlyStream(["ok"])]);
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-specialized",
      maxTokens: 16_000,
      modelMaxTokens: 4_096,
      client,
    });

    for await (const _ of backend.runTurn(baseInput())) {
      // drain
    }

    expect(calls[0].maxTokens).toBe(4_096);
  });

  it("uses a conservative output limit until an unknown model is discovered", async () => {
    const { client, calls } = stubClient([textOnlyStream(["ok"])]);
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-account-specific",
      client,
    });

    for await (const _ of backend.runTurn(baseInput())) {
      // drain
    }

    expect(calls[0].maxTokens).toBe(4_096);
  });

  it("emits thinking deltas and replays the signed thinking block before the tool_use", async () => {
    // Turn 1: reason (thinking + signature) → call a tool. Turn 2: answer.
    const { client, calls } = stubClient([
      thinkingThenToolUseStream("weighing options", "sig-abc", "search_documents", { query: "x" }),
      textOnlyStream(["done"]),
    ]);
    const tool = fakeToolHandle("search_documents", () => ({ kind: "ok", data: { hits: [] } }));
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-sonnet-4-6", client });

    const events: AgentEvent[] = [];
    for await (const e of backend.runTurn(baseInput({ tools: [tool] }))) events.push(e);

    // The summarized reasoning streamed to the client.
    const thinkingDeltas = events.filter((e) => e.type === "agent.thinking.delta");
    expect(thinkingDeltas.length).toBe(1);

    // The follow-up request replays the assistant turn with the thinking block
    // (carrying its signature) positioned BEFORE the tool_use block — omitting
    // it would 400 the request under adaptive/interleaved thinking.
    const replayedAssistant = calls[1].messages.find((m) => m.role === "assistant");
    expect(replayedAssistant).toBeDefined();
    const content = replayedAssistant?.content;
    expect(Array.isArray(content)).toBe(true);
    if (Array.isArray(content)) {
      const kinds = content.map((b) => (typeof b === "object" && b && "type" in b ? b.type : ""));
      expect(kinds).toEqual(["thinking", "tool_use"]);
      const thinkingBlock = content[0] as { type: string; thinking: string; signature: string };
      expect(thinkingBlock.thinking).toBe("weighing options");
      expect(thinkingBlock.signature).toBe("sig-abc");
    }
  });

  it("replays a redacted_thinking block before the tool_use", async () => {
    const { client, calls } = stubClient([
      redactedThinkingThenToolUseStream("REDACTED_PAYLOAD", "search_documents", { query: "x" }),
      textOnlyStream(["done"]),
    ]);
    const tool = fakeToolHandle("search_documents", () => ({ kind: "ok", data: { hits: [] } }));
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-sonnet-4-6", client });

    for await (const _ of backend.runTurn(baseInput({ tools: [tool] }))) {
      // drain
    }

    const replayedAssistant = calls[1].messages.find((m) => m.role === "assistant");
    const content = replayedAssistant?.content;
    expect(Array.isArray(content)).toBe(true);
    if (Array.isArray(content)) {
      const kinds = content.map((b) => (typeof b === "object" && b && "type" in b ? b.type : ""));
      expect(kinds).toEqual(["redacted_thinking", "tool_use"]);
      const redacted = content[0] as { type: string; data: string };
      expect(redacted.data).toBe("REDACTED_PAYLOAD");
    }
  });

  it("retains each iteration's signed thinking across a multi-step tool loop", async () => {
    // Two consecutive reason→tool iterations (interleaved thinking) then an
    // answer. Each assistant turn must carry ITS OWN signed thinking block.
    const { client, calls } = stubClient([
      thinkingThenToolUseStream("first pass", "sig-1", "search_documents", { query: "a" }),
      thinkingThenToolUseStream("second pass", "sig-2", "search_documents", { query: "b" }),
      textOnlyStream(["answer"]),
    ]);
    const tool = fakeToolHandle("search_documents", () => ({ kind: "ok", data: { hits: [] } }));
    const backend = new AnthropicBackend({ apiKey: "test", model: "claude-sonnet-4-6", client });

    for await (const _ of backend.runTurn(baseInput({ tools: [tool] }))) {
      // drain
    }

    // The final request carries both prior assistant turns, each led by its own
    // signed thinking block in the right order.
    const assistants = calls[2].messages.filter((m) => m.role === "assistant");
    expect(assistants.length).toBe(2);
    const leadThinking = (m: (typeof assistants)[number]) => {
      const c = m.content;
      if (!Array.isArray(c)) return undefined;
      return c[0] as { type: string; thinking: string; signature: string };
    };
    expect(leadThinking(assistants[0])).toMatchObject({
      type: "thinking",
      thinking: "first pass",
      signature: "sig-1",
    });
    expect(leadThinking(assistants[1])).toMatchObject({
      type: "thinking",
      thinking: "second pass",
      signature: "sig-2",
    });
  });
});

describe("supportsAdaptiveThinking", () => {
  it("accepts Claude 4.6+ Opus/Sonnet and the 5 family", () => {
    for (const m of [
      "claude-sonnet-4-6",
      "claude-opus-4-6",
      "claude-opus-4-7",
      "claude-opus-4-8",
      "claude-sonnet-5",
      "claude-fable-5",
      "claude-mythos-5",
    ]) {
      expect(supportsAdaptiveThinking(m)).toBe(true);
    }
  });

  it("rejects older tiers that would 400 on adaptive thinking", () => {
    for (const m of [
      "claude-haiku-4-5-20251001",
      "claude-sonnet-4-5",
      "claude-opus-4-5",
      "claude-opus-4-1",
      "claude-3-5-sonnet",
      "claude-test",
      "some-other-model",
    ]) {
      expect(supportsAdaptiveThinking(m)).toBe(false);
    }
  });
});

describe("iteration-cap pairs every tool_use with a tool_result in history", () => {
  it("session.runTurnLoop closes orphan tool_uses when backend hits the cap", async () => {
    // Drive the backend through the agent session so the session's
    // history reducer applies. After the cap fires, every tool_use in
    // the session's history must have a matching tool_result in the
    // next user message — convertHistoryToAnthropic on that history
    // must produce a valid Anthropic input shape.
    const { AgentSession } = await import("./session.js");
    const looping = Array.from({ length: 5 }, () =>
      toolUseStream("search_documents", { query: "x" }),
    );
    const { client } = stubClient(looping);
    const tool = fakeToolHandle("search_documents", () => ({
      kind: "search.results",
      query: "x",
      durationMs: 0,
      results: [],
    }));
    const backend = new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
      maxToolIterations: 2,
    });
    const session = new AgentSession({
      sessionId: "S",
      backend,
      tools: [tool],
      systemPrompt: "x",
      idGen: () => "M",
    });
    await session.send("go").completion;

    const history = session.historySnapshot();
    const toolUseIds = new Set<string>();
    const toolResultIds = new Set<string>();
    for (const msg of history) {
      for (const part of msg.parts) {
        if (part.kind === "tool_use") toolUseIds.add(part.toolCallId);
        if (part.kind === "tool_result") toolResultIds.add(part.toolCallId);
      }
    }
    for (const id of toolUseIds) {
      expect(toolResultIds.has(id)).toBe(true);
    }
    // The converter must emit messages that Anthropic would accept (no
    // empty-content assistant messages, no orphan tool_use blocks).
    const out = convertHistoryToAnthropic(history);
    for (const m of out) {
      const blocks = m.content as Array<{ type: string; id?: string }>;
      expect(blocks.length).toBeGreaterThan(0);
      if (m.role === "assistant") {
        for (const b of blocks) {
          if (b.type === "tool_use") {
            expect(toolResultIds.has(b.id!)).toBe(true);
          }
        }
      }
    }
  });
});

describe("convertHistoryToAnthropic", () => {
  it("drops a thinking-only assistant turn", () => {
    const out = convertHistoryToAnthropic([
      { role: "user", parts: [{ kind: "text", text: "hi" }] },
      { role: "assistant", parts: [{ kind: "thinking", text: "considering…" }] },
      { role: "user", parts: [{ kind: "text", text: "still there?" }] },
    ]);
    expect(out.map((m) => m.role)).toEqual(["user", "user"]);
  });

  it("round-trips an alternating text → tool_use → tool_result → text history", () => {
    const out = convertHistoryToAnthropic([
      { role: "user", parts: [{ kind: "text", text: "find x" }] },
      {
        role: "assistant",
        parts: [
          { kind: "text", text: "let me search" },
          { kind: "tool_use", toolCallId: "tc_1", tool: "search_documents", args: { query: "x" } },
        ],
      },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "tc_1",
            result: { kind: "search.results", query: "x", durationMs: 1, results: [] },
          },
        ],
      },
      { role: "assistant", parts: [{ kind: "text", text: "found nothing" }] },
    ]);
    expect(out).toHaveLength(4);
    expect(out[0]!.role).toBe("user");
    expect(out[1]!.role).toBe("assistant");
    const asst1 = out[1]!.content as Array<{ type: string }>;
    expect(asst1.map((b) => b.type)).toEqual(["text", "tool_use"]);
    const userToolResult = out[2]!.content as Array<{ type: string }>;
    expect(userToolResult[0]!.type).toBe("tool_result");
    const asst2 = out[3]!.content as Array<{ type: string }>;
    expect(asst2.map((b) => b.type)).toEqual(["text"]);
  });

  it("preserves batch child failures as an Anthropic error in restored history", () => {
    const out = convertHistoryToAnthropic([
      {
        role: "assistant",
        parts: [
          {
            kind: "tool_use",
            toolCallId: "tc_batch",
            tool: "annotate_many",
            args: { annotations: [{ documentId: "analytics-row-17" }] },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "tc_batch",
            result: {
              kind: "annotate.batch",
              items: [
                {
                  kind: "error",
                  code: "document_not_found",
                  message: "Resolve the canonical document id and retry.",
                },
              ],
            },
          },
        ],
      },
    ]);
    const user = out[1];
    expect(user?.role).toBe("user");
    const resultBlock = Array.isArray(user?.content) ? user.content[0] : undefined;
    expect(resultBlock).toMatchObject({ type: "tool_result", is_error: true });
  });

  it("preserves the order of parallel tool_use blocks at indices 0 and 1", () => {
    const out = convertHistoryToAnthropic([
      {
        role: "assistant",
        parts: [
          { kind: "tool_use", toolCallId: "tc_a", tool: "search_documents", args: { query: "a" } },
          {
            kind: "tool_use",
            toolCallId: "tc_b",
            tool: "fetch_document",
            args: { documentId: "d" },
          },
        ],
      },
    ]);
    expect(out).toHaveLength(1);
    const blocks = out[0]!.content as Array<{ type: string; id?: string; name?: string }>;
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.id).toBe("tc_a");
    expect(blocks[0]!.name).toBe("search_documents");
    expect(blocks[1]!.id).toBe("tc_b");
    expect(blocks[1]!.name).toBe("fetch_document");
  });

  it("does not introduce string-content assistant messages (block form preserved)", () => {
    // The canonical session shape never produces string-content; the
    // converter always emits the block-array form even for a single
    // text part, which keeps the downstream cache-marker pass happy.
    const out = convertHistoryToAnthropic([
      { role: "assistant", parts: [{ kind: "text", text: "hello" }] },
    ]);
    expect(out).toHaveLength(1);
    expect(Array.isArray(out[0]!.content)).toBe(true);
    const blocks = out[0]!.content as Array<{ type: string; text?: string }>;
    expect(blocks[0]!.type).toBe("text");
    expect(blocks[0]!.text).toBe("hello");
  });
});

describe("model context serialization", () => {
  it("projects historical tool evidence without mutating canonical history", () => {
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    const messages = convertHistoryToAnthropic([
      { role: "user", parts: [{ kind: "tool_result", toolCallId: "call-model", result }] },
    ]);
    const content = messages[0]!.content;
    expect(Array.isArray(content)).toBe(true);
    const block = (content as Array<{ type: string; content?: string }>).find(
      (item) => item.type === "tool_result",
    )!;
    expect(JSON.parse(block.content!).results[0].provenance).toEqual(
      result.results[0]!.provenance!.modelContext,
    );
    expect(JSON.stringify(result)).toBe(canonical);
  });
  it("projects live tool input to the model while retaining its canonical event", async () => {
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    const { client, calls } = stubClient([
      toolUseStream("search_documents", { query: "agreement" }),
      textOnlyStream(["Done."]),
    ]);
    const events: AgentEvent[] = [];
    for await (const event of new AnthropicBackend({
      apiKey: "test",
      model: "claude-test",
      client,
    }).runTurn(baseInput({ tools: [fakeToolHandle("search_documents", () => result)] })))
      events.push(event);
    const blocks = calls[1]!.messages.at(-1)!.content as Array<{ type: string; content?: string }>;
    const block = blocks.find((item) => item.type === "tool_result")!;
    expect(JSON.parse(block.content!).results[0].provenance).toEqual(
      result.results[0]!.provenance!.modelContext,
    );
    expect(events.find((event) => event.type === "agent.tool.result")?.payload.result).toEqual(
      result,
    );
    expect(JSON.stringify(result)).toBe(canonical);
  });
});
