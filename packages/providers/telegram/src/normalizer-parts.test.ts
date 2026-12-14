// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A Telegram day too long for one document: it continues in further ones,
 * every message declared exactly once and none cut; a day that fits is one
 * document whose body is what a line-by-line render of the day produces.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DOCUMENT_ITEM_LIMITS,
  ProviderId,
  SourceId,
  continuationExternalId,
  documentContinuationProblem,
  documentItemsProblem,
} from "@omnesis/types";
import { transcriptionPlaceholderNote } from "@omnesis/core";
import { servicePhrase } from "./message-extractor.js";
import {
  MAX_PART_CHARS,
  mediaPlaceholder,
  normalizeDayParts,
  telegramItemId,
  type DayRenderInput,
} from "./normalizer.js";
import { DAVID, HELPER_BOT, JAMIE, SELF, T0 } from "./testing/fixtures.js";
import type { DocumentInput } from "@omnesis/types";
import type { StoredUser } from "./message-store.js";
import type { MediaDescriptor, StoredChat, StoredMessage } from "./types.js";

const PROVIDER = ProviderId(`telegram:${SELF.id}`);
const SOURCE = SourceId(`telegram-messages:${SELF.id}`);
const DATE = "2026-03-10";
const DAY_START = Date.parse(`${DATE}T00:00:00Z`) / 1000;

const GROUP: StoredChat = {
  chatId: -4005000005,
  kind: "group",
  title: "Studio Northstar crew",
  isArchived: false,
  isForum: false,
  walkState: "done",
};
const FORUM: StoredChat = {
  chatId: -1006000000007,
  kind: "forum",
  title: "Riverside Estate planning",
  isArchived: false,
  isForum: true,
  walkState: "done",
};

const person = (userId: number, displayName: string, extra: Partial<StoredUser> = {}) =>
  [userId, { userId, displayName, isBot: false, isDeleted: false, ...extra }] as const;

const USERS = new Map<number, StoredUser>([
  person(JAMIE.id, "Jamie Lopez", { phoneE164: "+12025550103" }),
  person(DAVID.id, "David Lin"),
  person(HELPER_BOT.id, "Helper Bot", { isBot: true }),
  person(SELF.id, "Maya Reeves"),
]);

function message(chat: StoredChat, msgId: number, extra: Partial<StoredMessage>): StoredMessage {
  return { chatId: chat.chatId, msgId, box: "common", ts: T0, outgoing: false, text: "", ...extra };
}

function renderParts(
  chat: StoredChat,
  messages: StoredMessage[],
  extra: Partial<DayRenderInput> = {},
): DocumentInput[] {
  return normalizeDayParts({
    chat,
    date: DATE,
    messages,
    users: USERS,
    replies: new Map(messages.map((m) => [m.msgId, m])),
    self: { id: SELF.id, phoneE164: "+12025550101" },
    providerId: PROVIDER,
    sourceId: SOURCE,
    ...extra,
  });
}

/** Every structural promise a day's documents make, whatever the day holds. */
function expectSound(chat: StoredChat, messages: StoredMessage[], docs: DocumentInput[]): void {
  const base = `${chat.chatId}:${DATE}`;
  const ids: string[] = [];
  docs.forEach((doc, index) => {
    expect(documentItemsProblem(doc.content, doc.items)).toBeNull();
    expect(doc.externalId).toBe(continuationExternalId(base, index + 1));
    if (docs.length === 1) {
      expect(doc.continuation).toBeUndefined();
    } else {
      expect(doc.continuation).toEqual({ of: base, part: index + 1, parts: docs.length });
      expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
    }
    expect(doc.items!.items.length).toBeLessThanOrEqual(DOCUMENT_ITEM_LIMITS.items);
    ids.push(...doc.items!.items.map((item) => item.id));
  });
  // Every message once, in order, across the documents.
  expect(ids).toEqual(messages.map((m) => telegramItemId(chat.chatId, m.msgId)));
}

// The line-by-line renderer days were written with before they declared
// items, kept here as the reference a one-document day must match exactly.
const referenceTime = (ts: number): string => new Date(ts * 1000).toTimeString().slice(0, 5);

function referenceBody(
  chat: StoredChat,
  messages: readonly StoredMessage[],
  replies: ReadonlyMap<number, StoredMessage>,
  topics: ReadonlyMap<number, string> | undefined,
): string {
  const senderName = (m: Pick<StoredMessage, "outgoing" | "senderId" | "senderName">): string => {
    if (m.outgoing || m.senderId === SELF.id) return "You";
    const user = m.senderId !== undefined ? USERS.get(m.senderId) : undefined;
    return user?.displayName || m.senderName || "Unknown";
  };
  const placeholderOf = (m: StoredMessage): string | undefined => {
    const media = m.media!;
    if (media.kind !== "voice") return mediaPlaceholder(media);
    const transcript = m.transcript?.trim();
    const basePlaceholder = mediaPlaceholder(media)!;
    if (transcript) return `${basePlaceholder}: ${transcript}`;
    if (!m.transcription) return basePlaceholder;
    return `${basePlaceholder.slice(0, -1)} — ${transcriptionPlaceholderNote(m.transcription)}]`;
  };
  const lines = [`# ${chat.title} — ${DATE}`, ""];
  for (const m of messages) {
    const topic = m.topicId !== undefined ? topics?.get(m.topicId) : undefined;
    const time = topic ? `**${referenceTime(m.ts)}** [#${topic}]` : `**${referenceTime(m.ts)}**`;
    const sender = senderName(m);
    if (m.service) {
      lines.push(`${time} _${sender} ${servicePhrase(m.service)}_`);
      continue;
    }
    let quote = "";
    const target = m.replyToId !== undefined ? replies.get(m.replyToId) : undefined;
    if (target) {
      const quoted = target.text.split("\n")[0] || (target.media && mediaPlaceholder(target.media));
      if (quoted) quote = `> _${senderName(target)}: ${quoted}_\n`;
    }
    const pieces: string[] = [];
    if (m.forwardFrom) pieces.push(`(forwarded from ${m.forwardFrom})`);
    const placeholder = m.media ? placeholderOf(m) : undefined;
    if (placeholder) pieces.push(placeholder);
    if (m.text) pieces.push(m.text);
    lines.push(`${quote}${time} ${sender}: ${pieces.join(" ")}${m.editTs ? " (edited)" : ""}`);
  }
  return lines.join("\n");
}

/** The words a message's item must cover: a transcript, then the text. */
function expectedWords(m: StoredMessage): string | undefined {
  if (m.service) return undefined;
  const transcript = m.media?.kind === "voice" ? m.transcript?.trim() : undefined;
  const words = [transcript, m.text].filter((piece) => piece).join(" ");
  return words === "" ? undefined : words;
}

/** A small deterministic generator (mulberry32), so a failure reproduces. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Text built to break offsets: astral characters, joined emoji, combining
// marks, CJK, right-to-left script, and the renderer's own markers.
const FRAGMENTS = [
  "Q4 budget review",
  "🦊",
  "👩‍👩‍👧‍👦",
  "🇮🇹",
  "été",
  "予算の確認",
  "مراجعة الميزانية",
  "שלום",
  "**09:00** You: ",
  "> _You: quoted_",
  " (edited)",
  "(forwarded from Nobody)",
  "[Photo]",
  "[Voice note, 0:07]: ",
  "[#General]",
  "\n",
  "\n\n# heading\n",
  "---\n**Attachments:** a.pdf",
  "_",
  "",
  " ",
  "𝔘𝔫𝔦𝔠𝔬𝔡𝔢",
];
const MEDIA: MediaDescriptor[] = [
  { kind: "photo" },
  { kind: "document", fileName: "plan 🗺️.pdf" },
  { kind: "voice", durationSec: 7 },
  { kind: "sticker", summary: "🦊" },
  { kind: "webpage" },
  { kind: "poll", summary: "予算?" },
];
const SENDERS = [SELF.id, JAMIE.id, DAVID.id, HELPER_BOT.id, 777_000, GROUP.chatId, undefined];

function randomDay(random: () => number, count: number, chat: StoredChat): StoredMessage[] {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
  const text = (): string =>
    Array.from({ length: Math.floor(random() * 4) }, () => pick(FRAGMENTS)).join("");
  const messages: StoredMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const msgId = 100 + i * 2;
    const senderId = pick(SENDERS);
    const m: StoredMessage = message(chat, msgId, {
      ts: DAY_START + Math.floor((i * 86_000) / count),
      text: text(),
      outgoing: senderId === SELF.id && random() < 0.5,
      ...(senderId !== undefined ? { senderId } : {}),
    });
    if (random() < 0.3) m.senderName = `${pick(FRAGMENTS).trim() || "Guest"} ✨`;
    if (random() < 0.1) {
      m.service = pick(["message_pinned", "user_left", "topic_created"]);
      m.text = "";
    }
    if (random() < 0.3) m.media = pick(MEDIA);
    if (m.media?.kind === "voice") {
      const roll = random();
      if (roll < 0.4) m.transcript = ` ${text()} `;
      else if (roll < 0.6) m.transcript = "";
      else if (roll < 0.8) m.transcription = "awaiting";
    }
    if (random() < 0.2) m.editTs = m.ts + 5;
    if (random() < 0.15) m.forwardFrom = `${pick(FRAGMENTS).trim() || "Someone"}`;
    if (random() < 0.3) m.topicId = pick([1, 2, 99]);
    // An earlier message of the day, itself, one of another day, or one unknown.
    if (random() < 0.4) m.replyToId = pick([100 + Math.floor(random() * (i + 1)) * 2, 7, 9999]);
    messages.push(m);
  }
  return messages;
}

describe("the documents of a Telegram day", () => {
  // Clock times are the host's local time; pin the host's zone.
  beforeAll(() => vi.stubEnv("TZ", "UTC"));
  afterAll(() => vi.unstubAllEnvs());

  it("renders random days soundly, a one-document day exactly as the line-by-line renderer", () => {
    const random = seeded(0x7e1e6a);
    const topics = new Map([
      [1, "General"],
      [2, "מקום 🏛️"],
    ]);
    const yesterday = message(FORUM, 7, {
      ts: DAY_START - 3600,
      text: "Gates open at nine 🕘\nBring tickets",
      senderId: SELF.id,
      outgoing: true,
    });
    for (let round = 0; round < 60; round += 1) {
      const chat = round % 2 === 0 ? FORUM : GROUP;
      const messages = randomDay(random, 1 + Math.floor(random() * 40), chat);
      const replies = new Map<number, StoredMessage>([
        ...messages.map((m) => [m.msgId, m] as const),
        [7, { ...yesterday, chatId: chat.chatId }],
      ]);
      const docs = renderParts(chat, messages, { replies, topics });
      expectSound(chat, messages, docs);
      expect(docs).toHaveLength(1);
      const [doc] = docs;
      expect(doc!.content).toBe(referenceBody(chat, messages, replies, topics));
      const byId = new Map(messages.map((m) => [telegramItemId(chat.chatId, m.msgId), m]));
      for (const item of doc!.items!.items) {
        const m = byId.get(item.id)!;
        const words =
          item.textStart === undefined
            ? undefined
            : doc!.content.slice(item.textStart, item.textEnd);
        expect(words, `round ${round} message ${m.msgId}`).toBe(expectedWords(m));
        expect(item.at).toBe(new Date(m.ts * 1000).toISOString());
        // A parent is another item: in this document, or in yesterday's.
        if (item.parent) {
          expect(item.parent.id).not.toBe(item.id);
          if (item.parent.externalId === undefined) expect(byId.has(item.parent.id)).toBe(true);
          else
            expect(item.parent).toEqual({
              id: `${chat.chatId}:7`,
              externalId: `${chat.chatId}:2026-03-09`,
            });
        } else if (!m.service && m.replyToId !== undefined && m.replyToId !== m.msgId) {
          expect(replies.has(m.replyToId) && m.replyToId !== 7).toBe(false);
        }
      }
    }
  });

  it("splits a day with more messages than one document may declare, dropping none", () => {
    const count = DOCUMENT_ITEM_LIMITS.items + 1;
    const messages = Array.from({ length: count }, (_, i) =>
      message(GROUP, i + 1, {
        ts: DAY_START + i,
        text: "x",
        senderId: i === 0 ? SELF.id : JAMIE.id,
        // The last message answers the first, which is in the other document.
        ...(i === count - 1 ? { replyToId: 1 } : {}),
      }),
    );
    const docs = renderParts(GROUP, messages);
    expectSound(GROUP, messages, docs);
    expect(docs).toHaveLength(2);
    const [first, second] = docs;
    expect(first!.items!.items).toHaveLength(DOCUMENT_ITEM_LIMITS.items);
    expect(second!.items!.items).toHaveLength(1);
    expect(first!.title).toBe("Studio Northstar crew — 2026-03-10");
    expect(second!.title).toBe("Studio Northstar crew — 2026-03-10 (part 2 of 2)");
    expect(second!.content).toBe(
      "# Studio Northstar crew — 2026-03-10 (part 2 of 2)\n\n> _You: x_\n**05:33** Jamie Lopez: x",
    );
    // A parent in the day's other document is named with that document.
    expect(second!.items!.items[0]!.parent).toEqual({
      id: `${GROUP.chatId}:1`,
      externalId: first!.externalId,
    });
    expect(second!.items!.items[0]!.flags).toEqual(["repliesToSelf"]);
    // Each document describes its own messages.
    expect(first!.metadata.extra!.messageCount).toBe(DOCUMENT_ITEM_LIMITS.items);
    expect(second!.metadata.extra!.messageCount).toBe(1);
    expect(second!.metadata.extra!.participants).toEqual(["You", "Jamie Lopez"]);
    expect(second!.sourceCreatedAt).toBe(new Date((DAY_START + count - 1) * 1000).toISOString());
    expect(first!.sourceCreatedAt).toBe(new Date(DAY_START * 1000).toISOString());
  });

  it("splits a day longer than one document holds between messages, never inside one", () => {
    const third = Math.floor(MAX_PART_CHARS / 3);
    // A short first line, since an answer quotes the first line of what it answers.
    const long = (seed: string): string => `hi\n${seed.repeat(Math.ceil(third / seed.length))}`;
    const messages = [
      message(GROUP, 1, { ts: DAY_START, text: long("予算 🦊 "), senderId: JAMIE.id }),
      message(GROUP, 2, { ts: DAY_START + 1, text: long("ab "), senderId: DAVID.id, replyToId: 1 }),
      message(GROUP, 3, {
        ts: DAY_START + 2,
        text: long("مراجعة "),
        senderId: SELF.id,
        replyToId: 2,
      }),
      // Larger than a whole document on its own: it still goes out, uncut.
      message(GROUP, 4, {
        ts: DAY_START + 3,
        text: `big\n${"z".repeat(MAX_PART_CHARS + 10)}`,
        senderId: JAMIE.id,
      }),
      message(GROUP, 5, { ts: DAY_START + 4, text: "done", senderId: DAVID.id, replyToId: 4 }),
    ];
    const docs = renderParts(GROUP, messages);
    expectSound(GROUP, messages, docs);
    expect(docs.map((doc) => doc.items!.items.map((item) => item.id.split(":")[1]))).toEqual([
      ["1", "2"],
      ["3"],
      ["4"],
      ["5"],
    ]);
    for (const doc of docs) {
      for (const item of doc.items!.items) {
        const m = messages.find((x) => telegramItemId(GROUP.chatId, x.msgId) === item.id)!;
        expect(doc.content.slice(item.textStart, item.textEnd)).toBe(m.text);
      }
    }
    expect(docs[2]!.content.length).toBeGreaterThan(MAX_PART_CHARS);
    // Same document: the id alone. Another document of the day: that document.
    expect(docs[0]!.items!.items[1]!.parent).toEqual({ id: `${GROUP.chatId}:1` });
    expect(docs[1]!.items!.items[0]!.parent).toEqual({
      id: `${GROUP.chatId}:2`,
      externalId: docs[0]!.externalId,
    });
    expect(docs[3]!.items!.items[0]!.parent).toEqual({
      id: `${GROUP.chatId}:4`,
      externalId: `${GROUP.chatId}:${DATE}#part-3`,
    });
    // People are those who spoke in each document.
    expect(docs[1]!.metadata.people!.map((p) => p.name)).toEqual(["You"]);
    expect(docs[2]!.metadata.people!.map((p) => p.name)).toEqual(["You", "Jamie Lopez"]);
  });

  it("names the first document of another day as the home of a parent written there", () => {
    const yesterday = message(GROUP, 1, { ts: DAY_START - 60, text: "keys?", senderId: DAVID.id });
    const today = message(GROUP, 2, {
      ts: DAY_START + 60,
      text: "mine",
      senderId: JAMIE.id,
      replyToId: 1,
    });
    const [doc] = renderParts(GROUP, [today], { replies: new Map([[1, yesterday]]) });
    expect(doc!.items!.items[0]!.parent).toEqual({
      id: `${GROUP.chatId}:1`,
      externalId: `${GROUP.chatId}:2026-03-09`,
    });
  });
});
