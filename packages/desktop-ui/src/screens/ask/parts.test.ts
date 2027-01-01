// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AnswerText } from "./answer-text.js";
import { storedTurns } from "./history.js";
import { batchOf, toolCard, toolCards, toolLines } from "./tools.js";

describe("the table of tools", () => {
  it("is the one the library publishes", () => {
    const path = new URL("../../../../../wire-fixtures/agent-tool-cards.json", import.meta.url);
    const published = JSON.parse(readFileSync(path, "utf8")) as Record<
      string,
      { presentation: string; label?: string; icon?: string; scrollsContent?: boolean }
    >;
    const summary = (cards: typeof published) =>
      Object.fromEntries(
        Object.entries(cards).map(([tool, { presentation, label, scrollsContent }]) => [
          tool,
          { presentation, label, scrollsContent },
        ]),
      );
    expect(summary(toolCards as typeof published)).toEqual(summary(published));
    expect(toolCard("knowledge_recall").symbol).toBe(published.knowledge_recall?.icon);
    expect(batchOf("knowledge_recall")).toBeUndefined();
  });

  it("names a tool it does not know in words", () => {
    expect(toolCard("read_star_chart")).toMatchObject({
      presentation: "ephemeral",
      label: "Read star chart",
    });
  });
});

describe("recall activity", () => {
  it("shows each opened passage once, with no unopened hits or failed reads", () => {
    const lines = toolLines("knowledge_recall", {
      kind: "document.batch",
      items: [
        {
          kind: "document",
          ref: { documentId: "a", sourceId: "notes:one", title: "Programme" },
          document: { content: "\r\n  North stage.\nLater details." },
        },
        { kind: "error", message: "Internal detail" },
        {
          kind: "document",
          ref: { documentId: "b", title: "Rehearsal" },
          document: { content: " " },
        },
      ],
      unopened: [{ documentId: "c", title: "Unused" }],
    });
    expect(lines).toEqual([
      { documentId: "a", sourceId: "notes:one", text: "North stage." },
      { documentId: "b", text: "Rehearsal" },
    ]);
  });

  it("limits a survey to twelve short labels and ignores non-text fields", () => {
    const results = [
      { documentId: "a", title: "Programme", snippet: "Extra" },
      { documentId: "b", title: "", snippet: "\n Short hint\nSecond line" },
      { documentId: "c", title: { name: "Hidden" }, snippet: [] },
      ...Array.from({ length: 12 }, (_, i) => ({ documentId: String(i), title: "🎵".repeat(201) })),
    ];
    const lines = toolLines("knowledge_recall", { kind: "search.results", results });
    expect(lines).toHaveLength(12);
    expect(lines.slice(0, 4).map(({ text }) => text)).toEqual([
      "Programme",
      "Short hint",
      "Untitled",
      "🎵".repeat(200),
    ]);
  });

  it("distinguishes an empty recall from a failed one without exposing error text", () => {
    const failed = { kind: "error", message: "Internal detail" };
    for (const result of [
      { kind: "document.batch", items: [] },
      { kind: "search.results", results: [] },
    ]) {
      expect(toolLines("knowledge_recall", result)).toEqual([{ text: "No results" }]);
    }
    for (const result of [failed, { kind: "document.batch", items: [failed] }]) {
      expect(toolLines("knowledge_recall", result)).toEqual([{ text: "Unavailable" }]);
    }
  });
});

describe("the text of an answer", () => {
  it("keeps what was written as the same pieces while it grows", () => {
    const text = new AnswerText();
    const before = text.update("First.\n\n- one\n- two\n\nThi", true);
    const after = text.update("First.\n\n- one\n- two\n\nThird.", true);
    expect(after.slice(0, -1).every((piece, index) => piece === before[index])).toBe(true);
    expect(after.at(-1)).not.toBe(before.at(-1));
  });

  it("does not show marks that are not closed yet", () => {
    const [piece] = new AnswerText().update("This is **bol", true);
    expect(JSON.stringify(piece!.blocks)).not.toContain("**");
  });
});

describe("stored messages", () => {
  it("become turns without what only passed by", () => {
    const turns = storedTurns([
      { role: "user", parts: [{ kind: "text", text: "Hello" }] },
      {
        role: "assistant",
        parts: [
          { kind: "tool_use", toolCallId: "s", tool: "search_documents", args: {} },
          {
            kind: "tool_use",
            toolCallId: "r",
            tool: "knowledge_recall",
            args: { question: "Find the stage" },
          },
        ],
      },
      {
        role: "user",
        parts: [
          { kind: "tool_result", toolCallId: "r", result: { kind: "document.batch", items: [] } },
        ],
      },
      {
        role: "assistant",
        parts: [{ kind: "text", text: "Hi." }],
      },
    ]);
    expect(turns.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(turns[1]!.parts).toEqual([{ kind: "text", text: "Hi." }]);
  });
});
