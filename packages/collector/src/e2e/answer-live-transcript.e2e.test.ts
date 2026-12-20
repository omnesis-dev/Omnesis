// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An answer's agent transcript, read while the turn is still running.
 *
 * The audit view of an exchange shows what the answering agent did. That
 * transcript is stored when the turn ends; while the turn runs the gateway
 * serves it from memory, as a document and as a server-sent feed. What a unit
 * cannot show is the composition: a real `/answer` task whose real agent
 * session, real tools and real HTTP stream line up so that the owner sees a
 * search the moment it is made, the feed ends when the stored transcript is
 * there to replace it, and nothing is left behind afterwards.
 *
 * Only the agent model is substituted, at the production HTTP-backend seam,
 * by a scripted server that asks for one search and then holds its reply
 * open. Holding it is what makes "while the turn runs" a state the test is
 * in rather than a window it has to hit.
 */

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  startOpenAiServer,
  type OpenAiServerHandle,
  type WireMessage,
} from "./brain-bench/openai-server.js";

const MODEL_ID = "answer-live-transcript-scripted-v1";
const QUESTION = "When is the invented harbour tour?";
const ANSWER = "The invented harbour tour is on Saturday.";
const WAIT = { timeout: 60_000, interval: 100 } as const;

interface LiveDocument {
  taskId: string;
  state: string;
  provider: string | null;
  model: string | null;
  messages: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
  omittedParts: number;
}
interface Exchange {
  taskId: string;
  status: string;
  agentTraces?: Array<{ model: string; messages: LiveDocument["messages"] }>;
}

function kinds(messages: LiveDocument["messages"]): string[] {
  return messages.flatMap((message) => message.parts.map((part) => `${message.role}:${part.kind}`));
}

/** Reads a feed's frames as they arrive. */
function frameReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async (): Promise<{ event: string; data: Record<string, unknown> } | null> => {
    for (;;) {
      const cut = buffer.indexOf("\n\n");
      if (cut !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const [head, data] = frame.split("\n");
        return {
          event: head!.slice("event: ".length),
          data: JSON.parse(data!.slice("data: ".length)) as Record<string, unknown>,
        };
      }
      const { value, done } = await reader.read();
      if (done) return null;
      buffer += decoder.decode(value, { stream: true });
    }
  };
  return { next, cancel: () => reader.cancel() };
}

describe("an answer's agent transcript while the turn runs", () => {
  let harness: SyntheticE2EHarness;
  let model: OpenAiServerHandle;
  let answerToken: string;
  let release: () => void = () => {};
  let holding: Promise<void>;

  beforeAll(async () => {
    holding = new Promise<void>((resolve) => {
      release = resolve;
    });
    model = await startOpenAiServer({
      modelId: MODEL_ID,
      respond: async (messages: readonly WireMessage[]) => {
        // First the search; once its result is back, the reply, held open.
        if (!messages.some((message) => message.role === "tool")) {
          return {
            kind: "tool",
            name: "search_many",
            args: { queries: [{ query: "invented harbour tour" }] },
          };
        }
        await holding;
        return { kind: "text", text: ANSWER };
      },
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "e2e-minimal",
      extraInference: {
        backends: { scripted: { type: "http", url: model.url } },
        assignments: { agent: `scripted/${MODEL_ID}` },
      },
    });
    await harness.start();
    const paired = await harness.gatewayJson<{ token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({ name: "Live transcript E2E", kind: "cli", scopes: ["answer"] }),
    });
    answerToken = paired.token;
  }, 240_000);

  afterAll(async () => {
    release();
    await harness?.destroy();
    await model?.close();
  });

  test("shows each step as it is made, ends when the stored transcript replaces it, and leaves nothing behind", async () => {
    const asked = fetch(`${harness.gatewayUrl}/answer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${answerToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ question: QUESTION, clientRequestId: "live_transcript_e2e" }),
    }).catch(() => null);

    // The exchange is running and carries no transcript of its own yet.
    const running = await vi.waitFor(async () => {
      const feed = await harness.gatewayJson<{ exchanges: Exchange[] }>("/admin/privacy/exchanges");
      const exchange = feed.exchanges.find((candidate) => candidate.status === "running");
      if (!exchange) throw new Error("no running exchange yet");
      return exchange;
    }, WAIT);
    const livePath = `/admin/privacy/answers/${encodeURIComponent(running.taskId)}/live`;

    // The search and its result are readable while the model is still held.
    const live = await vi.waitFor(async () => {
      const document = await harness.gatewayJson<LiveDocument>(livePath);
      if (!kinds(document.messages).includes("user:tool_result")) {
        throw new Error("the search result has not arrived yet");
      }
      return document;
    }, WAIT);
    expect(live).toMatchObject({ taskId: running.taskId, state: "running", model: MODEL_ID });
    expect(kinds(live.messages)).toEqual(["user:text", "assistant:tool_use", "user:tool_result"]);
    expect(live.messages[0]!.parts[0]).toEqual({ kind: "text", text: QUESTION });
    expect(live.messages[1]!.parts[0]).toMatchObject({ kind: "tool_use", tool: "search_many" });

    // Only the owner reads it: the asking agent's own credential cannot.
    const asAgent = await fetch(`${harness.gatewayUrl}${livePath}`, {
      headers: { Authorization: `Bearer ${answerToken}` },
    });
    expect(asAgent.status).toBe(403);

    const feed = await fetch(`${harness.gatewayUrl}${livePath}/events`, {
      headers: { Authorization: `Bearer ${harness.apiKey}`, Accept: "text/event-stream" },
    });
    expect(feed.status).toBe(200);
    const frames = frameReader(feed.body!);
    const snapshot = await frames.next();
    expect(snapshot?.event).toBe("snapshot");
    expect(kinds((snapshot!.data as unknown as LiveDocument).messages)).toEqual(
      kinds(live.messages),
    );

    // The model replies: the feed carries the answer being written, then ends.
    release();
    const seen: string[] = [];
    let written = "";
    for (let frame = await frames.next(); frame; frame = await frames.next()) {
      seen.push(frame.event);
      if (frame.event === "messages") written += JSON.stringify(frame.data);
      if (frame.event === "done") break;
    }
    await frames.cancel();
    expect(seen.at(-1)).toBe("done");
    expect(written).toContain(ANSWER);
    await asked;

    // From the end of the feed on, the exchange carries the same transcript
    // and the gateway holds nothing live for the task.
    expect((await harness.gatewayFetch(livePath)).status).toBe(404);
    expect((await harness.gatewayFetch(`${livePath}/events`)).status).toBe(404);
    const conversations = await harness.gatewayJson<{
      exchanges: Array<{ conversationId: string }>;
    }>("/admin/privacy/exchanges");
    const conversationId = conversations.exchanges[0]!.conversationId;
    const page = await harness.gatewayJson<{ exchanges: Exchange[] }>(
      `/admin/privacy/conversations/${conversationId}/exchanges?includeAgentTracesTaskId=${encodeURIComponent(running.taskId)}`,
    );
    const stored = page.exchanges.find((exchange) => exchange.taskId === running.taskId)!;
    expect(stored.agentTraces).toHaveLength(1);
    expect(stored.agentTraces![0]!.model).toBe(MODEL_ID);
    expect(kinds(stored.agentTraces![0]!.messages)).toEqual([
      ...kinds(live.messages),
      "assistant:text",
    ]);
    expect(stored.agentTraces![0]!.messages.slice(0, live.messages.length)).toEqual(live.messages);
  }, 180_000);
});
