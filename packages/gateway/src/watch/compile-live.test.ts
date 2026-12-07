// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { LiveCompileTranscripts, toolResultText, type LiveCompileSignal } from "./compile-live.js";
import type { AgentEvent } from "@omnesis/core";

const S = "watch-compile-example";

const user = (text: string): AgentEvent => ({
  type: "agent.user.message",
  payload: { sessionId: S, userMessageId: `u-${text.length}`, text },
});
const delta = (messageId: string, text: string): AgentEvent => ({
  type: "agent.text.delta",
  payload: { sessionId: S, messageId, delta: text },
});
const toolStart = (id: string): AgentEvent => ({
  type: "agent.tool.start",
  payload: {
    sessionId: S,
    messageId: "m1",
    toolCallId: id,
    tool: "search_documents",
    args: { query: "invoice" },
    argsSummary: '"invoice"',
  },
});
const toolResult = (id: string): AgentEvent =>
  ({
    type: "agent.tool.result",
    payload: {
      sessionId: S,
      messageId: "m1",
      toolCallId: id,
      durationMs: 12,
      result: { kind: "search.results", query: "invoice", durationMs: 12, results: [{}, {}] },
    },
  }) as AgentEvent;

describe("a compile as it happens", () => {
  it("keeps the request, tool calls, feedback and a growing reply as entries", () => {
    let now = 1_000;
    const live = new LiveCompileTranscripts(() => now);
    const observe = live.start("watch-a");
    observe.begin("run_example");
    const heard: LiveCompileSignal[] = [];
    live.subscribe("watch-a", (signal) => heard.push(signal));

    observe.event(user("When a fictional invoice arrives"));
    now += 10;
    observe.event(toolStart("t1"));
    observe.event(toolResult("t1"));
    observe.event({
      type: "agent.message.start",
      payload: { sessionId: S, messageId: "m1", role: "assistant" },
    });
    observe.event(delta("m1", '{ "watch"'));
    observe.event(delta("m1", ": {} }"));
    observe.event(user("E_UNKNOWN_SOURCE: fix the source"));

    const doc = live.read("watch-a")!;
    expect(doc).toMatchObject({
      watchId: "watch-a",
      runId: "run_example",
      state: "compiling",
      outcome: null,
      startedAt: 1_000,
      truncated: false,
    });
    expect(doc.entries.map((e) => [e.seq, e.kind, e.text])).toEqual([
      [1, "request", "When a fictional invoice arrives"],
      [2, "tool_call", 'search_documents "invoice"'],
      [3, "tool_result", "search_documents: 2 results"],
      [4, "reply", '{ "watch": {} }'],
      [5, "feedback", "E_UNKNOWN_SOURCE: fix the source"],
    ]);
    // The reply is one agent event whose delta holds all the streamed text.
    expect(doc.entries[3]).toMatchObject({
      type: "agent.text.delta",
      payload: { messageId: "m1", delta: '{ "watch": {} }' },
      at: 1_010,
    });
    // A listener heard the reply twice under one seq: once begun, once grown.
    expect(heard.flatMap((s) => (s.kind === "entry" ? [s.entry.seq] : []))).toEqual([
      1, 2, 3, 4, 4, 5,
    ]);

    observe.settled("compiled");
    now += 5;
    live.finish("watch-a", "pending_approval");
    expect(heard.at(-1)).toEqual({
      kind: "done",
      done: {
        outcome: "compiled",
        watchStatus: "pending_approval",
        finishedAt: 1_015,
        runId: "run_example",
      },
    });
    expect(live.read("watch-a")).toMatchObject({ state: "done", watchStatus: "pending_approval" });
    // Done: nothing more is recorded, and nobody can subscribe.
    observe.event(user("late"));
    expect(live.read("watch-a")!.entries).toHaveLength(5);
    expect(live.subscribe("watch-a", () => undefined)).toBeNull();
  });

  it("stays within its bounds and forgets a finished compile after a while", () => {
    let now = 0;
    const live = new LiveCompileTranscripts(() => now, {
      maxEntries: 4,
      maxPayloadBytes: 200,
      retainMs: 1_000,
      maxCompiles: 2,
      maxListeners: 1,
    });
    const observe = live.start("watch-b");
    observe.event(user("the request"));
    for (let i = 0; i < 10; i++) observe.event(user(`feedback ${i}`));
    const doc = live.read("watch-b")!;
    expect(doc.truncated).toBe(true);
    expect(doc.entries.map((e) => e.text)).toEqual([
      "the request",
      "feedback 7",
      "feedback 8",
      "feedback 9",
    ]);
    // An oversized tool result is replaced by a notice, still a valid result.
    observe.event({
      ...toolResult("t9"),
      payload: {
        ...(toolResult("t9").payload as object),
        result: { kind: "document", body: "x".repeat(500) },
      },
    } as unknown as AgentEvent);
    expect(live.read("watch-b")!.entries.at(-1)!.payload["result"]).toMatchObject({
      kind: "error",
      code: "too_large_to_show_live",
    });

    // One stream slot.
    const unsubscribe = live.subscribe("watch-b", () => undefined);
    expect(unsubscribe).not.toBeNull();
    expect(live.hasRoom()).toBe(false);
    unsubscribe!();
    expect(live.hasRoom()).toBe(true);

    // At most two compiles: the oldest finished one goes first.
    live.finish("watch-b", "active");
    live.start("watch-c");
    now += 1;
    live.start("watch-d");
    expect(live.read("watch-b")).toBeNull();
    expect(live.read("watch-c")).not.toBeNull();

    live.finish("watch-c", null);
    now += 1_001;
    expect(live.read("watch-c")).toBeNull();
    expect(live.read("watch-d")).not.toBeNull();
  });

  it("names a tool result in a few words", () => {
    expect(toolResultText({ kind: "error", code: "x", message: "No such source" })).toBe(
      "error: No such source",
    );
    expect(toolResultText({ kind: "sql.rows", rows: [{}] })).toBe("1 row");
    expect(toolResultText({ kind: "people", people: [{}, {}] })).toBe("2 people");
    expect(toolResultText({ kind: "document", title: "Quarterly memo" })).toBe("Quarterly memo");
    expect(toolResultText({ kind: "plan.updated" })).toBe("plan.updated");
  });
});
