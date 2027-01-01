// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { batchOf, toolCard, type ToolLine } from "./tools.js";
import { fields, list, type StoredMessage, type ToolResult } from "./events.js";
import { turnFailure, type TurnFailure } from "./failures.js";

export interface TextPart {
  readonly kind: "text";
  text: string;
}

export interface ThinkingPart {
  readonly kind: "thinking";
  text: string;
}

/** A call that stays in the answer, or passes by while it runs. */
export interface ToolPart {
  readonly kind: "tool";
  readonly id: string;
  readonly tool: string;
  args: unknown;
  summary: string | undefined;
  result: ToolResult | undefined;
  /** Its passing cards: one, or one for each item of a batch. Empty once they have all left. */
  cards: ActivityCard[];
}

export interface ActivityCard {
  readonly key: string;
  readonly tool: string;
  args: unknown;
  summary: string | undefined;
  lines: readonly ToolLine[];
  failed: boolean;
  /** Which of its result lines is passing. */
  line: number;
  phase: "running" | "showing" | "fading";
}

export interface ResearcherPart {
  readonly kind: "researcher";
  readonly id: string;
  readonly specialist: string;
  readonly title: string;
  documents: { readonly id: string; readonly title: string; readonly sourceId?: string }[];
  status: string | undefined;
}

export type Part = TextPart | ThinkingPart | ToolPart | ResearcherPart;

export interface Turn {
  /** Names it on the page, and stays when the library gives the turn its own identifier. */
  key: string;
  id: string;
  readonly role: "user" | "assistant";
  /** What the owner wrote. Empty for an answer. */
  text: string;
  parts: Part[];
  /** False while the answer may still grow. */
  done: boolean;
  ending: "stopped" | "truncated" | undefined;
  failure: TurnFailure | undefined;
  citations: number;
  /** Goes up with every change, so an unchanged turn is not drawn again. */
  revision: number;
}

export const newTurn = (role: Turn["role"], id: string, text = ""): Turn => ({
  key: id,
  id,
  role,
  text,
  parts: [],
  done: role === "user",
  ending: undefined,
  failure: undefined,
  citations: 0,
  revision: 0,
});

/** How a stored answer records that it failed: at its start, or after a blank line. */
const FAILURE = /(?:^|\n\n)Model request failed: ([\w.-]+): ([\s\S]*)$/;

/** How many documents or records one citing call names. */
export const citationsOf = (tool: string, args: unknown): number =>
  tool === "annotate_many" ? list(fields(args).annotations).length || 1 : 1;

/**
 * Rebuilds the turns of a stored conversation. What only passes by while an answer is written,
 * such as reasoning and searches, is not part of it. `breaks` names the messages that start an
 * answer nobody asked for, such as a new morning brief.
 */
export function storedTurns(
  messages: readonly StoredMessage[],
  prefix = "",
  breaks: ReadonlySet<number> = new Set(),
): Turn[] {
  const turns: Turn[] = [];
  const calls = new Map<string, ToolPart>();
  messages.forEach((message, index) => {
    const id = `${prefix}${index}`;
    if (message.role === "user") {
      for (const part of message.parts) {
        const call = part.toolCallId === undefined ? undefined : calls.get(part.toolCallId);
        if (call && part.result) call.result = part.result;
      }
      const text = message.parts.find((part) => part.kind === "text" && part.text)?.text;
      if (text) turns.push(newTurn("user", id, text));
      return;
    }
    let turn = turns.at(-1);
    if (turn?.role !== "assistant" || breaks.has(index)) {
      turn = { ...newTurn("assistant", id), done: true };
      turns.push(turn);
    }
    for (const part of message.parts) {
      if (part.kind === "text" && part.text) {
        const failure = FAILURE.exec(part.text);
        const text = failure ? part.text.slice(0, failure.index) : part.text;
        if (text) turn.parts.push({ kind: "text", text });
        if (failure?.[1] === "canceled") turn.ending = "stopped";
        else if (failure) turn.failure = turnFailure({ code: failure[1]!, message: failure[2]! });
      } else if (part.kind === "tool_use" && part.tool && part.toolCallId) {
        const { presentation } = toolCard(part.tool);
        if (presentation === "citation") turn.citations += citationsOf(part.tool, part.args);
        if (presentation !== "persistent" || batchOf(part.tool)) continue;
        const call = newCall(part.toolCallId, part.tool, part.args);
        calls.set(call.id, call);
        turn.parts.push(call);
      }
    }
  });
  return turns.filter(
    (turn) =>
      turn.role === "user" ||
      turn.parts.length > 0 ||
      turn.failure !== undefined ||
      turn.ending !== undefined,
  );
}

export const newCall = (id: string, tool: string, args: unknown, summary?: string): ToolPart => ({
  kind: "tool",
  id,
  tool,
  args,
  summary,
  result: undefined,
  cards: [],
});
