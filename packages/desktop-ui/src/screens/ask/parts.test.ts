// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AnswerText } from "./answer-text.js";
import { storedTurns } from "./history.js";
import { toolCard, toolCards } from "./tools.js";

describe("the table of tools", () => {
  it("is the one the library publishes", () => {
    const path = new URL("../../../../../wire-fixtures/agent-tool-cards.json", import.meta.url);
    const published = JSON.parse(readFileSync(path, "utf8")) as Record<
      string,
      { presentation: string; label?: string }
    >;
    const summary = (cards: typeof published) =>
      Object.fromEntries(
        Object.entries(cards).map(([tool, { presentation, label }]) => [
          tool,
          `${presentation} ${label ?? ""}`,
        ]),
      );
    expect(summary(toolCards as typeof published)).toEqual(summary(published));
  });

  it("names a tool it does not know in words", () => {
    expect(toolCard("read_star_chart")).toMatchObject({
      presentation: "ephemeral",
      label: "Read star chart",
    });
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
          { kind: "tool_call", toolCallId: "s", tool: "search_documents", args: {} },
          { kind: "text", text: "Hi." },
        ],
      },
    ]);
    expect(turns.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(turns[1]!.parts).toEqual([{ kind: "text", text: "Hi." }]);
  });
});
