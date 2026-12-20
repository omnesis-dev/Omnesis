// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LiveAnswerTranscripts, type LiveAnswerSignal } from "./answer-live.js";
import type { ChatMessage } from "@omnesis/agent";

const question: ChatMessage = {
  role: "user",
  parts: [{ kind: "text", text: "When is the fictional budget review?" }],
};
const search = (id: string): ChatMessage => ({
  role: "assistant",
  parts: [
    { kind: "thinking", text: "Private reasoning that is never shown." },
    { kind: "tool_use", toolCallId: id, tool: "search", args: { query: "budget review" } },
  ],
});
const BUDGET_RESULT = {
  kind: "structured",
  resultType: "test",
  data: { title: "Q4 budget" },
} as const;
const result = (id: string): ChatMessage => ({
  role: "user",
  parts: [{ kind: "tool_result", toolCallId: id, result: BUDGET_RESULT }],
});

/** A turn whose messages the test replaces as it goes. */
function turn(live: LiveAnswerTranscripts, taskId = "task-a") {
  let messages: ChatMessage[] = [];
  let reads = 0;
  const observer = live.start(taskId);
  observer.begin({
    provider: "fictional",
    model: "model-one",
    read: () => {
      reads += 1;
      return messages;
    },
  });
  return {
    observer,
    reads: () => reads,
    set(next: ChatMessage[]) {
      messages = next;
      observer.changed();
    },
  };
}

function listen(live: LiveAnswerTranscripts, taskId = "task-a") {
  const signals: LiveAnswerSignal[] = [];
  const unsubscribe = live.subscribe(taskId, (signal) => signals.push(signal));
  return { signals, unsubscribe };
}

describe("an answer's transcript while its turn runs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("shows the turn's observable messages and never its reasoning", () => {
    const live = new LiveAnswerTranscripts(() => 7_000);
    const running = turn(live);
    running.set([question, search("call-1"), result("call-1"), { role: "assistant", parts: [] }]);
    expect(live.read("task-a")).toEqual({
      taskId: "task-a",
      state: "running",
      startedAt: 7_000,
      finishedAt: null,
      provider: "fictional",
      model: "model-one",
      omittedParts: 0,
      messages: [
        { role: "user", parts: [{ kind: "text", text: "When is the fictional budget review?" }] },
        {
          role: "assistant",
          parts: [
            {
              kind: "tool_use",
              toolCallId: "call-1",
              tool: "search",
              args: { query: "budget review" },
            },
          ],
        },
        {
          role: "user",
          parts: [
            {
              kind: "tool_result",
              toolCallId: "call-1",
              result: BUDGET_RESULT,
            },
          ],
        },
      ],
    });
    expect(live.read("other")).toBeNull();
  });

  test("a turn nobody watches is never read", () => {
    const live = new LiveAnswerTranscripts();
    const running = turn(live);
    running.set([question]);
    running.set([question, search("call-1")]);
    vi.advanceTimersByTime(60_000);
    expect(running.reads()).toBe(0);
  });

  test("a stream hears only what changed, at most once per interval", () => {
    const live = new LiveAnswerTranscripts(Date.now, { emitMs: 200 });
    const running = turn(live);
    running.set([question]);
    live.read("task-a");
    const { signals } = listen(live);

    running.set([question, search("call-1")]);
    running.set([question, search("call-1"), result("call-1")]);
    expect(signals).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "messages", from: 1, omittedParts: 0 });
    expect((signals[0] as { messages: unknown[] }).messages).toHaveLength(2);

    // Text being written re-sends its own message and nothing before it.
    const writing = (text: string): ChatMessage => ({
      role: "assistant",
      parts: [{ kind: "text", text }],
    });
    running.set([question, search("call-1"), result("call-1"), writing("The review")]);
    vi.advanceTimersByTime(200);
    running.set([
      question,
      search("call-1"),
      result("call-1"),
      writing("The review is on Friday."),
    ]);
    vi.advanceTimersByTime(200);
    expect(signals.slice(1)).toEqual([
      {
        kind: "messages",
        from: 3,
        omittedParts: 0,
        messages: [{ role: "assistant", parts: [{ kind: "text", text: "The review" }] }],
      },
      {
        kind: "messages",
        from: 3,
        omittedParts: 0,
        messages: [
          { role: "assistant", parts: [{ kind: "text", text: "The review is on Friday." }] },
        ],
      },
    ]);

    // An event that changed nothing observable says nothing.
    running.observer.changed();
    vi.advanceTimersByTime(200);
    expect(signals).toHaveLength(3);
  });

  test("an unchanged message is not projected again", () => {
    const live = new LiveAnswerTranscripts();
    const running = turn(live);
    const stringify = vi.spyOn(JSON, "stringify");
    running.set([question, search("call-1"), result("call-1")]);
    live.read("task-a");
    const first = stringify.mock.calls.length;
    running.set([question, search("call-1"), result("call-1"), search("call-2")]);
    live.read("task-a");
    // One new message with one observable part: far fewer than the first read's.
    expect(stringify.mock.calls.length - first).toBeLessThan(first);
    stringify.mockRestore();
  });

  test("keeps the first parts of a long turn and counts the rest", () => {
    const live = new LiveAnswerTranscripts();
    const running = turn(live);
    const many: ChatMessage[] = [];
    for (let index = 0; index < 40; index += 1) {
      many.push(search(`call-${index}`), result(`call-${index}`));
    }
    running.set(many);
    const document = live.read("task-a")!;
    expect(document.messages).toHaveLength(64);
    expect(document.omittedParts).toBe(16);
  });

  test("a failed turn's last line never quotes its provider", () => {
    const live = new LiveAnswerTranscripts();
    const running = turn(live);
    running.set([
      question,
      {
        role: "assistant",
        parts: [{ kind: "text", text: "Model request failed: http_429: fictional provider prose" }],
      },
    ]);
    const text = JSON.stringify(live.read("task-a")!.messages);
    expect(text).not.toContain("fictional provider prose");
  });

  test("the turn's end keeps its last messages until the answer is finished", () => {
    const live = new LiveAnswerTranscripts(() => 9_000);
    const running = turn(live);
    running.set([question, search("call-1")]);
    const { signals } = listen(live);
    running.observer.end();
    expect(signals.at(-1)).toMatchObject({ kind: "messages", from: 0 });
    // The source is let go: a later change reads nothing.
    running.observer.changed();
    vi.advanceTimersByTime(1_000);
    expect(running.reads()).toBe(1);
    expect(live.read("task-a")?.messages).toHaveLength(2);

    live.finish("task-a");
    expect(signals.at(-1)).toEqual({ kind: "done", finishedAt: 9_000 });
    expect(live.read("task-a")).toBeNull();
    expect(live.hasRoom()).toBe(true);
  });

  test("a stream opened before the turn reaches its model hears the model", () => {
    const live = new LiveAnswerTranscripts();
    const observer = live.start("task-a");
    expect(live.read("task-a")).toMatchObject({ provider: null, model: null, messages: [] });
    const { signals } = listen(live);
    observer.begin({ provider: "fictional", model: "model-one", read: () => [question] });
    vi.advanceTimersByTime(200);
    expect(signals).toEqual([
      { kind: "begin", provider: "fictional", model: "model-one" },
      {
        kind: "messages",
        from: 0,
        omittedParts: 0,
        messages: [
          { role: "user", parts: [{ kind: "text", text: "When is the fictional budget review?" }] },
        ],
      },
    ]);
  });

  test("a second turn of a task replaces the first, whose observer goes quiet", () => {
    const live = new LiveAnswerTranscripts();
    const first = turn(live);
    first.set([question, search("call-1")]);
    const { signals } = listen(live);
    const second = turn(live);
    expect(signals.at(-1)).toMatchObject({ kind: "done" });
    first.set([question]);
    second.set([question]);
    expect(live.read("task-a")?.messages).toHaveLength(1);
    expect(first.reads()).toBe(1);
  });

  test("bounds the answers held and the streams open", () => {
    const live = new LiveAnswerTranscripts(Date.now, { maxHeld: 2, maxListeners: 1 });
    turn(live, "task-a");
    turn(live, "task-b");
    const { signals, unsubscribe } = listen(live, "task-a");
    expect(live.hasRoom()).toBe(false);
    expect(live.subscribe("task-b", () => {})).toBeNull();
    turn(live, "task-c");
    // The oldest made room, and its stream was told.
    expect(signals).toEqual([expect.objectContaining({ kind: "done" })]);
    expect(live.read("task-a")).toBeNull();
    expect(live.hasRoom()).toBe(true);
    unsubscribe?.();
    expect(live.hasRoom()).toBe(true);
    expect(live.subscribe("task-a", () => {})).toBeNull();
  });
});
