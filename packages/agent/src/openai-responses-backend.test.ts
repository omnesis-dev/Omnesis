// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BACKGROUND_RATE_LIMIT_PATIENCE, type AgentEvent, type ToolResult } from "@omnesis/core";
import { searchModelContextResult } from "./test-fixtures/search-model-context.js";

import {
  OpenAIResponsesBackend,
  convertHistoryToResponsesInput,
  convertToolsToResponses,
} from "./openai-responses-backend.js";
import { dispatchContext } from "./backend.js";
import type { LlmRequestTiming, ToolContext, ToolHandle } from "./backend.js";

// ─── Helpers ────────────────────────────────────────────────────────────

function fakeToolHandle(
  name: string,
  fn: (args: unknown, context: ToolContext) => ToolResult,
): ToolHandle {
  return {
    name,
    description: `mock ${name}`,
    schema: z.object({ query: z.string() }),
    invoke: (args, context) => Promise.resolve(fn(args, context)),
  };
}

const baseInput = (overrides: Partial<Parameters<OpenAIResponsesBackend["runTurn"]>[0]> = {}) => ({
  sessionId: "S",
  messageId: "M",
  history: [],
  userMessage: "hi",
  tools: [],
  systemPrompt: "you are an agent",
  ...overrides,
});

/** Encode Responses `data:` SSE frames (the parser ignores the `event:` line). */
function responsesSSE(frames: Array<Record<string, unknown>>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const text = frames
    .map((f) => `event: ${f.type as string}\ndata: ${JSON.stringify(f)}\n\n`)
    .join("");
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(text));
      controller.close();
    },
  });
}

function sseResponse(frames: Array<Record<string, unknown>>, status = 200): Response {
  return new Response(responsesSSE(frames), {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function routedFetch(counts: Response[], responses: Response[]): ReturnType<typeof vi.fn> {
  let countIndex = 0;
  let responseIndex = 0;
  return vi.fn((input: string | URL | Request) => {
    const url = String(input);
    const response = url.endsWith("/responses/input_tokens")
      ? counts[countIndex++]
      : responses[responseIndex++];
    if (!response) throw new Error(`unexpected request to ${url}`);
    return Promise.resolve(response);
  });
}

async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const ev of it) out.push(ev);
  return out;
}

function textOf(events: AgentEvent[]): string {
  return events
    .filter((e) => e.type === "agent.text.delta")
    .map((e) => (e.payload as { delta: string }).delta)
    .join("");
}

let originalFetch: typeof globalThis.fetch;
beforeEach(() => {
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

// ─── Conversion ──────────────────────────────────────────────────────────

describe("convertHistoryToResponsesInput", () => {
  it("puts the system prompt in instructions and the user message last", () => {
    const { instructions, input } = convertHistoryToResponsesInput([], "hello", "be helpful");
    expect(instructions).toBe("be helpful");
    expect(input).toEqual([{ role: "user", content: "hello" }]);
  });

  it("maps tool_use → function_call and tool_result → function_call_output", () => {
    const result: ToolResult = { kind: "search.results", query: "x", durationMs: 1, results: [] };
    const { input } = convertHistoryToResponsesInput(
      [
        { role: "user", parts: [{ kind: "text", text: "find x" }] },
        {
          role: "assistant",
          parts: [
            { kind: "thinking", text: "hmm" },
            { kind: "text", text: "searching" },
            {
              kind: "tool_use",
              toolCallId: "call_1",
              tool: "search_documents",
              args: { query: "x" },
            },
          ],
        },
        { role: "user", parts: [{ kind: "tool_result", toolCallId: "call_1", result }] },
      ],
      "and now?",
      "sys",
    );
    expect(input).toEqual([
      { role: "user", content: "find x" },
      { role: "assistant", content: "searching" },
      {
        type: "function_call",
        call_id: "call_1",
        name: "search_documents",
        arguments: '{"query":"x"}',
      },
      { type: "function_call_output", call_id: "call_1", output: JSON.stringify(result) },
      { role: "user", content: "and now?" },
    ]);
  });
});

describe("convertToolsToResponses", () => {
  it("produces flat function tools (name/description/parameters at top level)", () => {
    const tools = convertToolsToResponses([
      fakeToolHandle("search_documents", () => ({
        kind: "search.results",
        query: "",
        durationMs: 0,
        results: [],
      })),
    ]);
    expect(tools[0]!.type).toBe("function");
    expect(tools[0]!.name).toBe("search_documents");
    expect(tools[0]).toHaveProperty("parameters");
    expect(tools[0]).not.toHaveProperty("function");
  });
});

// ─── Streaming ─────────────────────────────────────────────────────────────

describe("OpenAIResponsesBackend.runTurn", () => {
  const newBackend = () =>
    new OpenAIResponsesBackend({ baseUrl: "http://localhost:18083", model: "o1-pro", apiKey: "k" });

  it.each(["replaced", "omitted", "incomplete", "dropped", "aborted"])(
    "binds private passages to the counted generation and its completion (%s)",
    async (mode) => {
      const measured = vi.fn();
      const generated = vi.fn();
      const onDispatch = vi.fn();
      const controller = new AbortController();
      const terminal =
        mode === "incomplete"
          ? {
              type: "response.incomplete",
              response: { id: "reply", incomplete_details: { reason: "content_filter" } },
            }
          : { type: "response.completed", response: { id: "reply" } };
      const wire = routedFetch(
        [jsonResponse({ input_tokens: 30 }), jsonResponse({ input_tokens: 40 })],
        [
          sseResponse([
            { type: "response.output_text.delta", delta: "hello" },
            ...(mode === "dropped" ? [] : [terminal]),
          ]),
        ],
      );
      globalThis.fetch = wire;
      const input = baseInput({
        caller: { kind: "operator" },
        [dispatchContext]: {
          guardStart: () => Object.assign(() => true, { onDispatch }),
          read: () => ({ systemPrompt: "base", userMessage: "question" }),
          sourcePassages: () => {
            if (!wire.mock.calls.length) return { section: "previous", confirm: measured };
            if (mode === "omitted") return;
            return {
              section: "current",
              inspection: () => ({ reason: "prior_citations", refs: ["source:record"] }),
              confirm: wire.mock.calls.length === 1 ? measured : generated,
            };
          },
        },
      });
      for await (const event of newBackend().runTurn(input, controller.signal)) {
        if (event.type === "agent.text.delta") {
          expect(generated).not.toHaveBeenCalled();
          if (mode === "aborted") controller.abort();
        }
      }
      const requests = wire.mock.calls.map(([, request]) => JSON.parse(request.body));
      const current = mode === "omitted" ? "base" : "base\n\ncurrent";
      expect(requests.map((body) => body.instructions)).toEqual([
        "base\n\nprevious",
        current,
        current,
      ]);
      expect(JSON.stringify(requests)).not.toMatch(
        /sourcePassages|confirm|dispatchContext|source:record|prior_citations|onDispatch/,
      );
      expect(onDispatch).toHaveBeenCalledTimes(1);
      expect(onDispatch).toHaveBeenCalledWith(
        mode === "omitted"
          ? undefined
          : {
              mode: "appended",
              characters: "current".length,
              reason: "prior_citations",
              refs: ["source:record"],
            },
      );
      expect(measured).not.toHaveBeenCalled();
      expect(generated).toHaveBeenCalledTimes(mode === "replaced" ? 1 : 0);
    },
  );

  it.each([true, false])(
    "confirms a structured read only on a completed continuation (complete=%s)",
    async (complete) => {
      const delivered = vi.fn();
      const tool = fakeToolHandle("read", (_, ctx) => {
        const data = { items: [] };
        if (ctx.structuredReadDelivery) ctx.structuredReadDelivery.stage(data, delivered);
        else delivered();
        return { kind: "structured", resultType: "read", data };
      });
      globalThis.fetch = routedFetch(
        [jsonResponse({ error: { message: "not supported" } }, 404)],
        [
          sseResponse([
            { type: "response.created", response: { id: "r1" } },
            {
              type: "response.output_item.done",
              item: {
                type: "function_call",
                id: "f1",
                call_id: "c1",
                name: "read",
                arguments: "{}",
              },
            },
            { type: "response.completed", response: { id: "r1" } },
          ]),
          sseResponse([
            { type: "response.created", response: { id: "r2" } },
            { type: "response.output_text.delta", delta: "done" },
            ...(complete ? [{ type: "response.completed", response: { id: "r2" } }] : []),
          ]),
        ],
      );
      const results = [];
      for await (const event of newBackend().runTurn(
        baseInput({ caller: { kind: "operator" }, tools: [tool] }),
      )) {
        if (event.type === "agent.tool.result") results.push(delivered.mock.calls.length);
      }
      expect(results).toEqual([0]);
      expect(delivered).toHaveBeenCalledTimes(complete ? 1 : 0);
    },
  );

  it.each(["complete", "canceled", "incomplete", "dropped", "tool_error", "revoked", "ingest"])(
    "grants a read only after a delivered tool result (%s)",
    async (outcome) => {
      const controller = new AbortController();
      const delivered = vi.fn();
      const tool = fakeToolHandle("read", (_, ctx) => {
        if (ctx.deliverDocumentRead) ctx.deliverDocumentRead("catalog", delivered);
        else delivered();
        if (outcome === "tool_error") throw new Error("Read withdrawn");
        return {
          kind: "document",
          ref: { documentId: "catalog", sourceId: "studio", sourceType: "fixture" },
          document: { id: "catalog", content: "Weave samples." },
        };
      });
      const continuation =
        outcome === "incomplete"
          ? {
              type: "response.incomplete",
              response: { id: "r2", incomplete_details: { reason: "content_filter" } },
            }
          : { type: "response.completed", response: { id: "r2" } };
      globalThis.fetch = routedFetch(
        [jsonResponse({ error: { message: "not supported" } }, 404)],
        [
          sseResponse([
            { type: "response.created", response: { id: "r1" } },
            {
              type: "response.output_item.done",
              item: {
                type: "function_call",
                id: "f1",
                call_id: "c1",
                name: "read",
                arguments: "{}",
              },
            },
            { type: "response.completed", response: { id: "r1" } },
          ]),
          sseResponse([
            { type: "response.created", response: { id: "r2" } },
            { type: "response.output_text.delta", delta: "Acknowledged." },
            ...(outcome === "dropped" ? [] : [continuation]),
          ]),
        ],
      );
      const events: AgentEvent[] = [];
      let allowed = true;
      let continuing = false;
      const refreshPhases: boolean[] = [];
      let confirmed = false;
      for await (const event of newBackend().runTurn(
        baseInput({
          tools: [tool],
          caller: { kind: "operator" },
          [dispatchContext]: {
            refresh: async () => {
              refreshPhases.push(continuing);
            },
            confirmInherited: async () => {
              confirmed = true;
            },
            read: (guard) => ({
              // A profile can become readable after the guard was taken.
              // Only the admitted sections belong on the continuation.
              systemPrompt:
                outcome === "ingest" && continuing && !guard ? "unguarded profile" : "owner",
              userMessage: allowed ? "question and private hint" : "question",
            }),
            guardStart: (scope) => {
              const atAdmission = continuing;
              return () =>
                allowed &&
                (outcome !== "ingest" ||
                  atAdmission === continuing ||
                  (scope === "inherited" && confirmed));
            },
            ...(outcome === "ingest"
              ? {
                  sourcePassages: () =>
                    continuing ? undefined : { section: "volatile excerpt", confirm: () => {} },
                }
              : {}),
          },
        }),
        controller.signal,
      )) {
        events.push(event);
        if (event.type === "agent.tool.result") {
          continuing = true;
          expect(delivered).not.toHaveBeenCalled();
          if (outcome === "canceled") controller.abort();
          if (outcome === "revoked") allowed = false;
        }
      }
      expect(refreshPhases).toContain(false);
      expect(refreshPhases).not.toContain(true);
      if (outcome === "ingest") expect(confirmed).toBe(true);
      if (outcome === "revoked") {
        // The provider still has the old hint. Do not send a continuation
        // or count carrying that previous_response_id.
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
        expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
      }
      expect(events.find((e) => e.type === "agent.tool.result")).toMatchObject({
        payload: { result: { kind: outcome === "tool_error" ? "error" : "document" } },
      });
      if (outcome === "ingest") {
        const requests = vi
          .mocked(globalThis.fetch)
          .mock.calls.map(([, req]) => JSON.parse(String(req?.body)));
        expect(requests.some((r) => r.instructions?.includes("volatile excerpt"))).toBe(true);
        expect(requests.at(-1)).toMatchObject({
          previous_response_id: "r1",
          instructions: "owner",
        });
        expect(events.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
      }
      expect(delivered).toHaveBeenCalledTimes(
        outcome === "complete" || outcome === "ingest" ? 1 : 0,
      );
      if (outcome === "dropped")
        expect(events.at(-1)?.payload).toMatchObject({
          stopReason: "error",
          failure: { code: "http_response_incomplete" },
        });
    },
  );

  it.each(["refresh", "count", "compare", "continuation", "inherited", "aborted"] as const)(
    "ends a turn without disclosing a failed context check during %s",
    async (phase) => {
      const controller = new AbortController();
      const toolRound = phase === "continuation" || phase === "inherited";
      const wire = routedFetch(
        [jsonResponse({ input_tokens: 30 })],
        [
          sseResponse([
            {
              type: "response.output_item.done",
              item: { type: "function_call", id: "f", call_id: "c", name: "edit", arguments: "{}" },
            },
            { type: "response.completed", response: { id: "r1" } },
          ]),
        ],
      );
      globalThis.fetch = wire;
      let continuing = false;
      const edit = fakeToolHandle("edit", () => {
        continuing = true;
        return { kind: "structured", resultType: "edit", data: {} };
      });
      const fail = (): never => {
        throw new Error("private supporting record");
      };
      const events = await collect(
        newBackend().runTurn(
          baseInput({
            tools: [edit],
            [dispatchContext]: {
              refresh: async () => {
                if (phase === "refresh") fail();
              },
              read: () => {
                if (continuing && phase === "continuation") fail();
                return { systemPrompt: "owner", userMessage: "question" };
              },
              guardStart(scope) {
                if (scope) return () => (continuing && phase === "inherited" ? fail() : true);
                if (toolRound || (phase === "compare" && !wire.mock.calls.length))
                  return () => true;
                return Object.assign(() => false, {
                  retryBinding: async () => {
                    if (phase === "aborted") controller.abort();
                    fail();
                  },
                });
              },
            },
          }),
          controller.signal,
        ),
      );
      expect(wire).toHaveBeenCalledTimes(toolRound ? 2 : phase === "compare" ? 1 : 0);
      expect(continuing).toBe(toolRound);
      expect(JSON.stringify(events)).not.toContain("private supporting record");
      if (phase === "aborted" || phase === "inherited") {
        expect(events.some((e) => e.type === "agent.error")).toBe(false);
        expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
      } else {
        expect(events.at(-2)).toMatchObject({
          type: "agent.error",
          payload: { code: "http_request_error" },
        });
        expect(events.at(-1)).toMatchObject({
          type: "agent.message.end",
          payload: {
            stopReason: "error",
            failure: { code: "http_request_error", retryable: true },
          },
        });
      }
    },
  );

  it("blocks a continuation when a note restored during binding is revoked", async () => {
    let visible = true;
    const wire = vi
      .fn()
      .mockImplementationOnce(async () => {
        // A commit hides the counted note until the generation rechecks it.
        visible = false;
        return jsonResponse({ input_tokens: 30 });
      })
      .mockResolvedValueOnce(
        sseResponse([
          {
            type: "response.output_item.done",
            item: { type: "function_call", id: "f", call_id: "c", name: "edit", arguments: "{}" },
          },
          { type: "response.completed", response: { id: "r1" } },
        ]),
      );
    globalThis.fetch = wire;
    const edit = fakeToolHandle("edit", () => {
      visible = false;
      return { kind: "structured", resultType: "edit", data: {} };
    });
    const events = await collect(
      newBackend().runTurn(
        baseInput({
          caller: { kind: "operator" },
          tools: [edit],
          [dispatchContext]: {
            read: () => ({
              systemPrompt: "base",
              userMessage: visible ? "question plus note" : "question",
            }),
            guardStart(scope) {
              const included = visible;
              const guard = () => !included || visible;
              if (scope || included) return guard;
              return Object.assign(guard, {
                retryBinding: async () => {
                  visible = true;
                },
              });
            },
          },
        }),
      ),
    );
    expect(JSON.parse(wire.mock.calls[1]![1].body).input).toEqual([
      { role: "user", content: "question plus note" },
    ]);
    expect(events.some((event) => event.type === "agent.tool.result")).toBe(true);
    expect(wire).toHaveBeenCalledTimes(2);
    expect(events.at(-1)?.payload).toMatchObject({ stopReason: "canceled" });
  });

  it.each(["dropped", "missing id", "wrong status"])(
    "never invokes a function or starts an unbound continuation for an incomplete response (%s)",
    async (ending) => {
      const tool = fakeToolHandle("check", () => ({
        kind: "error",
        code: "unused",
        message: "unused",
      }));
      const invoke = vi.spyOn(tool, "invoke");
      const response = ending === "wrong status" ? { id: "r1", status: "incomplete" } : {};
      globalThis.fetch = routedFetch(
        [jsonResponse({ input_tokens: 30 })],
        [
          sseResponse([
            { type: "response.created", response: { id: "r1" } },
            {
              type: "response.output_item.done",
              item: {
                id: "i1",
                call_id: "c1",
                name: "check",
                type: "function_call",
                arguments: "{}",
              },
            },
            ...(ending === "dropped" ? [] : [{ type: "response.completed", response }]),
          ]),
        ],
      );
      const events = await collect(newBackend().runTurn(baseInput({ tools: [tool] })));
      expect(invoke).not.toHaveBeenCalled();
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(events.at(-1)?.payload).toMatchObject({
        stopReason: "error",
        failure: { code: "http_response_incomplete" },
      });
    },
  );

  it.each([true, false])(
    "requires a response id for source receipts but permits a legacy standalone reply (receipt=%s)",
    async (receipt) => {
      globalThis.fetch = routedFetch(
        [jsonResponse({ input_tokens: 30 })],
        [
          sseResponse([
            { type: "response.output_text.delta", delta: "Ready." },
            { type: "response.completed", response: {} },
          ]),
        ],
      );
      const confirm = vi.fn();
      const events = await collect(
        newBackend().runTurn(
          baseInput({
            caller: { kind: "operator" },
            [dispatchContext]: {
              read: () => ({ systemPrompt: "base", userMessage: "question" }),
              sourcePassages: receipt ? () => ({ section: "passage", confirm }) : undefined,
            },
          }),
        ),
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: receipt ? "error" : "end_turn" });
    },
  );

  it("retries a rate limit before the response stream starts", async () => {
    vi.useFakeTimers();
    const responses = [
      new Response("limited", { status: 429 }),
      new Response("limited", { status: 429 }),
      sseResponse([
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: { id: "resp_1", usage: { input_tokens: 2, output_tokens: 1 } },
        },
      ]),
    ];
    const fetchSpy = vi.fn((input: string | URL | Request) => {
      if (String(input).endsWith("/responses/input_tokens")) {
        return Promise.resolve(new Response("not supported", { status: 404 }));
      }
      return Promise.resolve(responses.shift()!);
    });
    globalThis.fetch = fetchSpy;

    const refreshAt: number[] = [];
    const confirmed: number[] = [];
    const pending = collect(
      newBackend().runTurn(
        baseInput({
          caller: { kind: "operator" },
          [dispatchContext]: {
            sourcePassages: () => {
              const attempt = fetchSpy.mock.calls.length;
              return { section: "same passage", confirm: () => confirmed.push(attempt) };
            },
            refresh: async () => {
              refreshAt.push(fetchSpy.mock.calls.length);
            },
            read: () => ({ systemPrompt: "same", userMessage: "question" }),
          },
        }),
      ),
    );
    const generationCallCount = (): number =>
      fetchSpy.mock.calls.filter(([input]) => !String(input).endsWith("/responses/input_tokens"))
        .length;
    await vi.waitFor(() => expect(generationCallCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(generationCallCount()).toBe(2));
    await vi.advanceTimersByTimeAsync(3_000);
    const events = await pending;

    const generationCalls = fetchSpy.mock.calls.filter(
      ([input]) => !String(input).endsWith("/responses/input_tokens"),
    );
    expect(generationCalls).toHaveLength(3);
    expect(confirmed).toEqual([3]);
    expect(refreshAt).toContain(2);
    expect(refreshAt).toContain(3);
    expect(textOf(events)).toBe("done");
  });

  it("waits out a minute-long quota reset when the turn is patient", async () => {
    vi.useFakeTimers();
    const responses = [
      new Response("limited", { status: 429, headers: { "Retry-After": "60" } }),
      sseResponse([
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_text.delta", delta: "done" },
        {
          type: "response.completed",
          response: { id: "resp_1", usage: { input_tokens: 2, output_tokens: 1 } },
        },
      ]),
    ];
    const fetchSpy = vi.fn((input: string | URL | Request) => {
      if (String(input).endsWith("/responses/input_tokens")) {
        return Promise.resolve(new Response("not supported", { status: 404 }));
      }
      return Promise.resolve(responses.shift()!);
    });
    globalThis.fetch = fetchSpy;
    const generationCallCount = (): number =>
      fetchSpy.mock.calls.filter(([input]) => !String(input).endsWith("/responses/input_tokens"))
        .length;

    const pending = collect(
      newBackend().runTurn(baseInput({ rateLimitPatience: BACKGROUND_RATE_LIMIT_PATIENCE })),
    );
    await vi.waitFor(() => expect(generationCallCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(66_000);
    const events = await pending;

    expect(generationCallCount()).toBe(2);
    expect(textOf(events)).toBe("done");
  });

  it("ends a patient turn promptly when it is cancelled mid-wait", async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn((input: string | URL | Request) =>
      Promise.resolve(
        String(input).endsWith("/responses/input_tokens")
          ? new Response("not supported", { status: 404 })
          : new Response("limited", { status: 429, headers: { "Retry-After": "60" } }),
      ),
    );
    globalThis.fetch = fetchSpy;
    const generationCallCount = (): number =>
      fetchSpy.mock.calls.filter(([input]) => !String(input).endsWith("/responses/input_tokens"))
        .length;
    const controller = new AbortController();

    const pending = collect(
      newBackend().runTurn(
        baseInput({ rateLimitPatience: BACKGROUND_RATE_LIMIT_PATIENCE }),
        controller.signal,
      ),
    );
    await vi.waitFor(() => expect(generationCallCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    const events = await pending;

    expect(generationCallCount()).toBe(1);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it("streams output_text deltas and accounts usage from response.completed", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_text.delta", delta: "Hello" },
        { type: "response.output_text.delta", delta: " there" },
        {
          type: "response.completed",
          response: { id: "resp_1", usage: { input_tokens: 10, output_tokens: 5 } },
        },
      ]),
    );
    const events = await collect(newBackend().runTurn(baseInput()));
    expect(textOf(events)).toBe("Hello there");
    const end = events.find((e) => e.type === "agent.message.end");
    expect(
      (end!.payload as { usage: { inputTokens: number; outputTokens: number } }).usage,
    ).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
    });
  });

  it("counts a view recovered after the first count before using it", async () => {
    const wire = routedFetch(
      [jsonResponse({ input_tokens: 50 }), jsonResponse({ input_tokens: 5001 })],
      [],
    );
    globalThis.fetch = wire;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      modelLimits: { maxInputTokens: 5000 },
      contextSafetyMarginTokens: 0,
    });
    let recovered = false;
    const events = await collect(
      backend.runTurn(
        baseInput({
          [dispatchContext]: {
            refresh: async () => {},
            read: () => ({
              systemPrompt: recovered ? "restored" : "fixed",
              userMessage: "question",
            }),
            guardStart: (scope) =>
              !scope && wire.mock.calls.length === 1 && !recovered
                ? Object.assign(() => false, {
                    retryBinding: async () => {
                      recovered = true;
                    },
                  })
                : () => true,
          },
        }),
      ),
    );
    expect(wire).toHaveBeenCalledTimes(2);
    expect(wire.mock.calls[1]![0]).toContain("/input_tokens");
    expect(JSON.parse(wire.mock.calls[1]![1].body).instructions).toBe("restored");
    expect(events.at(-1)?.payload).toMatchObject({ failure: { code: "context_window_exceeded" } });
  });

  it.each(["system", "note", "still large", "moving"] as const)(
    "checks an over-limit count against the prompt that would actually be sent (%s)",
    async (change) => {
      const tooLarge = change === "still large";
      const wire = routedFetch(
        [
          jsonResponse({ input_tokens: 5001 }),
          jsonResponse({ input_tokens: tooLarge || change === "moving" ? 5001 : 40 }),
        ],
        tooLarge
          ? []
          : [
              sseResponse([
                { type: "response.created", response: { id: "r" } },
                { type: "response.output_text.delta", delta: "done" },
                { type: "response.completed", response: { id: "r", usage: {} } },
              ]),
            ],
      );
      globalThis.fetch = wire;
      const backend = new OpenAIResponsesBackend({
        baseUrl: "http://localhost:18083",
        model: "o1-pro",
        modelLimits: { maxInputTokens: 5000 },
        contextSafetyMarginTokens: 0,
      });
      const events = await collect(
        backend.runTurn(
          baseInput({
            [dispatchContext]: {
              read: () => ({
                systemPrompt:
                  change === "moving"
                    ? `revision ${wire.mock.calls.length}`
                    : change !== "note" && !wire.mock.calls.length
                      ? "withdrawn"
                      : "current",
                userMessage:
                  change === "note" && !wire.mock.calls.length ? "question with hint" : "question",
              }),
            },
          }),
        ),
      );
      expect(wire.mock.calls.map(([url]) => String(url).endsWith("/input_tokens"))).toEqual(
        tooLarge ? [true, true] : [true, true, false],
      );
      const bodies = wire.mock.calls.map(([, request]) => JSON.parse(request.body));
      expect(bodies[1]).toMatchObject({
        instructions: change === "moving" ? "revision 1" : "current",
        input: [{ role: "user", content: "question" }],
      });
      expect(events.at(-1)?.payload).toMatchObject({ stopReason: tooLarge ? "error" : "end_turn" });
      if (!tooLarge)
        expect(bodies[2]).toMatchObject({
          instructions: change === "moving" ? "revision 2" : "current",
          input: [{ role: "user", content: "question" }],
        });
    },
  );

  it.each([false, true])(
    "revalidates only the original overview across a count wait (restored after count=%s)",
    async (restored) => {
      const wire = routedFetch(
        [jsonResponse({ input_tokens: 40 }), jsonResponse({ input_tokens: 60 })],
        [
          sseResponse([
            { type: "response.created", response: { id: "r" } },
            { type: "response.output_text.delta", delta: "done" },
            { type: "response.completed", response: { id: "r", usage: {} } },
          ]),
        ],
      );
      globalThis.fetch = wire;
      let visible = false;
      const versions: number[] = [];
      const events = await collect(
        newBackend().runTurn(
          baseInput({
            [dispatchContext]: {
              refresh: async () => {
                await Promise.resolve();
                versions.push(wire.mock.calls.length);
                visible = !restored || wire.mock.calls.length > 0;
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
      const bodies = wire.mock.calls.map(([, request]) => JSON.parse(request.body));
      expect(bodies).toHaveLength(restored ? 3 : 2);
      expect(bodies.at(-2)?.instructions).toBe("original overview");
      expect(bodies.at(-1)?.instructions).toBe("original overview");
    },
  );

  it("rechecks the instructions and current user note after counting before generation", async () => {
    const wire = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ input_tokens: 45 }))
      .mockResolvedValueOnce(
        sseResponse([
          { type: "response.created", response: { id: "r" } },
          { type: "response.output_text.delta", delta: "done" },
          { type: "response.completed", response: { id: "r", usage: {} } },
        ]),
      );
    globalThis.fetch = wire;
    const events = await collect(
      newBackend().runTurn(
        baseInput({
          systemPrompt: "queued",
          userMessage: "queued",
          [dispatchContext]: {
            read: () =>
              wire.mock.calls.length
                ? { systemPrompt: "current", userMessage: "question" }
                : { systemPrompt: "fresh", userMessage: "question and hint" },
          },
        }),
      ),
    );
    expect(events.at(-1)?.payload).toMatchObject({ stopReason: "end_turn" });
    const bodies = wire.mock.calls.map(([, request]) => JSON.parse(request.body));
    expect(bodies[0]).toMatchObject({
      instructions: "fresh",
      input: [{ role: "user", content: "question and hint" }],
    });
    expect(bodies[1]).toMatchObject({
      instructions: "current",
      input: [{ role: "user", content: "question" }],
    });
    expect(JSON.stringify(bodies)).not.toMatch(/queued|dispatchContext/);
  });

  it("posts to the /responses endpoint with input + instructions", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.created", response: { id: "r" } },
        { type: "response.output_text.delta", delta: "hi" },
        { type: "response.completed", response: { id: "r", usage: {} } },
      ]),
    );
    globalThis.fetch = fetchMock;
    await collect(newBackend().runTurn(baseInput({ userMessage: "ping", systemPrompt: "SP" })));
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(String(url)).toBe("http://localhost:18083/v1/responses");
    const body = JSON.parse((init as { body: string }).body);
    expect(body.instructions).toBe("SP");
    expect(body.input).toEqual([{ role: "user", content: "ping" }]);
    expect(body.stream).toBe(true);
    expect(body.truncation).toBe("disabled");
    expect(body.max_output_tokens).toBe(4096);
  });

  it("sends the prompt cache key to OpenAI on generation requests only, and reports cached input per request", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ input_tokens: 4000 })],
      [
        sseResponse([
          { type: "response.created", response: { id: "r" } },
          { type: "response.output_text.delta", delta: "hi" },
          {
            type: "response.completed",
            response: {
              id: "r",
              usage: {
                input_tokens: 4000,
                output_tokens: 9,
                input_tokens_details: { cached_tokens: 3500 },
              },
            },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const timings: LlmRequestTiming[] = [];
    const openai = new OpenAIResponsesBackend({
      baseUrl: "https://api.openai.com",
      model: "o1-pro",
      apiKey: "k",
      allowRemoteInference: true,
    });
    await collect(
      openai.runTurn(
        baseInput({
          promptCacheKey: "omnesis-cognition:data",
          llmProbe: (timing) => timings.push(timing),
        }),
      ),
    );
    const bodies = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      body: JSON.parse((init as { body: string }).body) as Record<string, unknown>,
    }));
    const generation = bodies.find((b) => b.url.endsWith("/responses"));
    const count = bodies.find((b) => b.url.endsWith("/responses/input_tokens"));
    expect(generation?.body.prompt_cache_key).toBe("omnesis-cognition:data");
    expect(count?.body).not.toHaveProperty("prompt_cache_key");
    expect(timings).toHaveLength(1);
    expect(timings[0]).toMatchObject({ inputTokens: 500, cacheReadTokens: 3500, outputTokens: 9 });
  });

  it("omits the prompt cache key for a Responses server that is not OpenAI's own API", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { id: "r", usage: {} } },
      ]),
    );
    globalThis.fetch = fetchMock;
    await collect(newBackend().runTurn(baseInput({ promptCacheKey: "omnesis-cognition:data" })));
    const generation = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/responses"));
    const body = JSON.parse((generation![1] as { body: string }).body);
    expect(body).not.toHaveProperty("prompt_cache_key");
  });

  it("omits the prompt cache key when the turn names none", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { id: "r", usage: {} } },
      ]),
    );
    globalThis.fetch = fetchMock;
    await collect(newBackend().runTurn(baseInput()));
    const body = JSON.parse((fetchMock.mock.calls[1]![1] as { body: string }).body);
    expect(body).not.toHaveProperty("prompt_cache_key");
  });

  it("uses a configured output-token cap while keeping truncation disabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        { type: "response.completed", response: { id: "r", usage: {} } },
      ]),
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      modelLimits: { maxOutputTokens: 777 },
    });
    await collect(backend.runTurn(baseInput()));
    const body = JSON.parse((fetchMock.mock.calls[1]![1] as { body: string }).body);
    expect(body.max_output_tokens).toBe(777);
    expect(body.truncation).toBe("disabled");
  });

  it("retries any empty max-output response once with a bounded 32K allowance", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          {
            type: "response.incomplete",
            response: {
              id: "r1",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 4, output_tokens: 4_096 },
            },
          },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "finished" },
          {
            type: "response.completed",
            response: { id: "r2", usage: { input_tokens: 5, output_tokens: 7 } },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "unclassified-model",
    });
    const events = await collect(backend.runTurn(baseInput()));
    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([4_096, 32_768]);
    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toEqual([
      120_000, 120_000, 600_000,
    ]);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: {
        stopReason: "end_turn",
        usage: { inputTokens: 9, outputTokens: 4_103 },
        context: { reservedOutputTokens: 32_768 },
      },
    });
  });

  it("does not retry an output-limited response that contains a valid function call", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          {
            type: "response.output_item.done",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: '{"query":"x"}',
            },
          },
          {
            type: "response.incomplete",
            response: {
              id: "r1",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 4, output_tokens: 4_096 },
            },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    const events = await collect(newBackend().runTurn(baseInput()));

    expect(
      fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/input_tokens")),
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "max_tokens", failure: { code: "output_truncated" } },
    });
  });

  it("preflights the larger retry allowance against the context window", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ input_tokens: 1_000 }), jsonResponse({ input_tokens: 1_000 })],
      [
        sseResponse([
          {
            type: "response.incomplete",
            response: {
              id: "r1",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 1_000, output_tokens: 4_096 },
            },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "unclassified-model",
      modelLimits: { contextWindowTokens: 20_000 },
      contextSafetyMarginTokens: 0,
    });

    const events = await collect(backend.runTurn(baseInput()));

    expect(
      fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/input_tokens")),
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: {
        stopReason: "error",
        usage: { inputTokens: 1_000, outputTokens: 4_096 },
        context: { reservedOutputTokens: 32_768, requestIteration: 2 },
        failure: { code: "context_window_exceeded", retryable: false },
      },
    });
  });

  it("does not repeat a request already using its configured ceiling", async () => {
    const incomplete = (id: string, inputTokens: number, outputTokens: number) =>
      sseResponse([
        {
          type: "response.incomplete",
          response: {
            id,
            incomplete_details: { reason: "max_output_tokens" },
            usage: { input_tokens: inputTokens, output_tokens: outputTokens },
          },
        },
      ]);
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [incomplete("r1", 4, 4_096), incomplete("r2", 5, 20_000)],
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "unclassified-model",
      modelLimits: { maxOutputTokens: 20_000 },
    });

    const events = await collect(backend.runTurn(baseInput()));
    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([20_000]);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: {
        stopReason: "max_tokens",
        usage: { inputTokens: 4, outputTokens: 4_096 },
        failure: { code: "output_truncated", retryable: false },
      },
    });
  });

  it("stops after the single 32K recovery attempt is also empty", async () => {
    const incomplete = (id: string, inputTokens: number, outputTokens: number) =>
      sseResponse([
        {
          type: "response.incomplete",
          response: {
            id,
            incomplete_details: { reason: "max_output_tokens" },
            usage: { input_tokens: inputTokens, output_tokens: outputTokens },
          },
        },
      ]);
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [incomplete("r1", 4, 4_096), incomplete("r2", 5, 32_768)],
    );
    globalThis.fetch = fetchMock;

    const events = await collect(newBackend().runTurn(baseInput()));
    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([4_096, 32_768]);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: {
        stopReason: "max_tokens",
        usage: { inputTokens: 9, outputTokens: 36_864 },
        failure: { code: "output_truncated", retryable: false },
      },
    });
  });

  it("preserves a visible partial reasoning response without retrying it", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          { type: "response.output_text.delta", delta: "grounded partial" },
          {
            type: "response.incomplete",
            response: {
              id: "r1",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 4, output_tokens: 16_384 },
            },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "reasoning-model",
    });

    const events = await collect(backend.runTurn(baseInput()));
    expect(textOf(events)).toBe("grounded partial");
    expect(
      fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/input_tokens")),
    ).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "max_tokens", failure: { code: "output_truncated" } },
    });
  });

  it("treats whitespace-only output as empty when deciding whether to retry", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          { type: "response.output_text.delta", delta: " \n" },
          {
            type: "response.incomplete",
            response: {
              id: "r1",
              incomplete_details: { reason: "max_output_tokens" },
              usage: { input_tokens: 4, output_tokens: 4_096 },
            },
          },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "recovered" },
          { type: "response.completed", response: { id: "r2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    const events = await collect(newBackend().runTurn(baseInput()));

    expect(textOf(events)).toBe(" \nrecovered");
    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([4_096, 32_768]);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "end_turn" },
    });
  });

  it.each([
    [
      "reasoning summary",
      [{ type: "response.reasoning_summary_text.delta", delta: "considering evidence" }],
    ],
    [
      "reasoning output item",
      [{ type: "response.output_item.added", item: { id: "rs_1", type: "reasoning" } }],
    ],
    [
      "inline think tag",
      [
        { type: "response.output_text.delta", delta: "<thi" },
        { type: "response.output_text.delta", delta: "nk>private</think>" },
      ],
    ],
  ])("remembers observed extended output from %s", async (_label, evidenceFrames) => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          ...evidenceFrames,
          { type: "response.output_text.delta", delta: "first" },
          { type: "response.completed", response: { id: "r1", usage: {} } },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "second" },
          { type: "response.completed", response: { id: "r2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const backend = newBackend();

    await collect(backend.runTurn(baseInput()));
    await collect(backend.runTurn(baseInput({ messageId: "M2" })));

    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([4_096, 16_384]);
    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toContain(600_000);
  });

  it("remembers provider-reported reasoning token usage", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          { type: "response.output_text.delta", delta: "first" },
          {
            type: "response.completed",
            response: {
              id: "r1",
              usage: {
                input_tokens: 4,
                output_tokens: 8,
                output_tokens_details: { reasoning_tokens: 6 },
              },
            },
          },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "second" },
          { type: "response.completed", response: { id: "r2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const backend = newBackend();

    await collect(backend.runTurn(baseInput()));
    await collect(backend.runTurn(baseInput({ messageId: "M2" })));

    const responseBodies = fetchMock.mock.calls
      .filter(([url]) => !String(url).endsWith("/input_tokens"))
      .map(([, init]) => JSON.parse((init as { body: string }).body));
    expect(responseBodies.map((body) => body.max_output_tokens)).toEqual([4_096, 16_384]);
  });

  it("keeps the configured timeout after extended output is observed", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: "unsupported" }, 404)],
      [
        sseResponse([
          { type: "response.reasoning_summary_text.delta", delta: "considering evidence" },
          { type: "response.output_text.delta", delta: "first" },
          { type: "response.completed", response: { id: "r1", usage: {} } },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "second" },
          { type: "response.completed", response: { id: "r2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "unclassified-model",
      timeoutMs: 345_000,
    });

    await collect(backend.runTurn(baseInput()));
    await collect(backend.runTurn(baseInput({ messageId: "M2" })));

    expect(timeoutSpy.mock.calls.map(([timeoutMs]) => timeoutMs)).toEqual([
      345_000, 345_000, 345_000,
    ]);
  });

  it("checks read authority again after a citation result and lets a fresh answer end that same response", async () => {
    for (const live of [true, false]) {
      const citation = { documentId: "d", quote: "opens at dawn" };
      const reply = "At dawn.";
      const fetchMock = routedFetch(
        [jsonResponse({ error: { message: "not supported" } }, 404)],
        [
          sseResponse([
            { type: "response.created", response: { id: "resp_1" } },
            {
              type: "response.output_item.done",
              item: {
                id: "fc_1",
                type: "function_call",
                call_id: "call_1",
                name: "annotate_many",
                arguments: JSON.stringify({
                  annotations: [{ ...citation, finalAnswer: "Misplaced." }],
                  finalAnswer: reply,
                }),
              },
            },
            {
              type: "response.completed",
              response: { id: "resp_1", usage: { input_tokens: 20, output_tokens: 8 } },
            },
          ]),
          sseResponse([
            { type: "response.created", response: { id: "resp_2" } },
            { type: "response.output_text.delta", delta: "I need to check." },
            {
              type: "response.completed",
              response: { id: "resp_2", usage: { input_tokens: 22, output_tokens: 6 } },
            },
          ]),
        ],
      );
      globalThis.fetch = fetchMock;
      let visible = true;
      const tool: ToolHandle = {
        ...fakeToolHandle("annotate_many", (args, ctx) => {
          expect(args).toEqual({ annotations: [citation] });
          expect(ctx.requireCitationRead).toBe(true);
          return {
            kind: "annotate.batch",
            items: [
              {
                kind: "annotate.recorded",
                ...citation,
                ref: { documentId: "d", sourceId: "files:one", sourceType: "files" },
              },
            ],
          };
        }),
        canFinishWithCitations: () => visible,
      };
      const events: AgentEvent[] = [];
      for await (const e of newBackend().runTurn(
        baseInput({ tools: [tool], caller: { kind: "operator" } }),
      )) {
        events.push(e);
        if (e.type === "agent.tool.result") visible = live;
      }
      expect(textOf(events)).toBe(live ? reply : "I need to check.");
      expect(JSON.stringify(events)).not.toContain("Misplaced.");
      expect(JSON.stringify(events.filter((e) => e.type !== "agent.text.delta"))).not.toContain(
        reply,
      );
      expect(events.at(-1)).toMatchObject({
        type: "agent.message.end",
        payload: { stopReason: "end_turn", usage: { outputTokens: live ? 8 : 14 } },
      });
    }
  });

  it("runs a tool call, then continues via previous_response_id + function_call_output", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: { message: "not supported" } }, 404)],
      [
        // Round 1: model asks for a tool call.
        sseResponse([
          { type: "response.created", response: { id: "resp_1" } },
          {
            type: "response.output_item.added",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: "",
            },
          },
          { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"query":' },
          { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '"x"}' },
          {
            type: "response.output_item.done",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: '{"query":"x"}',
            },
          },
          {
            type: "response.completed",
            response: { id: "resp_1", usage: { input_tokens: 20, output_tokens: 8 } },
          },
        ]),
        // Round 2: final answer.
        sseResponse([
          { type: "response.created", response: { id: "resp_2" } },
          { type: "response.output_text.delta", delta: "Found it." },
          {
            type: "response.completed",
            response: { id: "resp_2", usage: { input_tokens: 30, output_tokens: 4 } },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    const toolResult: ToolResult = {
      kind: "search.results",
      query: "x",
      durationMs: 1,
      results: [],
    };
    const events = await collect(
      newBackend().runTurn(
        baseInput({ tools: [fakeToolHandle("search_documents", () => toolResult)] }),
      ),
    );

    // Tool was surfaced and the final answer streamed.
    const toolStart = events.find((e) => e.type === "agent.tool.start");
    expect((toolStart!.payload as { tool: string }).tool).toBe("search_documents");
    expect(events.some((e) => e.type === "agent.tool.result")).toBe(true);
    expect(textOf(events)).toBe("Found it.");
    // Each request reports its input size before its tool calls run.
    const live = events.filter((e) => e.type === "agent.usage.update");
    expect(events.indexOf(live[0]!)).toBeLessThan(events.indexOf(toolStart!));
    expect(live.map((e) => (e.payload as { context?: { inputTokens?: number } }).context)).toEqual([
      expect.objectContaining({ inputTokens: 20, peakInputTokens: 20 }),
      expect.objectContaining({ inputTokens: 30, peakInputTokens: 30 }),
    ]);

    // Continuation request chains by previous_response_id and sends only the output.
    const secondBody = JSON.parse((fetchMock.mock.calls[2]![1] as { body: string }).body);
    expect(secondBody.previous_response_id).toBe("resp_1");
    expect(secondBody.input).toEqual([
      { type: "function_call_output", call_id: "call_1", output: JSON.stringify(toolResult) },
    ]);

    // Usage accumulates across both rounds.
    const end = events.find((e) => e.type === "agent.message.end");
    expect(
      (end!.payload as { usage: { inputTokens: number; outputTokens: number } }).usage,
    ).toEqual({
      inputTokens: 50,
      outputTokens: 12,
      cacheReadTokens: 0,
    });
  });

  it("returns tool_args_unparseable instead of invoking when arguments are malformed", async () => {
    const truncated = '{"query":"unfini';
    const fetchMock = routedFetch(
      [jsonResponse({ error: { message: "not supported" } }, 404)],
      [
        sseResponse([
          { type: "response.created", response: { id: "resp_1" } },
          {
            type: "response.output_item.done",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: truncated,
            },
          },
          {
            type: "response.completed",
            response: { id: "resp_1", usage: { input_tokens: 20, output_tokens: 8 } },
          },
        ]),
        sseResponse([
          { type: "response.created", response: { id: "resp_2" } },
          { type: "response.output_text.delta", delta: "understood" },
          {
            type: "response.completed",
            response: { id: "resp_2", usage: { input_tokens: 30, output_tokens: 4 } },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    let invoked = false;
    const events = await collect(
      newBackend().runTurn(
        baseInput({
          tools: [
            fakeToolHandle("search_documents", () => {
              invoked = true;
              return { kind: "search.results", query: "x", durationMs: 0, results: [] };
            }),
          ],
        }),
      ),
    );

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

    // The fabricated error is fed back as the round's function_call_output.
    const secondBody = JSON.parse((fetchMock.mock.calls[2]![1] as { body: string }).body);
    expect(secondBody.input[0].type).toBe("function_call_output");
    expect(secondBody.input[0].output).toContain("tool_args_unparseable");
  });

  it("still invokes a no-argument tool when the arguments string is empty", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: { message: "not supported" } }, 404)],
      [
        sseResponse([
          { type: "response.created", response: { id: "resp_1" } },
          {
            type: "response.output_item.done",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: "",
            },
          },
          { type: "response.completed", response: { id: "resp_1", usage: {} } },
        ]),
        sseResponse([
          { type: "response.created", response: { id: "resp_2" } },
          { type: "response.output_text.delta", delta: "ok" },
          { type: "response.completed", response: { id: "resp_2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    let invokedWith: unknown = "never";
    await collect(
      newBackend().runTurn(
        baseInput({
          tools: [
            fakeToolHandle("search_documents", (args) => {
              invokedWith = args;
              return { kind: "search.results", query: "", durationMs: 0, results: [] };
            }),
          ],
        }),
      ),
    );

    expect(invokedWith).toEqual({});
  });

  it("streams batch child progress before its durable tool result", async () => {
    globalThis.fetch = routedFetch(
      [jsonResponse({ error: { message: "not supported" } }, 404)],
      [
        sseResponse([
          { type: "response.created", response: { id: "resp_1" } },
          {
            type: "response.output_item.added",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_many",
              arguments: "",
            },
          },
          {
            type: "response.function_call_arguments.delta",
            item_id: "fc_1",
            delta: '{"query":"budget"}',
          },
          {
            type: "response.output_item.done",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_many",
              arguments: '{"query":"budget"}',
            },
          },
          { type: "response.completed", response: { id: "resp_1", usage: {} } },
        ]),
        sseResponse([
          { type: "response.created", response: { id: "resp_2" } },
          { type: "response.output_text.delta", delta: "Done." },
          { type: "response.completed", response: { id: "resp_2", usage: {} } },
        ]),
      ],
    );
    const tool = fakeToolHandle("search_many", (_args, context) => {
      context.onChildStart?.({ index: 0, tool: "search_documents", argsSummary: "budget" });
      context.onChildResult?.({
        index: 0,
        result: { kind: "search.results", query: "budget", durationMs: 1, results: [] },
      });
      return { kind: "search.batch", items: [] };
    });

    const events = await collect(newBackend().runTurn(baseInput({ tools: [tool] })));

    expect(events.findIndex((event) => event.type === "agent.tool.child.start")).toBeLessThan(
      events.findIndex((event) => event.type === "agent.tool.result"),
    );
    expect(events.findIndex((event) => event.type === "agent.tool.child.result")).toBeLessThan(
      events.findIndex((event) => event.type === "agent.tool.result"),
    );
  });

  it("splits input_tokens_details.cached_tokens out of input", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.created", response: { id: "resp_1" } },
        { type: "response.output_text.delta", delta: "hi" },
        {
          type: "response.completed",
          response: {
            id: "resp_1",
            usage: {
              input_tokens: 3000,
              output_tokens: 6,
              input_tokens_details: { cached_tokens: 2800 },
            },
          },
        },
      ]),
    );
    const events = await collect(newBackend().runTurn(baseInput()));
    const end = events.find((e) => e.type === "agent.message.end");
    expect(
      (end!.payload as { usage: { inputTokens: number; outputTokens: number } }).usage,
    ).toEqual({
      inputTokens: 200,
      outputTokens: 6,
      cacheReadTokens: 2800,
    });
  });

  it("surfaces a non-2xx error via agent.error with the provider message", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { message: "model not found" } }, 404));
    const events = await collect(newBackend().runTurn(baseInput()));
    const err = events.find((e) => e.type === "agent.error");
    expect((err!.payload as { message: string }).message).toBe(
      "The model provider has no such endpoint or model (HTTP 404).",
    );
    expect((err!.payload as { message: string }).message).not.toContain("model not found");
    expect(events.at(-1)!.type).toBe("agent.message.end");
  });

  it("reports stopReason max_tokens when the response is incomplete (truncated)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.created", response: { id: "r" } },
        { type: "response.output_text.delta", delta: "partial" },
        {
          type: "response.incomplete",
          response: {
            id: "r",
            incomplete_details: { reason: "max_output_tokens" },
            usage: { input_tokens: 5, output_tokens: 9 },
          },
        },
      ]),
    );
    const events = await collect(newBackend().runTurn(baseInput()));
    const end = events.find((e) => e.type === "agent.message.end");
    expect((end!.payload as { stopReason: string }).stopReason).toBe("max_tokens");
    expect(
      (end!.payload as { failure?: { code: string; retryable: boolean } }).failure,
    ).toMatchObject({
      code: "output_truncated",
      retryable: false,
    });
  });

  it("probes input tokens without a configured limit and reports occupancy as provider-counted", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ input_tokens: 123 })],
      [
        sseResponse([
          { type: "response.output_text.delta", delta: "ok" },
          { type: "response.completed", response: { id: "r", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;

    const events = await collect(newBackend().runTurn(baseInput()));

    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://localhost:18083/v1/responses/input_tokens",
    );
    const countBody = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body);
    expect(countBody.stream).toBeUndefined();
    expect(countBody.max_output_tokens).toBeUndefined();
    expect(countBody.model).toBe("o1-pro");
    expect(countBody.input).toEqual([{ role: "user", content: "hi" }]);
    expect(countBody.instructions).toBe("you are an agent");
    expect(countBody.truncation).toBe("disabled");
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.context).toMatchObject({
      inputTokens: 123,
      peakInputTokens: 123,
      measurement: "provider_count",
      limitSource: "unknown",
      requestIteration: 1,
    });
    expect(end.payload.context?.contextWindowTokens).toBeUndefined();
  });

  it.each([
    ["under", 3_999, "end_turn", 1],
    ["equal", 4_000, "end_turn", 1],
    ["over", 4_001, "error", 0],
  ] as const)(
    "enforces the configured context boundary when the count is %s",
    async (_label, count, expectedStop, expectedCreates) => {
      const fetchMock = routedFetch(
        [jsonResponse({ input_tokens: count })],
        [
          sseResponse([
            { type: "response.output_text.delta", delta: "ok" },
            { type: "response.completed", response: { id: "r", usage: {} } },
          ]),
        ],
      );
      globalThis.fetch = fetchMock;
      const backend = new OpenAIResponsesBackend({
        baseUrl: "http://localhost:18083",
        model: "o1-pro",
        modelLimits: { contextWindowTokens: 5_000, maxOutputTokens: 1_000 },
        contextSafetyMarginTokens: 0,
      });

      const events = await collect(backend.runTurn(baseInput()));

      const creates = fetchMock.mock.calls.filter(
        ([url]) => !String(url).endsWith("/input_tokens"),
      );
      expect(creates).toHaveLength(expectedCreates);
      const end = events.at(-1);
      if (end?.type !== "agent.message.end") throw new Error("expected message end");
      expect(end.payload.stopReason).toBe(expectedStop);
      if (expectedStop === "error") {
        expect(end.payload.failure).toMatchObject({
          code: "context_window_exceeded",
          retryable: false,
        });
      }
    },
  );

  it("publishes the configured input-only ceiling on a Responses preflight failure", async () => {
    const fetchMock = routedFetch([jsonResponse({ input_tokens: 5_001 })], []);
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      modelLimits: { maxInputTokens: 5_000, maxOutputTokens: 1_000 },
      contextSafetyMarginTokens: 0,
    });

    const events = await collect(backend.runTurn(baseInput()));

    expect(fetchMock).toHaveBeenCalledOnce();
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.context).toMatchObject({
      inputTokens: 5_001,
      peakInputTokens: 5_001,
      maxInputTokens: 5_000,
      measurement: "provider_count",
      limitSource: "configured",
    });
    expect(end.payload.context?.contextWindowTokens).toBeUndefined();
  });

  it("counts chained tool input and blocks growth before the second model request", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ input_tokens: 100 }), jsonResponse({ input_tokens: 4_901 })],
      [
        sseResponse([
          {
            type: "response.output_item.added",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: '{"query":"x"}',
            },
          },
          {
            type: "response.completed",
            response: { id: "resp_1", usage: { input_tokens: 100, output_tokens: 5 } },
          },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      modelLimits: { contextWindowTokens: 5_000, maxOutputTokens: 100 },
      contextSafetyMarginTokens: 0,
    });
    const events = await collect(
      backend.runTurn(
        baseInput({
          tools: [
            fakeToolHandle("search_documents", () => ({
              kind: "search.results",
              query: "x",
              durationMs: 1,
              results: [],
            })),
          ],
        }),
      ),
    );

    const creates = fetchMock.mock.calls.filter(([url]) => !String(url).endsWith("/input_tokens"));
    expect(creates).toHaveLength(1);
    const secondCountBody = JSON.parse((fetchMock.mock.calls[2]![1] as { body: string }).body);
    expect(secondCountBody.previous_response_id).toBe("resp_1");
    expect(secondCountBody.input[0]).toMatchObject({
      type: "function_call_output",
      call_id: "call_1",
    });
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.context).toMatchObject({
      inputTokens: 4_901,
      peakInputTokens: 4_901,
      requestIteration: 2,
    });
  });

  it("caches an unsupported input-count endpoint and continues without truncation", async () => {
    const fetchMock = routedFetch(
      [jsonResponse({ error: { message: "not found" } }, 404)],
      [
        sseResponse([
          {
            type: "response.output_item.added",
            item: {
              id: "fc_1",
              type: "function_call",
              call_id: "call_1",
              name: "search_documents",
              arguments: '{"query":"x"}',
            },
          },
          { type: "response.completed", response: { id: "resp_1", usage: {} } },
        ]),
        sseResponse([
          { type: "response.output_text.delta", delta: "done" },
          { type: "response.completed", response: { id: "resp_2", usage: {} } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const events = await collect(
      newBackend().runTurn(
        baseInput({
          tools: [
            fakeToolHandle("search_documents", () => ({
              kind: "search.results",
              query: "x",
              durationMs: 1,
              results: [],
            })),
          ],
        }),
      ),
    );

    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/responses/input_tokens")),
    ).toHaveLength(1);
    expect(textOf(events)).toBe("done");
  });

  it("clears stale current input when counting is transiently unavailable before a reactive overflow", async () => {
    let countCalls = 0;
    let createCalls = 0;
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/responses/input_tokens")) {
        countCalls++;
        return countCalls === 1
          ? Promise.resolve(jsonResponse({ input_tokens: 100 }))
          : Promise.reject(new Error("count endpoint reset"));
      }
      createCalls++;
      return Promise.resolve(
        createCalls === 1
          ? sseResponse([
              {
                type: "response.output_item.added",
                item: {
                  id: "fc_1",
                  type: "function_call",
                  call_id: "call_1",
                  name: "search_documents",
                  arguments: '{"query":"x"}',
                },
              },
              {
                type: "response.completed",
                response: { id: "resp_1", usage: { input_tokens: 100, output_tokens: 5 } },
              },
            ])
          : jsonResponse(
              {
                error: {
                  type: "invalid_request_error",
                  code: "context_length_exceeded",
                  message: "maximum context length exceeded",
                },
              },
              400,
            ),
      );
    });
    globalThis.fetch = fetchMock;
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      modelLimits: { contextWindowTokens: 5_000, maxOutputTokens: 100 },
      contextSafetyMarginTokens: 0,
    });
    const events = await collect(
      backend.runTurn(
        baseInput({
          tools: [
            fakeToolHandle("search_documents", () => ({
              kind: "search.results",
              query: "x",
              durationMs: 1,
              results: [],
            })),
          ],
        }),
      ),
    );

    expect(countCalls).toBe(2);
    expect(createCalls).toBe(2);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.code).toBe("context_window_exceeded");
    expect(end.payload.context).toMatchObject({
      peakInputTokens: 100,
      measurement: "unknown",
      requestIteration: 2,
    });
    expect(end.payload.context?.inputTokens).toBeUndefined();
  });

  it("preserves partial text when a structured stream error reports context overflow", async () => {
    const secret = "private echoed provider text";
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.output_text.delta", delta: "partial" },
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            code: "context_length_exceeded",
            message: `maximum context length exceeded: ${secret}`,
          },
        },
      ]),
    );
    const events = await collect(newBackend().runTurn(baseInput()));
    expect(textOf(events)).toBe("partial");
    const error = events.find((event) => event.type === "agent.error");
    if (error?.type !== "agent.error") throw new Error("expected agent error");
    expect(error.payload.code).toBe("context_window_exceeded");
    expect(error.payload.message).not.toContain(secret);
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.failure?.retryable).toBe(false);
  });

  it("uses the last cumulative usage event for a Responses request", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "response.output_text.delta", delta: "ok" },
        {
          type: "response.completed",
          response: { id: "r", usage: { input_tokens: 100, output_tokens: 50 } },
        },
        {
          type: "response.completed",
          response: { id: "r", usage: { input_tokens: 90, output_tokens: 40 } },
        },
      ]),
    );
    const events = await collect(newBackend().runTurn(baseInput()));
    const end = events.at(-1);
    if (end?.type !== "agent.message.end") throw new Error("expected message end");
    expect(end.payload.usage).toEqual({
      inputTokens: 90,
      outputTokens: 40,
      cacheReadTokens: 0,
    });
    expect(end.payload.context).toMatchObject({
      inputTokens: 90,
      peakInputTokens: 100,
      measurement: "provider_reported",
    });
  });

  it.each([
    ["max_output_tokens", "max_tokens", "output_truncated", false],
    // A filter judged this turn's own content; retrying it later changes nothing.
    ["content_filter", "error", "http_response_incomplete", false],
    ["a_future_reason", "error", "http_response_incomplete", true],
  ] as const)(
    "classifies incomplete reason %s",
    async (reason, stopReason, failureCode, retryable) => {
      globalThis.fetch = vi.fn().mockImplementation(() =>
        Promise.resolve(
          sseResponse([
            {
              type: "response.incomplete",
              response: { id: "r", incomplete_details: { reason }, usage: {} },
            },
          ]),
        ),
      );
      const backend = new OpenAIResponsesBackend({
        baseUrl: "http://localhost:18083",
        model: "o1-pro",
        modelLimits: { maxOutputTokens: 4_096 },
      });
      const events = await collect(backend.runTurn(baseInput()));
      const end = events.at(-1);
      if (end?.type !== "agent.message.end") throw new Error("expected message end");
      expect(end.payload.stopReason).toBe(stopReason);
      expect(end.payload.failure).toMatchObject({ code: failureCode, retryable });
      if (failureCode === "http_response_incomplete") {
        expect(end.payload.failure?.provider).toEqual({ code: reason });
      }
    },
  );

  it("emits canceled and never calls fetch when the signal is already aborted", async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const events = await collect(newBackend().runTurn(baseInput(), AbortSignal.abort()));
    expect(fetchMock).not.toHaveBeenCalled();
    const end = events.find((e) => e.type === "agent.message.end");
    expect((end!.payload as { stopReason: string }).stopReason).toBe("canceled");
  });

  it("reports cancellation while a request is pending without an agent error", async () => {
    const controller = new AbortController();
    globalThis.fetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      const requestSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        requestSignal?.addEventListener("abort", () => reject(requestSignal.reason), {
          once: true,
        });
        controller.abort();
      });
    });

    const events = await collect(newBackend().runTurn(baseInput(), controller.signal));
    expect(events.some((event) => event.type === "agent.error")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it("distinguishes the model request deadline from a connection failure", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    let responseRequests = 0;
    globalThis.fetch = vi.fn((input, init) => {
      if (String(input).endsWith("/input_tokens")) {
        return Promise.resolve(jsonResponse({ error: "unsupported" }, 404));
      }
      responseRequests += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        // The deadline expires with fetch pending, after the mock is listening.
        deadline.abort(new DOMException("Request deadline expired", "TimeoutError"));
      });
    });
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      timeoutMs: 5,
    });

    const events = await collect(backend.runTurn(baseInput()));
    expect(timeout).toHaveBeenCalled();
    expect(responseRequests).toBe(1);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: {
        stopReason: "error",
        failure: { code: "http_request_timeout", retryable: true },
      },
    });
  });

  it("reports cancellation while a response stream is open without an agent error", async () => {
    const controller = new AbortController();
    let requestCount = 0;
    globalThis.fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/input_tokens")) {
        return Promise.resolve(jsonResponse({ error: "unsupported" }, 404));
      }
      requestCount += 1;
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(
            encoder.encode(
              `event: response.reasoning_summary_text.delta\ndata: ${JSON.stringify({ type: "response.reasoning_summary_text.delta", delta: "thinking" })}\n\n`,
            ),
          );
          init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), {
            once: true,
          });
          queueMicrotask(() => controller.abort());
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );
    });

    const events = await collect(newBackend().runTurn(baseInput(), controller.signal));
    expect(requestCount).toBe(1);
    expect(events.some((event) => event.type === "agent.error")).toBe(false);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { stopReason: "canceled" },
    });
  });

  it("types a deadline that expires after streaming headers arrive", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    let responseRequests = 0;
    let bodyRead = false;
    globalThis.fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/input_tokens")) {
        return Promise.resolve(jsonResponse({ error: "unsupported" }, 404));
      }
      responseRequests += 1;
      const body = new ReadableStream<Uint8Array>(
        {
          start(stream) {
            init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), {
              once: true,
            });
          },
          pull() {
            bodyRead = true;
            deadline.abort(new DOMException("Request deadline expired", "TimeoutError"));
          },
        },
        // No eager prefetch: only the backend's reader can trigger the deadline.
        { highWaterMark: 0 },
      );
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );
    });
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      timeoutMs: 5,
    });
    const events = await collect(backend.runTurn(baseInput()));
    expect(timeout).toHaveBeenCalled();
    expect(responseRequests).toBe(1);
    expect(bodyRead).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { failure: { code: "http_request_timeout" } },
    });
  });

  it("types a deadline while reading a rejected response body", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    let responseRequests = 0;
    let bodyRead = false;
    globalThis.fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/input_tokens")) {
        return Promise.resolve(jsonResponse({ error: "unsupported" }, 404));
      }
      responseRequests += 1;
      const body = new ReadableStream<Uint8Array>(
        {
          start(stream) {
            init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason), {
              once: true,
            });
          },
          pull() {
            bodyRead = true;
            deadline.abort(new DOMException("Request deadline expired", "TimeoutError"));
          },
        },
        { highWaterMark: 0 },
      );
      return Promise.resolve(
        new Response(body, { status: 503, headers: { "Content-Type": "application/json" } }),
      );
    });
    const backend = new OpenAIResponsesBackend({
      baseUrl: "http://localhost:18083",
      model: "o1-pro",
      timeoutMs: 5,
    });
    const events = await collect(backend.runTurn(baseInput()));
    expect(timeout).toHaveBeenCalled();
    expect(responseRequests).toBe(1);
    expect(bodyRead).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "agent.message.end",
      payload: { failure: { code: "http_request_timeout" } },
    });
  });

  it("parses an SSE frame split across stream chunks", async () => {
    // Encode one full text+completed stream, then split the bytes mid-frame so
    // the line buffer must stitch a `data:` JSON across two reads.
    const frames = [
      { type: "response.created", response: { id: "r" } },
      { type: "response.output_text.delta", delta: "Hello world" },
      {
        type: "response.completed",
        response: { id: "r", usage: { input_tokens: 1, output_tokens: 1 } },
      },
    ];
    const full = frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join("");
    const bytes = new TextEncoder().encode(full);
    const mid = Math.floor(bytes.length / 2);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, mid));
        controller.enqueue(bytes.slice(mid));
        controller.close();
      },
    });
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      );
    const events = await collect(newBackend().runTurn(baseInput()));
    expect(textOf(events)).toBe("Hello world");
  });
});

describe("model context serialization", () => {
  it("projects historical tool evidence without mutating canonical history", () => {
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    const { instructions, input } = convertHistoryToResponsesInput(
      [{ role: "user", parts: [{ kind: "tool_result", toolCallId: "call-model", result }] }],
      "next",
      "Use the supplied evidence.",
    );
    expect(instructions).toBe("Use the supplied evidence.");
    const output = input.find((item) => "type" in item && item.type === "function_call_output");
    if (!output || !("output" in output)) throw new Error("Expected historical tool output");
    expect(JSON.parse(output.output).results[0].provenance).toEqual(
      result.results[0]!.provenance!.modelContext,
    );
    expect(JSON.stringify(result)).toBe(canonical);
  });
  it("projects live tool output while retaining the canonical emitted event", async () => {
    const result = searchModelContextResult();
    const canonical = JSON.stringify(result);
    const fetchMock = routedFetch(
      [jsonResponse({ error: { message: "not supported" } }, 404)],
      [
        sseResponse([
          { type: "response.created", response: { id: "resp-model-1" } },
          {
            type: "response.output_item.done",
            item: {
              id: "fc-model",
              type: "function_call",
              call_id: "call-model",
              name: "search_documents",
              arguments: '{"query":"agreement"}',
            },
          },
          { type: "response.completed", response: { id: "resp-model-1" } },
        ]),
        sseResponse([
          { type: "response.created", response: { id: "resp-model-2" } },
          { type: "response.output_text.delta", delta: "Done." },
          { type: "response.completed", response: { id: "resp-model-2" } },
        ]),
      ],
    );
    globalThis.fetch = fetchMock;
    const events = await collect(
      new OpenAIResponsesBackend({
        baseUrl: "http://localhost:18083",
        model: "test",
        apiKey: "test",
      }).runTurn(baseInput({ tools: [fakeToolHandle("search_documents", () => result)] })),
    );
    const body = JSON.parse((fetchMock.mock.calls[2]![1] as RequestInit).body as string);
    expect(JSON.parse(body.input[0].output).results[0].provenance).toEqual(
      result.results[0]!.provenance!.modelContext,
    );
    expect(events.find((event) => event.type === "agent.tool.result")?.payload.result).toEqual(
      result,
    );
    expect(JSON.stringify(result)).toBe(canonical);
  });
});
