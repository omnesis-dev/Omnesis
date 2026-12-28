// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { HttpCompleter, UnreadableReplyError } from "./http-completer.js";

// The inference URL policy resolves every hostname before a request. Answer
// from a fixed table so the remote-endpoint cases never wait on real DNS.
vi.mock("node:dns/promises", () => ({
  default: {
    lookup: async (hostname: string) =>
      hostname === "localhost"
        ? [{ address: "127.0.0.1", family: 4 }]
        : [{ address: "93.184.215.14", family: 4 }],
  },
}));

const FAKE_URL = "http://localhost:55555";
const FAKE_MODEL = "test-model";

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
});

function mockFetch(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): void {
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handler(url, init ?? {});
  }) as typeof globalThis.fetch;
}

function completionResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

// ── Success path ─────────────────────────────────────────────────────

describe("HttpCompleter.complete — success", () => {
  it("uses Responses and nested reasoning effort on OpenAI's official endpoint", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    mockFetch((url, init) => {
      capturedUrl = url;
      capturedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          output: [{ content: [{ type: "output_text", text: "verified answer" }] }],
          usage: { input_tokens: 12, output_tokens: 7 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const completer = new HttpCompleter({
      baseUrl: "https://api.openai.com",
      model: "gpt-5.6-luna",
      allowRemoteInference: true,
      modelControls: {
        providerId: "openai",
        source: "models.dev",
        reasoning: true,
        controls: [
          {
            key: "reasoningEffort",
            type: "enum",
            label: "Reasoning effort",
            values: ["low", "high"],
          },
        ],
        logoUrl: "/model-logos/openai.svg",
      },
      modelBehavior: { reasoningEffort: "low" },
    });

    await expect(completer.completeWithUsage("invented prompt")).resolves.toEqual({
      text: "verified answer",
      usage: { promptTokens: 12, completionTokens: 7 },
    });
    expect(capturedUrl).toBe("https://api.openai.com/v1/responses");
    expect(capturedBody).toMatchObject({
      model: "gpt-5.6-luna",
      input: "invented prompt",
      max_output_tokens: 2048,
      reasoning: { effort: "low" },
    });
    expect(capturedBody.reasoning_effort).toBeUndefined();
  });

  it.each([
    [
      "chat-completions",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } },
              { type: "text", text: "describe" },
            ],
          },
        ],
      },
    ],
    [
      "responses",
      {
        input: [
          {
            role: "user",
            content: [
              { type: "input_image", image_url: "data:image/jpeg;base64,AQID" },
              { type: "input_text", text: "describe" },
            ],
          },
        ],
      },
    ],
  ] as const)("sends pictures inline over %s", async (protocol, expected) => {
    let body: unknown;
    mockFetch((_url, init) => {
      body = JSON.parse(init.body as string);
      return protocol === "responses"
        ? new Response(JSON.stringify({ output_text: "a pier" }))
        : completionResponse("a pier");
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL, protocol });
    await expect(
      completer.complete("describe", {
        images: [{ bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" }],
      }),
    ).resolves.toBe("a pier");
    expect(body).toMatchObject(expected);
  });

  it("honors an explicitly pinned chat-completions protocol on OpenAI", async () => {
    let capturedUrl = "";
    mockFetch((url) => {
      capturedUrl = url;
      return completionResponse("pinned answer");
    });
    const completer = new HttpCompleter({
      baseUrl: "https://api.openai.com",
      model: "gpt-5.6-luna",
      protocol: "chat-completions",
      allowRemoteInference: true,
      modelControls: {
        providerId: "openai",
        source: "models.dev",
        reasoning: true,
        controls: [
          {
            key: "reasoningEffort",
            type: "enum",
            label: "Reasoning effort",
            values: ["low", "high"],
          },
        ],
        logoUrl: "/model-logos/openai.svg",
      },
      modelBehavior: { reasoningEffort: "low" },
    });

    await expect(completer.complete("invented prompt")).resolves.toBe("pinned answer");
    expect(capturedUrl).toBe("https://api.openai.com/v1/chat/completions");
  });

  it("sends saved provider-native reasoning fields on a completion role and preserves them on retry", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch((_url, init) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>);
      return bodies.length === 1
        ? new Response("unsupported max_tokens", { status: 400 })
        : completionResponse("verified answer");
    });
    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: "gpt-example",
      modelControls: {
        providerId: "openai",
        source: "models.dev",
        reasoning: true,
        controls: [
          {
            key: "reasoningEffort",
            type: "enum",
            label: "Reasoning effort",
            values: ["low", "high"],
          },
        ],
        logoUrl: "/model-logos/openai.svg",
      },
      modelBehavior: { reasoningEffort: "high" },
    });
    expect(await completer.complete("invented prompt")).toBe("verified answer");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.reasoning_effort).toBe("high");
    expect(bodies[1]?.reasoning_effort).toBe("high");
    expect(bodies[1]?.max_completion_tokens).toBe(2048);
  });

  it("sends the correct request shape and extracts content", async () => {
    let capturedUrl = "";
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};
    let capturedMethod = "";

    mockFetch((url, init) => {
      capturedUrl = url;
      capturedMethod = init.method ?? "";
      capturedHeaders = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
      capturedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      return completionResponse("completion text");
    });

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    const result = await completer.complete("tell me about X");

    expect(result).toBe("completion text");
    expect(capturedUrl).toBe(`${FAKE_URL}/v1/chat/completions`);
    expect(capturedMethod).toBe("POST");
    expect(capturedHeaders["Content-Type"]).toBe("application/json");
    expect(capturedBody.model).toBe(FAKE_MODEL);
    expect(capturedBody.messages).toEqual([{ role: "user", content: "tell me about X" }]);
    expect(capturedBody.max_tokens).toBe(150);
    expect(capturedBody.temperature).toBe(0.3);
    // stop should not be present when not provided
    expect(capturedBody.stop).toBeUndefined();
  });

  it("passes custom maxTokens, temperature, and stop sequences", async () => {
    let capturedBody: Record<string, unknown> = {};

    mockFetch((_url, init) => {
      capturedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      return completionResponse("ok");
    });

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    await completer.complete("query", {
      maxTokens: 300,
      temperature: 0.7,
      stop: ["\n", "###"],
    });

    expect(capturedBody.max_tokens).toBe(300);
    expect(capturedBody.temperature).toBe(0.7);
    expect(capturedBody.stop).toEqual(["\n", "###"]);
  });

  it("returns empty string when choices are empty", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ choices: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    const result = await completer.complete("query");
    expect(result).toBe("");
  });

  it("sends Authorization header when apiKey is provided", async () => {
    let capturedHeaders: Record<string, string> = {};

    mockFetch((_url, init) => {
      capturedHeaders = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
      return completionResponse("ok");
    });

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
      apiKey: "sk-test-key",
    });

    await completer.complete("query");
    expect(capturedHeaders["Authorization"]).toBe("Bearer sk-test-key");
  });

  it("does not send Authorization header when apiKey is omitted", async () => {
    let capturedHeaders: Record<string, string> = {};

    mockFetch((_url, init) => {
      capturedHeaders = Object.fromEntries(Object.entries(init.headers as Record<string, string>));
      return completionResponse("ok");
    });

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    await completer.complete("query");
    expect(capturedHeaders["Authorization"]).toBeUndefined();
  });

  it("strips trailing slashes from the base URL", async () => {
    let capturedUrl = "";

    mockFetch((url) => {
      capturedUrl = url;
      return completionResponse("ok");
    });

    const completer = new HttpCompleter({
      baseUrl: "http://localhost:8000///",
      model: FAKE_MODEL,
    });

    await completer.complete("query");
    expect(capturedUrl).toBe("http://localhost:8000/v1/chat/completions");
  });
});

// ── Error handling ───────────────────────────────────────────────────

describe("HttpCompleter.complete — errors", () => {
  it("throws with a descriptive message on non-OK HTTP status", async () => {
    mockFetch(() => new Response("Internal Server Error", { status: 500 }));

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    await expect(completer.complete("query")).rejects.toThrow(/HTTP completer 500/);
  });

  it("does not leak the upstream response body into the error (SEC-16)", async () => {
    // The prompt carries the user's query; a hostile/misconfigured backend can
    // echo it back in its error body. The thrown (and logged) error must report
    // only metadata — status, model, byte length, content-type — never the body.
    const echoed = "detailed error echoing the private query back";
    mockFetch(() => new Response(echoed, { status: 422 }));

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    const err = await completer.complete("query").then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err?.message).not.toContain(echoed);
    // ...but still carries the status and model for diagnostics.
    expect(err?.message).toMatch(/HTTP completer 422/);
  });

  it("propagates network errors", async () => {
    mockFetch(() => {
      throw new Error("Connection refused");
    });

    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });

    await expect(completer.complete("query")).rejects.toThrow(/Connection refused/);
  });
});

// ── Answering without thinking ───────────────────────────────────────

describe("HttpCompleter.complete — withoutThinking", () => {
  const quiet = { withoutThinking: true };
  const answering = (status: (body: Record<string, unknown>) => number) => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch((_url, init) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      bodies.push(body);
      return status(body) === 200
        ? completionResponse("ok")
        : new Response("no", { status: status(body) });
    });
    return bodies;
  };

  it("asks the server for no thinking, and only when told to", async () => {
    const bodies = answering(() => 200);
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await completer.complete("query", quiet);
    await completer.complete("query");
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", undefined]);
  });

  it.each([400, 422])(
    "asks again as usual when the server refuses that with %i, and remembers",
    async (status) => {
      const bodies = answering((body) => ("reasoning_effort" in body ? status : 200));
      const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
      expect(await completer.complete("query", quiet)).toBe("ok");
      expect(await completer.complete("query", quiet)).toBe("ok");
      expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", undefined, undefined]);
      expect(bodies[1]).toMatchObject({ max_tokens: 150, temperature: 0.3 });
    },
  );

  it("sends a later refusal once from a server that took it before", async () => {
    let refuses = false;
    const bodies = answering(() => (refuses ? 422 : 200));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await completer.complete("query", quiet);
    refuses = true;
    await expect(completer.complete("query", quiet)).rejects.toThrow();
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", "none"]);
  });

  it("still reaches a model that takes neither that nor max_tokens", async () => {
    const bodies = answering((body) => ("max_tokens" in body ? 400 : 200));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    expect(await completer.complete("query", quiet)).toBe("ok");
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).not.toHaveProperty("reasoning_effort");
  });

  it("leaves a reasoning setting the owner chose as it is", async () => {
    const bodies = answering(() => 200);
    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
      modelControls: {
        providerId: "openai",
        source: "models.dev",
        reasoning: true,
        controls: [
          {
            key: "reasoningEffort",
            type: "enum",
            label: "Reasoning effort",
            values: ["low", "high"],
          },
        ],
        logoUrl: "/model-logos/openai.svg",
      },
      modelBehavior: { reasoningEffort: "high" },
    });
    await completer.complete("query", quiet);
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["high"]);
  });
});

// ── Reasoning-model parameter retry ──────────────────────────────────

describe("HttpCompleter.complete — 400 retry", () => {
  it("retries once with max_completion_tokens and no temperature on a 400", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch((_url, init) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      bodies.push(body);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens'" } }),
          { status: 400 },
        );
      }
      return completionResponse("completion after retry");
    });

    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    const result = await completer.complete("query", { stop: ["###"] });

    expect(result).toBe("completion after retry");
    expect(bodies).toHaveLength(2);
    // First attempt: the preferred shape.
    expect(bodies[0].max_tokens).toBe(150);
    expect(bodies[0].temperature).toBe(0.3);
    expect(bodies[0].stop).toEqual(["###"]);
    // Retry: the reasoning-model-safe shape, with a budget large enough to fit
    // hidden reasoning tokens before the visible answer.
    expect(bodies[1].max_completion_tokens).toBe(2048);
    expect(bodies[1].max_tokens).toBeUndefined();
    expect(bodies[1].temperature).toBeUndefined();
    expect(bodies[1].stop).toBeUndefined();
  });

  it("re-issues with a larger budget when a 200 returns empty content + finish_reason length", async () => {
    const bodies: Record<string, unknown>[] = [];
    mockFetch((_url, init) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>);
      if (bodies.length === 1) {
        // Reasoning model accepted the request but spent the whole budget on
        // hidden chain-of-thought: empty content, finish_reason "length".
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "length" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return completionResponse("completion after budget bump");
    });

    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    const result = await completer.complete("query");

    expect(result).toBe("completion after budget bump");
    expect(bodies).toHaveLength(2);
    expect(bodies[1].max_completion_tokens).toBe(2048);
  });

  it.each([
    ["chat-completions", { choices: [{ message: { content: "" }, finish_reason: "length" }] }],
    ["responses", { status: "incomplete", output: [] }],
  ] as const)("says when the output budget ran out over %s", async (protocol, reply) => {
    mockFetch(() => new Response(JSON.stringify(reply), { status: 200 }));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL, protocol });
    await expect(completer.completeWithUsage("query")).resolves.toMatchObject({
      text: "",
      truncated: true,
    });
  });

  it("does not re-issue on a normal empty-but-stopped response", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await completer.complete("query");
    expect(calls).toBe(1);
  });

  it("strips inline <think>…</think> reasoning from the returned content", async () => {
    mockFetch(() => completionResponse("<think>let me reason</think>SUBJECT: cats"));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    const result = await completer.complete("query");
    expect(result).toBe("SUBJECT: cats");
  });

  it("honors a custom apiPathPrefix in the request URL", async () => {
    let capturedUrl = "";
    mockFetch((url) => {
      capturedUrl = url;
      return completionResponse("ok");
    });
    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
      apiPathPrefix: "/v1beta/openai",
    });
    await completer.complete("query");
    expect(capturedUrl).toBe(`${FAKE_URL}/v1beta/openai/chat/completions`);
  });

  it("does not retry when the first attempt succeeds", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return completionResponse("ok");
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await completer.complete("query");
    expect(calls).toBe(1);
  });

  it("throws when both the primary request and the retry 400", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return new Response("bad request", { status: 400 });
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await expect(completer.complete("query")).rejects.toThrow(/HTTP completer 400/);
    expect(calls).toBe(2);
  });

  it("does not retry on non-400 errors", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return new Response("server error", { status: 500 });
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await expect(completer.complete("query")).rejects.toThrow(/HTTP completer 500/);
    expect(calls).toBe(1);
  });

  it("retries a rate limit twice before succeeding", async () => {
    vi.useFakeTimers();
    let calls = 0;
    mockFetch(() => {
      calls++;
      return calls < 3 ? new Response("limited", { status: 429 }) : completionResponse("ok");
    });
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    const pending = completer.complete("query");
    await vi.waitFor(() => expect(calls).toBe(1));
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.waitFor(() => expect(calls).toBe(2));
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toBe("ok");
    expect(calls).toBe(3);
  });
});

// ── Metadata ─────────────────────────────────────────────────────────

describe("HttpCompleter metadata", () => {
  it("exposes name and modelId", () => {
    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: "my-model-id",
    });
    expect(completer.name).toBe("http");
    expect(completer.modelId).toBe("my-model-id");
  });

  it("dispose resolves without error", async () => {
    const completer = new HttpCompleter({
      baseUrl: FAKE_URL,
      model: FAKE_MODEL,
    });
    await expect(completer.dispose()).resolves.toBeUndefined();
  });
});

describe("HttpCompleter caller cancellation", () => {
  it("does not fetch for an already canceled caller", async () => {
    mockFetch(() => completionResponse("unused"));
    const signal = AbortSignal.abort(new Error("caller stopped"));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await expect(completer.complete("invented", { signal })).rejects.toThrow("caller stopped");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(["chat-completions", "responses"] as const)(
    "cancels an active %s request",
    async (protocol) => {
      const controller = new AbortController();
      let received: AbortSignal | null | undefined;
      mockFetch(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            received = init.signal;
            received?.addEventListener("abort", () => reject(received?.reason), { once: true });
          }),
      );
      const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL, protocol });
      const pending = expect(
        completer.complete("invented", { signal: controller.signal }),
      ).rejects.toThrow("caller stopped");
      await vi.waitFor(() => expect(received).toBeDefined());
      controller.abort(new Error("caller stopped"));
      await pending;
      expect(received?.aborted).toBe(true);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it.each([400, 200, 429])(
    "does not begin a retry after cancellation at HTTP %s",
    async (status) => {
      const controller = new AbortController();
      mockFetch(() => {
        controller.abort(new Error("caller stopped"));
        return new Response(
          JSON.stringify(
            status === 200
              ? { choices: [{ message: { content: "" }, finish_reason: "length" }] }
              : { error: { message: "max_tokens is unsupported; use max_completion_tokens" } },
          ),
          { status, headers: { "Content-Type": "application/json", "Retry-After": "1" } },
        );
      });
      const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
      await expect(completer.complete("invented", { signal: controller.signal })).rejects.toThrow(
        "caller stopped",
      );
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    },
  );
});

it("cancels a rate-limit backoff without issuing the next request", async () => {
  vi.useFakeTimers();
  mockFetch(() => new Response("{}", { status: 429, headers: { "Retry-After": "1" } }));
  const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
  const controller = new AbortController();
  const checking = expect(
    completer.complete("invented", { signal: controller.signal }),
  ).rejects.toThrow("caller stopped");
  await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(10);
  controller.abort(new Error("caller stopped"));
  await checking;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

describe("a successful reply about pictures that is not a completion", () => {
  const images = [{ bytes: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" }];
  const reply = (body: string, headers: Record<string, string> = {}) => {
    mockFetch(() => new Response(body, { status: 200, headers }));
    return new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL }).complete("invented", {
      images,
    });
  };

  it("is no text for a request without pictures", async () => {
    mockFetch(() => new Response("{}", { status: 200 }));
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    expect(await completer.complete("invented")).toBe("");
  });

  it.each([
    ["not JSON", "<html>busy</html>"],
    ["nothing at all", ""],
    ["null", "null"],
    ["a list", "[]"],
    ["an object without choices", "{}"],
    [
      "text that is not text",
      JSON.stringify({ choices: [{ message: { content: { text: "hello" } } }] }),
    ],
  ])("is an error, not an empty answer: %s", async (_name, body) => {
    await expect(reply(body)).rejects.toBeInstanceOf(UnreadableReplyError);
  });

  it("is not read to its end when it is huge", async () => {
    let sent = 0;
    mockFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              sent += 1;
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          }),
        ),
    );
    const completer = new HttpCompleter({ baseUrl: FAKE_URL, model: FAKE_MODEL });
    await expect(completer.complete("invented", { images })).rejects.toBeInstanceOf(
      UnreadableReplyError,
    );
    expect(sent).toBeLessThan(10);
  });

  it("is the error it carries, with how long the server asked to wait", async () => {
    const body = JSON.stringify({ error: { code: 429, message: "invented limit" } });
    await expect(reply(body, { "Retry-After": "90" })).rejects.toMatchObject({
      status: 429,
      retryAfterMs: 90_000,
    });
  });
});
