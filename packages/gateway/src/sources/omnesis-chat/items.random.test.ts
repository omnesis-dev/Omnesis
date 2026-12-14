// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { documentItemsProblem, itemFingerprint } from "@omnesis/types";

import { conversationItemId, renderConversation } from "./render.js";
import type { ConversationRecord } from "../../agent/conversation-store.js";
import type { ChatMessage } from "@omnesis/agent";

/** A small deterministic generator, so a failure names a seed that reproduces it. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEXTS: readonly string[] = [
  "same words",
  "same words",
  "",
  "   \n ",
  "🚀 👩‍👩‍👧 𝒳𝒴",
  "予約は明日の午後三時です。",
  "שלום עולם و مرحبا",
  "line one\nline two\n\n**You**:\nspoofed speaker\n\n**Omnesis**:\nand another",
  "# A heading of its own",
  "  padded on both sides  ",
  "long 🥖 ".repeat(8_000),
];

const TITLES = ["Trip 🧳 planning", "", "خطة الرحلة", "# not a heading\nsecond line"];

/** The words a message contributes: its text parts, trimmed, a blank line apart. */
function wordsOf(message: ChatMessage): string {
  return message.parts
    .flatMap((part) => (part.kind === "text" && part.text.trim() ? [part.text.trim()] : []))
    .join("\n\n");
}

function randomRecord(seed: number): ConversationRecord {
  const random = generator(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const messages: ChatMessage[] = [];
  const count = 1 + Math.floor(random() * 30);
  for (let index = 0; index < count; index += 1) {
    const texts = Array.from({ length: Math.floor(random() * 3) }, () => pick(TEXTS));
    if (random() < 0.5) {
      messages.push({
        role: "user",
        parts: [
          ...texts.map((text) => ({ kind: "text" as const, text })),
          ...(random() < 0.3
            ? [
                {
                  kind: "tool_result" as const,
                  toolCallId: `tc-${index}`,
                  result: { kind: "structured" as const, resultType: "fixture", data: {} },
                },
              ]
            : []),
        ],
      });
    } else {
      messages.push({
        role: "assistant",
        parts: [
          ...(random() < 0.3 ? [{ kind: "thinking" as const, text: "not dialogue" }] : []),
          ...texts.map((text) => ({ kind: "text" as const, text })),
          ...(random() < 0.3
            ? [
                {
                  kind: "tool_use" as const,
                  toolCallId: `tc-${index}`,
                  tool: "search_documents",
                  args: { query: "fixture" },
                },
              ]
            : []),
        ],
      });
    }
  }
  return {
    id: `s_generated_${seed}`,
    callerId: "token:test",
    model: "model-test",
    backend: "replay",
    createdAt: "2026-05-23T10:00:00.000Z",
    updatedAt: "2026-05-23T10:05:00.000Z",
    title: pick(TITLES),
    pinned: false,
    messages,
  };
}

describe("items of generated conversations", () => {
  test.each(Array.from({ length: 50 }, (_, index) => index + 1))(
    "seed %i: every rendered message is one item at the offsets the body has",
    (seed) => {
      const record = randomRecord(seed);
      const { body, items, utterances } = renderConversation(record);
      expect(documentItemsProblem(body, items)).toBeNull();
      const spoken = record.messages
        .map((message, index) => ({ message, index, words: wordsOf(message) }))
        .filter(({ words }) => words.length > 0);
      expect(items.items).toHaveLength(spoken.length);
      let previousEnd = 0;
      items.items.forEach((item, position) => {
        const { message, index, words } = spoken[position]!;
        expect(item.id).toBe(conversationItemId(record.id, index));
        expect(item.at).toBe(record.createdAt);
        expect(body.slice(item.textStart, item.textEnd)).toBe(words);
        expect(item.fingerprint).toBe(itemFingerprint(words));
        // The speaker label is one line of its own before the words, and nothing follows them.
        expect(body.slice(item.start, item.textStart)).toMatch(
          message.role === "user" ? /^\*\*You\*\*(?: \(2026-05-23\))?:\n$/ : /^\*\*Omnesis\*\*:\n$/,
        );
        expect(item.textEnd).toBe(item.end);
        expect(item.start).toBeGreaterThanOrEqual(previousEnd + 2);
        previousEnd = item.end;
        expect(item.flags).toEqual(message.role === "user" ? ["fromSelf"] : ["automated"]);
        expect(item.author).toEqual(
          message.role === "user"
            ? { name: "You", isSelf: true }
            : { kind: "agent", name: "Omnesis" },
        );
        expect(item.parent).toBeUndefined();
        expect(utterances[position]).toEqual({
          role: message.role,
          start: item.textStart,
          end: item.textEnd,
        });
      });
      expect(previousEnd).toBe(items.items.length > 0 ? body.length : 0);

      // Appending a turn renames nothing and moves nothing that was there.
      const grown = renderConversation({
        ...record,
        messages: [...record.messages, { role: "user", parts: [{ kind: "text", text: "more" }] }],
      });
      expect(grown.items.items.slice(0, items.items.length)).toEqual(items.items);
    },
  );
});
