// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { PendingToolUses, priorRecallIds } from "./citation-history.js";
import type { ChatMessage } from "../backend.js";

const ref = (documentId: string) => ({ documentId, sourceType: "sample", sourceId: "files" });
const call = (tool: string, toolCallId: string) => ({
  kind: "tool_use" as const,
  toolCallId,
  tool,
  args: {},
});
const hit = (toolCallId: string, id: string) => ({
  kind: "tool_result" as const,
  toolCallId,
  result: {
    kind: "search.results" as const,
    results: [ref(id)],
    durationMs: 9,
    query: "collection",
  },
});

it("pairs interleaved calls, including reused provider ids, and leaves ordinary searches alone", () => {
  const history: ChatMessage[] = [
    {
      role: "assistant",
      parts: [call("knowledge_recall", "a"), call("search", "b"), call("knowledge_recall", "c")],
    },
    { role: "user", parts: [hit("b", "normal"), hit("a", "survey")] },
    {
      role: "user",
      parts: [
        {
          kind: "tool_result",
          toolCallId: "c",
          result: {
            kind: "document.batch",
            items: [
              { kind: "document", ref: ref("opened"), document: { id: "opened" } },
              {
                kind: "error",
                code: "fetch_failed",
                message: "Too large",
                retryDocumentId: "retry",
              },
            ],
            unopened: [ref("lead")],
          },
        },
      ],
    },
    { role: "user", parts: [{ kind: "text", text: "knowledge_recall" }] },
    { role: "assistant", parts: [call("search", "a")] },
    { role: "user", parts: [hit("a", "ordinary"), hit("unpaired", "unknown")] },
  ];
  expect([...priorRecallIds(history)]).toEqual(["survey", "opened", "retry", "lead"]);
});

it("guards both surveys when the provider reuses an outstanding id, even across result segments", () => {
  const history: ChatMessage[] = [
    {
      role: "assistant",
      parts: [call("knowledge_recall", "a"), call("search", "b"), call("knowledge_recall", "a")],
    },
    { role: "user", parts: [hit("a", "first"), hit("b", "other")] },
    { role: "user", parts: [hit("a", "second")] },
    { role: "assistant", parts: [call("search", "a")] },
    { role: "user", parts: [hit("a", "later")] },
  ];
  expect([...priorRecallIds(history)]).toEqual(["first", "second"]);
});

it("retains the ordinary duplicate rule unless a recall starts before all siblings finish", () => {
  const pending = new PendingToolUses();
  pending.start(call("search", "a"));
  pending.start(call("search", "a"));
  expect(pending.take("a")).toBe("other");
  expect(pending.unfinished()).toEqual([]);
  expect(pending.take("a")).toBeUndefined();
  pending.start(call("search", "a"));
  pending.start(call("search", "a"));
  expect(pending.take("a")).toBe("other");
  pending.start(call("knowledge_recall", "a"));
  expect(pending.unfinished()).toEqual(["a", "a"]);
  expect(pending.take("a")).toBe("recall");
  expect(pending.take("a")).toBe("recall");
  expect(pending.take("a")).toBeUndefined();
});

it("an interrupted call does not claim a later result", () => {
  expect(
    priorRecallIds([
      { role: "assistant", parts: [call("knowledge_recall", "a")] },
      { role: "user", parts: [{ kind: "text", text: "another question" }] },
      { role: "user", parts: [hit("a", "unrelated")] },
    ]).size,
  ).toBe(0);
});
