// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  AnthropicOneShot,
  AnthropicTemperature,
  applyShape,
  BETWEEN_TOOLS_THINKING,
  NO_THINKING,
  oneShotShape,
  samplingClient,
  THINKING_HEADROOM_TOKENS,
  withTemperature,
} from "./anthropic-messages.js";

const request = {
  model: "example-model",
  max_tokens: 16,
  thinking: NO_THINKING,
  messages: [{ role: "user" as const, content: "hello" }],
};

describe("withTemperature", () => {
  it("adds the sampling temperature to the request body", () => {
    expect(withTemperature(request, 0.3)).toEqual({ ...request, temperature: 0.3 });
  });

  it("keeps a zero temperature", () => {
    expect(withTemperature(request, 0)).toMatchObject({ temperature: 0 });
  });

  it("returns the request untouched when there is no temperature", () => {
    expect(withTemperature(request, undefined)).toBe(request);
  });
});

describe("a temperature through the real SDK client", () => {
  /** A client whose requests are recorded and answered by `reply`. */
  function recordingClient(reply: (body: Record<string, unknown>) => Response) {
    const sent: { version: string | null; body: Record<string, unknown> }[] = [];
    const client = samplingClient({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push({ version: new Headers(init?.headers).get("anthropic-version"), body });
        return reply(body);
      },
    });
    return { client, sent };
  }

  const answer = () =>
    Response.json({
      id: "msg_example",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });

  it("is sent on the API version that accepts it", async () => {
    const { client, sent } = recordingClient(answer);

    await client.messages.create(withTemperature(request, 0));

    expect(sent).toEqual([
      { version: "2023-06-01", body: expect.objectContaining({ temperature: 0 }) },
    ]);
  });

  it("is dropped after a model refuses it", async () => {
    const { client, sent } = recordingClient((body) =>
      "temperature" in body
        ? Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message: "`temperature` is deprecated for this model.",
              },
            },
            { status: 400 },
          )
        : answer(),
    );
    const sampling = new AnthropicTemperature();
    const call = () =>
      sampling.send(0, (temperature) =>
        client.messages.create(withTemperature(request, temperature)),
      );

    await call();
    await call();

    expect(sent.map(({ body }) => body.temperature)).toEqual([0, undefined, undefined]);
  });
});

describe("the shape of a one-shot request, from the model's reported capabilities", () => {
  const types = (accepted: { betweenTools?: boolean; disabled?: boolean }) => ({
    adaptive: true,
    enabled: false,
    betweenTools: accepted.betweenTools ?? false,
    disabled: accepted.disabled ?? false,
  });

  it("is unknown without reported thinking types", () => {
    expect(oneShotShape(undefined)).toBeUndefined();
    expect(oneShotShape({ effortLevels: ["low"] })).toBeUndefined();
  });

  it("turns thinking off with disabled where the model accepts it", () => {
    expect(oneShotShape({ thinkingTypes: types({ disabled: true, betweenTools: true }) })).toEqual({
      thinking: NO_THINKING,
    });
  });

  it("turns thinking off with between_tools where disabled is refused", () => {
    expect(oneShotShape({ thinkingTypes: types({ betweenTools: true }) })).toEqual({
      thinking: BETWEEN_TOOLS_THINKING,
    });
  });

  it("leaves thinking on at the lowest effort, with headroom, where nothing turns it off", () => {
    expect(
      oneShotShape({ thinkingTypes: types({}), effortLevels: ["low", "medium", "high"] }),
    ).toEqual({ effort: "low", minMaxTokens: THINKING_HEADROOM_TOKENS });
  });

  it("sends no effort to a thinking model that takes no low effort, or whose levels are unknown", () => {
    const headroomOnly = { minMaxTokens: THINKING_HEADROOM_TOKENS };
    expect(oneShotShape({ thinkingTypes: types({}), effortLevels: [] })).toEqual(headroomOnly);
    expect(oneShotShape({ thinkingTypes: types({}), effortLevels: ["high"] })).toEqual(
      headroomOnly,
    );
    expect(oneShotShape({ thinkingTypes: types({}) })).toEqual(headroomOnly);
  });
});

describe("applyShape", () => {
  const base = { model: "example-model", max_tokens: 64, messages: request.messages };

  it("sets thinking and effort and raises max_tokens to the headroom", () => {
    expect(
      applyShape(base, {
        thinking: BETWEEN_TOOLS_THINKING,
        effort: "low",
        minMaxTokens: THINKING_HEADROOM_TOKENS,
      }),
    ).toEqual({
      ...base,
      max_tokens: THINKING_HEADROOM_TOKENS,
      thinking: BETWEEN_TOOLS_THINKING,
      output_config: { effort: "low" },
    });
  });

  it("keeps a larger max_tokens and adds nothing for an empty shape", () => {
    const large = { ...base, max_tokens: THINKING_HEADROOM_TOKENS * 2 };
    expect(applyShape(large, { minMaxTokens: THINKING_HEADROOM_TOKENS })).toEqual(large);
    expect(applyShape(base, {})).toEqual(base);
  });
});

describe("AnthropicOneShot through the real SDK client", () => {
  const refusal = (message: string) =>
    Response.json(
      { type: "error", error: { type: "invalid_request_error", message } },
      { status: 400 },
    );
  const ok = () =>
    Response.json({
      id: "msg_example",
      type: "message",
      role: "assistant",
      model: "example-model",
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });

  /** A client answering each request with the next reply, recording every body sent. */
  function scripted(replies: (() => Response)[]) {
    const sent: Record<string, unknown>[] = [];
    const client = samplingClient({
      apiKey: "test-key",
      maxRetries: 0,
      fetch: async (_url, init) => {
        sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return (replies.shift() ?? ok)();
      },
    });
    const call = (oneShot: AnthropicOneShot) =>
      oneShot.send((shape) =>
        client.messages.create(applyShape({ ...request, thinking: undefined }, shape)),
      );
    return { sent, call };
  }

  it("without capabilities, follows disabled to between_tools to thinking left on, and keeps it", async () => {
    const { sent, call } = scripted([
      () =>
        refusal("thinking.type `disabled` is not supported for this model; use `between_tools`."),
      () =>
        refusal("thinking.type `between_tools` is not supported: thinking cannot be turned off."),
    ]);
    const oneShot = new AnthropicOneShot();

    await expect(call(oneShot)).resolves.toMatchObject({ content: [{ text: "ok" }] });
    await call(oneShot);

    expect(sent.map((body) => body.thinking)).toEqual([
      { type: "disabled" },
      { type: "between_tools" },
      undefined,
      undefined,
    ]);
    expect(sent[2]).toMatchObject({ max_tokens: THINKING_HEADROOM_TOKENS });
    expect(sent[2]).not.toHaveProperty("output_config");
  });

  it("gives up once thinking left on is refused too, after one try of each form", async () => {
    const { sent, call } = scripted([
      () => refusal("thinking.type `disabled` is not supported; use `between_tools`."),
      () => refusal("thinking.type `between_tools` is not supported."),
      () => refusal("thinking: this model is unavailable for one-shot calls."),
    ]);

    await expect(call(new AnthropicOneShot())).rejects.toThrow("unavailable");
    expect(sent).toHaveLength(3);
  });

  it("does not retry a 400 about something other than thinking", async () => {
    const { sent, call } = scripted([() => refusal("messages: at least one message is required")]);

    await expect(call(new AnthropicOneShot())).rejects.toThrow("at least one message");
    expect(sent).toHaveLength(1);
  });

  it("does not retry a failure that is not a 400", async () => {
    const { sent, call } = scripted([
      () =>
        Response.json(
          { type: "error", error: { type: "api_error", message: "thinking overloaded" } },
          { status: 500 },
        ),
    ]);

    await expect(call(new AnthropicOneShot())).rejects.toThrow("overloaded");
    expect(sent).toHaveLength(1);
  });

  it("does not second-guess a refusal when the capabilities are known", async () => {
    const { sent, call } = scripted([() => refusal("thinking: use `between_tools`.")]);
    const oneShot = new AnthropicOneShot({
      thinkingTypes: { adaptive: false, betweenTools: false, disabled: true, enabled: true },
    });

    await expect(call(oneShot)).rejects.toThrow("between_tools");
    expect(sent).toHaveLength(1);
  });

  it("sends the known shape first time, with no refusal", async () => {
    const { sent, call } = scripted([]);
    const oneShot = new AnthropicOneShot({
      thinkingTypes: { adaptive: true, betweenTools: false, disabled: false, enabled: false },
      effortLevels: ["low", "high"],
    });

    await call(oneShot);

    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("thinking");
    expect(sent[0]).toMatchObject({
      output_config: { effort: "low" },
      max_tokens: THINKING_HEADROOM_TOKENS,
    });
  });

  it("does not retry an error that is not from the API", async () => {
    const oneShot = new AnthropicOneShot();
    let calls = 0;
    await expect(
      oneShot.send(() => {
        calls += 1;
        return Promise.reject(new Error("thinking between_tools socket closed"));
      }),
    ).rejects.toThrow("socket closed");
    expect(calls).toBe(1);
  });
});
