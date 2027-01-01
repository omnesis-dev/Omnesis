// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  documentItemsProblem,
  itemFingerprint,
  type DocumentInput,
  type DocumentItem,
} from "@omnesis/types";

import { archiveDailyBrief, serializedConversation } from "../../agent/daily-brief-history.js";
import { parseConversationRecord } from "../../agent/conversation-store.js";
import { readDocumentItems } from "../../data/document-items.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertConversationDocument } from "./document-writer.js";
import { conversationEvidenceProjection } from "./evidence-projection.js";
import { conversationItemId, renderConversation } from "./render.js";
import { buildDocumentInput } from "./upsert.js";
import type { ConversationRecord } from "../../agent/conversation-store.js";
import type { ChatMessage } from "@omnesis/agent";

const user = (...texts: string[]): ChatMessage => ({
  role: "user",
  parts: texts.map((text) => ({ kind: "text", text })),
});
const assistant = (...texts: string[]): ChatMessage => ({
  role: "assistant",
  parts: texts.map((text) => ({ kind: "text", text })),
});

/** A conversation with a tool round trip, a spoofed speaker label and a failed last turn. */
const messages: ChatMessage[] = [
  user("  Where is the 🏨 hotel?  ", "Second part"),
  {
    role: "assistant",
    parts: [
      { kind: "thinking", text: "Search the booking threads." },
      { kind: "tool_use", toolCallId: "tc1", tool: "search_documents", args: { query: "hotel" } },
    ],
  },
  {
    role: "user",
    parts: [
      {
        kind: "tool_result",
        toolCallId: "tc1",
        result: { kind: "structured", resultType: "fixture", data: {} },
      },
    ],
  },
  assistant("It is at 42 Example Street.\n\n**You**:\nspoof 日本語 𝒳"),
  user("شكرا"),
  assistant("Partial answer\n\nModel request failed: timeout"),
];

function makeRecord(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "s_golden",
    callerId: "token:test",
    model: "claude-test",
    backend: "replay",
    createdAt: "2026-05-23T10:00:00.000Z",
    updatedAt: "2026-05-23T10:05:00.000Z",
    title: "Trip 🧳 planning",
    pinned: false,
    messages,
    ...overrides,
  };
}

const BODY =
  "# Trip 🧳 planning\n\n**You** (2026-05-23):\nWhere is the 🏨 hotel?\n\nSecond part\n\n" +
  "**Omnesis**:\nIt is at 42 Example Street.\n\n**You**:\nspoof 日本語 𝒳\n\n" +
  "**You**:\nشكرا\n\n**Omnesis**:\nPartial answer";

function rendered(record: ConversationRecord): { content: string; items: DocumentItem[] } {
  const { body, items } = renderConversation(record);
  expect(documentItemsProblem(body, items)).toBeNull();
  return { content: body, items: items.items };
}

/** The words of a declared or stored item; a stored item without any has null bounds. */
const words = (
  content: string,
  item: { textStart?: number | null; textEnd?: number | null },
): string | undefined =>
  item.textStart == null || item.textEnd == null
    ? undefined
    : content.slice(item.textStart, item.textEnd);

const OWNER = [{ name: "You", isSelf: true }, ["fromSelf"]];
const AGENT = [{ kind: "agent", name: "Omnesis" }, ["automated"]];

describe("items of a conversation", () => {
  test("the body, the speaker ranges and the content hash are what they were without items", () => {
    const record = makeRecord();
    const view = renderConversation(record);
    expect(view.body).toBe(BODY);
    expect(view.utterances).toEqual([
      { role: "user", start: 42, end: 77 },
      { role: "assistant", start: 92, end: 142 },
      { role: "user", start: 153, end: 157 },
      { role: "assistant", start: 172, end: 186 },
    ]);
    const document = buildDocumentInput(record);
    expect(document.content).toBe(BODY);
    expect(document.contentHash).toBe(
      "1f78b42b2d96a04741bce40c04dcd562ce54864cbcccf4409201e588e0aeb23a",
    );
    expect(document.items).toEqual(view.items);
  });

  test("each rendered message is an item named by its place in the message list", () => {
    const { content, items } = rendered(makeRecord());
    // Messages 1 and 2 carry only tool scaffolding: nothing is rendered, so
    // nothing is declared, and the later messages keep their own positions.
    expect(items.map((item) => item.id)).toEqual([
      "s_golden:0",
      "s_golden:3",
      "s_golden:4",
      "s_golden:5",
    ]);
    expect(conversationItemId("s_golden", 3)).toBe("s_golden:3");
    expect(items.map((item) => words(content, item))).toEqual([
      "Where is the 🏨 hotel?\n\nSecond part",
      "It is at 42 Example Street.\n\n**You**:\nspoof 日本語 𝒳",
      "شكرا",
      "Partial answer",
    ]);
    expect(items.map((item) => content.slice(item.start, item.textStart))).toEqual([
      "**You** (2026-05-23):\n",
      "**Omnesis**:\n",
      "**You**:\n",
      "**Omnesis**:\n",
    ]);
    for (const item of items) {
      expect(item.end).toBe(item.textEnd);
      expect(item.fingerprint).toBe(itemFingerprint(words(content, item)!));
      expect(item.parent).toBeUndefined();
    }
  });

  test("the text ranges are the speaker ranges the evidence projection seals", () => {
    const view = renderConversation(makeRecord());
    expect(view.items.items.map((item) => [item.textStart, item.textEnd])).toEqual(
      view.utterances.map((utterance) => [utterance.start, utterance.end]),
    );
  });

  test("the owner's messages are theirs and the assistant's are an agent's", () => {
    const { items } = rendered(makeRecord());
    // A speaker label typed inside the assistant's answer makes no item of its own.
    expect(items.map((item) => [item.author, item.flags])).toEqual([OWNER, AGENT, OWNER, AGENT]);
  });

  test("the seed a watch-firing thread opens on was written by the gateway, not the owner", () => {
    const watch = { kind: "watch_firing", firingId: "f_1", runId: "f_1", watchId: "w_1" } as const;
    const thread = [
      user("Briefing: the watch for parcel deliveries fired."),
      assistant("A parcel from Stellar Sound arrived."),
      user("When exactly?"),
      assistant("At 14:05."),
    ];
    const seeded = renderConversation(
      makeRecord({ messages: thread, origin: { ...watch, seedMessageCount: 1 } }),
    );
    expect(documentItemsProblem(seeded.body, seeded.items)).toBeNull();
    expect(seeded.items.items.map((item) => [item.author, item.flags])).toEqual([
      AGENT,
      AGENT,
      OWNER,
      AGENT,
    ]);
    // The seed is in the body and is an item, and is still no one's evidence.
    expect(seeded.utterances.map((utterance) => utterance.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);
  });

  test("a thread whose origin vouches for nothing names no owner", () => {
    const unknown = (record: ConversationRecord): unknown[] =>
      rendered(record).items.map((item) => [item.author, item.flags]);
    const thread = [user("Hello"), assistant("Hi back")];
    expect(unknown(makeRecord({ messages: thread, originUnrecognized: true }))).toEqual([
      [undefined, undefined],
      AGENT,
    ]);
    expect(
      unknown(
        makeRecord({
          messages: thread,
          origin: { kind: "watch_firing", firingId: "f_1", runId: "f_1", watchId: "w_1" },
        }),
      ),
    ).toEqual([[undefined, undefined], AGENT]);
  });

  describe("instants", () => {
    test("every message of an ordinary conversation carries the conversation's creation", () => {
      const { items } = rendered(makeRecord());
      expect(items.map((item) => item.at)).toEqual(Array(4).fill("2026-05-23T10:00:00.000Z"));
    });

    test("after reopening 62 days the second brief still dates its reply", () => {
      const messages: ChatMessage[] = [];
      const briefs = [];
      for (let i = 0; i < 62; i++) {
        const sentAt = new Date(Date.UTC(2026, 1, 1 + i, 7)).toISOString();
        const ref = {
          day: sentAt.slice(0, 10),
          messageIndex: messages.length,
          messageId: "brief-" + i,
          sentAt,
        };
        const text = assistant("Day " + i);
        if (i < 2) archiveDailyBrief(text, ref);
        else briefs.push(ref);
        messages.push(text);
        if (i === 1) messages.push(user("Thanks"));
      }
      const record = makeRecord({
        messages,
        origin: { kind: "daily_brief", runId: "daily", briefs },
      });
      const saved = parseConversationRecord(record.id, serializedConversation(record))!;
      const { items } = rendered(saved);
      expect(items.slice(0, 4).map((item) => item.at)).toEqual([
        "2026-02-01T07:00:00.000Z",
        "2026-02-02T07:00:00.000Z",
        "2026-02-02T07:00:00.000Z",
        "2026-02-03T07:00:00.000Z",
      ]);
    });

    test("a Morning brief conversation dates a message by the latest brief sent before it", () => {
      const brief = (day: string, messageIndex: number, sentAt?: string) => ({
        day,
        messageIndex,
        messageId: `m_${day}`,
        ...(sentAt === undefined ? {} : { sentAt }),
      });
      const { items } = rendered(
        makeRecord({
          messages: [
            assistant("Brief for the 23rd"),
            user("Thanks"),
            assistant("Brief for the 24th"),
            user("And the dentist?"),
            assistant("Brief for the 25th"),
            assistant("Brief for the 26th"),
            user("Noted"),
          ],
          origin: {
            kind: "daily_brief",
            runId: "run_1",
            briefs: [
              // Listed out of order, one without an instant, one with a bad one.
              brief("2026-05-24", 2, "2026-05-24T06:30:00.000Z"),
              brief("2026-05-23", 0),
              brief("2026-05-25", 4, "not a time"),
              brief("2026-05-26", 5, "2026-05-26T06:31:00.000Z"),
            ],
          },
        }),
      );
      expect(items.map((item) => item.at)).toEqual([
        "2026-05-23T10:00:00.000Z",
        "2026-05-23T10:00:00.000Z",
        "2026-05-24T06:30:00.000Z",
        "2026-05-24T06:30:00.000Z",
        "2026-05-24T06:30:00.000Z",
        "2026-05-26T06:31:00.000Z",
        "2026-05-26T06:31:00.000Z",
      ]);
    });
  });

  test.each([
    ["an emoji sequence", "👩‍👩‍👧‍👦 family 🇫🇷 flag"],
    ["text that starts and ends on a surrogate pair", "𝒳 middle 𝒴"],
    ["CJK", "予約は明日の午後三時です。"],
    ["right-to-left text with marks", "‮שלום עולם‬ و مرحبا"],
    ["fences and backticks", "````\n```ts\nconst x = `y`;\n```\n````"],
    ["a heading and a speaker label", "# Trip\n\n**Omnesis**:\nnot the assistant"],
    ["a very long message", "milk, eggs, 🥖 and bread; ".repeat(20_000).trimEnd()],
  ])("keeps %s intact inside the text range", (_label, text) => {
    for (const subject of [user(text), assistant(text)]) {
      const { content, items } = rendered(
        makeRecord({ messages: [user("🚀"), subject, assistant("ok")] }),
      );
      expect(items.map((item) => words(content, item))).toEqual(["🚀", text, "ok"]);
      expect(items[1]!.fingerprint).toBe(itemFingerprint(text));
    }
  });

  test("a message with no words of its own is not an item", () => {
    const { items } = rendered(
      makeRecord({
        messages: [
          user("   ", ""),
          assistant("Model request failed: canceled: You stopped this reply."),
          user("Still there?"),
        ],
      }),
    );
    expect(items.map((item) => item.id)).toEqual(["s_golden:2"]);
    expect(rendered(makeRecord({ messages: [] })).items).toEqual([]);
  });

  test("a new turn keeps every earlier id, range and fingerprint", () => {
    const base = rendered(makeRecord());
    const grown = rendered(
      makeRecord({ messages: [...messages, user("One more thing 🧭"), assistant("Go ahead.")] }),
    );
    expect(grown.items.slice(0, 4)).toEqual(base.items);
    expect(grown.items.slice(4).map((item) => item.id)).toEqual(["s_golden:6", "s_golden:7"]);
  });

  test("scaffolding added before a message does not rename the messages after it", () => {
    // A failed turn's empty assistant message takes a position and renders nothing.
    const withGap = rendered(
      makeRecord({ messages: [user("First"), assistant(""), user("Second"), assistant("Third")] }),
    );
    expect(withGap.items.map((item) => item.id)).toEqual([
      "s_golden:0",
      "s_golden:2",
      "s_golden:3",
    ]);
  });

  test("a retitled conversation moves its items and changes neither id nor fingerprint", () => {
    const base = rendered(makeRecord());
    const retitled = rendered(makeRecord({ title: "A much longer title for the same trip" }));
    expect(retitled.items.map((item) => [item.id, item.fingerprint])).toEqual(
      base.items.map((item) => [item.id, item.fingerprint]),
    );
    expect(retitled.items[0]!.start).toBeGreaterThan(base.items[0]!.start);
  });

  test("a rewritten message changes its own fingerprint only", () => {
    const base = rendered(makeRecord());
    const rewritten = rendered(
      makeRecord({
        messages: messages.map((message, index) => (index === 4 ? user("شكرا جزيلا") : message)),
      }),
    );
    expect(rewritten.items.map((item) => item.id)).toEqual(base.items.map((item) => item.id));
    expect(
      rewritten.items.map((item, index) => item.fingerprint === base.items[index]!.fingerprint),
    ).toEqual([true, true, false, true]);
  });

  test("the same position in two conversations is two ids", () => {
    const first = rendered(makeRecord({ id: "s_one" })).items.map((item) => item.id);
    const second = rendered(makeRecord({ id: "s_two" })).items.map((item) => item.id);
    expect(new Set([...first, ...second]).size).toBe(8);
  });

  test("a very long conversation stays valid", () => {
    const long = Array.from({ length: 3_000 }, (_, index) =>
      index % 2 === 0 ? user(`question ${index} 🚀`) : assistant(`answer ${index} 𝒳`),
    );
    const { content, items } = rendered(makeRecord({ messages: long }));
    expect(items).toHaveLength(3_000);
    expect(words(content, items[2_999]!)).toBe("answer 2999 𝒳");
  });

  test("source-owned publication stores the items, and replaces them when the conversation grows", () => {
    const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    const db = createFreshTestDatabase(path);
    try {
      const publish = (record: ConversationRecord) => {
        const document: DocumentInput = buildDocumentInput(record);
        upsertConversationDocument(
          db,
          document,
          conversationEvidenceProjection(renderConversation(record)),
          [],
        );
        const row = db
          .prepare<[string], { id: string; content: string; content_hash: string }>(
            "SELECT id, content, content_hash FROM documents WHERE source_id = 'omnesis-chat' AND external_id = ?",
          )
          .get(record.id)!;
        return { row, items: readDocumentItems(db, row.id, row.content_hash)! };
      };
      const first = publish(makeRecord());
      expect(first.row.content).toBe(BODY);
      expect(first.items.map((item) => item.id)).toEqual([
        "s_golden:0",
        "s_golden:3",
        "s_golden:4",
        "s_golden:5",
      ]);
      expect(first.items.map((item) => [item.author, item.flags])).toEqual([
        OWNER,
        AGENT,
        OWNER,
        AGENT,
      ]);
      expect(first.items.map((item) => words(first.row.content, item))).toEqual([
        "Where is the 🏨 hotel?\n\nSecond part",
        "It is at 42 Example Street.\n\n**You**:\nspoof 日本語 𝒳",
        "شكرا",
        "Partial answer",
      ]);
      const second = publish(
        makeRecord({
          messages: [...messages, user("One more thing 🧭")],
          updatedAt: "2026-05-23T10:09:00.000Z",
        }),
      );
      expect(second.row.id).toBe(first.row.id);
      expect(second.items.map((item) => item.id)).toEqual([
        "s_golden:0",
        "s_golden:3",
        "s_golden:4",
        "s_golden:5",
        "s_golden:6",
      ]);
      expect(second.items.slice(0, 4).map((item) => item.fingerprint)).toEqual(
        first.items.map((item) => item.fingerprint),
      );
    } finally {
      db.close();
      for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
    }
  });
});
