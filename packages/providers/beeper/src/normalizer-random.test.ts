// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * Randomized chats, from a fixed seed, rendered and checked against an
 * independent statement of what a chat day reads as: one line per message,
 * `**HH:MM** name: words [attachment] _(edited)_ _(reactions: …)_`, under a
 * title line. Every declaration is checked by the contract's own validator,
 * every text range against the words it should hold, and every id for being
 * declared once across all documents of all chats.
 */

import { describe, expect, test } from "vitest";
import { cleanPersonName, htmlToMarkdown } from "@omnesis/core";
import {
  documentContinuationProblem,
  documentItemsProblem,
  personIdentifiers,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import { beeperItemId, MAX_PART_CHARS, normalizeChat } from "./normalizer.js";
import { parseChat, parseMessage, utcDay } from "./types.js";
import type { DocumentInput } from "@omnesis/types";
import type { BeeperAccount, BeeperChat, BeeperMessage } from "./types.js";

const ctx = {
  providerId: ProviderId("beeper:nova-beeper.example"),
  sourceId: SourceId("beeper:nova-beeper.example"),
};

const OWNER_ID = "@linkedin_nova:beeper.example";
const OWNER_NAME = "Nova 🚀";
const account: BeeperAccount = {
  accountID: "linkedin",
  network: "LinkedIn",
  bridge: { id: "linkedin", type: "linkedin", provider: "cloud" },
  user: { id: OWNER_ID, fullName: OWNER_NAME, isSelf: true },
  status: "connected",
};

/** A small deterministic generator (mulberry32). */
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

const NAMES = [
  "Maya Reeves",
  "Zoë 👩‍🚀 Lin",
  "李雷",
  "דנה לוי",
  "Álex",
  "Sam: **bold**",
  "_(edited)_ Jo",
  "↳ Kit [image]",
  "𝒥amie",
];

const TEXTS = [
  "On my way",
  "",
  "   ",
  "😀👨‍👩‍👧‍👦🏳️‍🌈",
  "𝔘𝔫𝔦𝔠𝔬𝔡𝔢 𝔱𝔢𝔵𝔱",
  "漢字かな交じり文",
  "مرحبا بالعالم",
  "été combining",
  "line one\nline two\n\nline four",
  "**09:15** Maya Reeves: a line inside a line",
  "ends with _(edited)_",
  "[image: plan.png] _(reactions: 👍)_",
  "# heading\n\n**bold**",
  "a < b & c > d",
  "<p>Rich <b>text</b> &amp; more</p>",
  "  padded  ",
  "\ud83d",
];

interface Generated {
  chat: BeeperChat;
  messages: BeeperMessage[];
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]!;
}

function generate(random: () => number, chatId: string, longTexts: boolean): Generated {
  const isGroup = random() < 0.5;
  const others = Array.from({ length: isGroup ? 3 : 1 }, (_, index) => ({
    id: `@linkedin_p${index}:beeper.example`,
    fullName: pick(random, NAMES),
  }));
  const chat = parseChat({
    id: chatId,
    accountID: "linkedin",
    network: "LinkedIn",
    title: isGroup ? "Launch crew" : undefined,
    type: isGroup ? "group" : "single",
    participants: {
      items: [
        { id: OWNER_ID, fullName: OWNER_NAME, isSelf: true },
        ...others,
        { id: "@linkedin_bot:beeper.example", fullName: "Digest", isNetworkBot: true },
      ],
    },
  })!;
  const count = 1 + Math.floor(random() * 30);
  const messages: BeeperMessage[] = [];
  for (let index = 0; index < count; index++) {
    const fromSelf = random() < 0.3;
    const fromBot = !fromSelf && random() < 0.1;
    const sender = fromBot
      ? { id: "@linkedin_bot:beeper.example", fullName: "Digest" }
      : pick(random, others);
    const day = 6 + Math.floor(random() * 3);
    const minute = Math.floor(random() * 1440);
    const timestamp = new Date(Date.UTC(2026, 2, day, 0, minute, index % 60)).toISOString();
    const attachments: unknown[] = [];
    const attachmentCount = random() < 0.25 ? 1 + Math.floor(random() * 2) : 0;
    for (let a = 0; a < attachmentCount; a++) {
      attachments.push(
        random() < 0.5
          ? {
              type: "audio",
              isVoiceNote: true,
              duration: 65,
              ...(random() < 0.7 ? { transcription: { transcription: pick(random, TEXTS) } } : {}),
            }
          : { type: "img", fileName: random() < 0.5 ? "plan 📎.png" : undefined },
      );
    }
    let text = pick(random, TEXTS);
    if (longTexts && random() < 0.4) {
      text = `${"x".repeat(20_000 + Math.floor(random() * 90_000))} 😀`;
    }
    const linked = index > 0 && random() < 0.3 ? `m-${Math.floor(random() * count)}` : undefined;
    const parsed = parseMessage({
      // The same ids in every chat: only the chat tells two items apart.
      id: `m-${index}`,
      senderID: fromSelf ? OWNER_ID : sender.id,
      senderName: fromSelf ? OWNER_NAME : sender.fullName,
      timestamp,
      sortKey: String(index).padStart(6, "0"),
      type: random() < 0.05 ? "NOTICE" : "TEXT",
      text,
      isSender: fromSelf,
      ...(random() < 0.05 ? { isDeleted: true } : {}),
      ...(random() < 0.05 ? { isHidden: true } : {}),
      ...(random() < 0.2 ? { editedTimestamp: timestamp } : {}),
      ...(linked ? { linkedMessageID: linked } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(random() < 0.2 ? { reactions: [{ reactionKey: "👍" }, { reactionKey: "👍" }] } : {}),
    });
    if (parsed) messages.push(parsed);
  }
  return { chat, messages };
}

/** The words of a message's text, stated independently of the normalizer. */
function expectedText(message: BeeperMessage): string {
  const raw = (message.text ?? "").trim();
  return /<\/?[a-z][^>]*>|&(?:[a-z]{2,8}|#\d{1,6}|#x[0-9a-f]{1,5});/i.test(raw)
    ? htmlToMarkdown(raw).trim()
    : raw;
}

function expectedPlaceholder(a: BeeperMessage["attachments"][number]): string {
  const kind = a.isVoiceNote ? "voice note" : a.type === "img" ? "image" : "file";
  const duration = typeof a.duration === "number" && a.duration > 0 ? " 1:05" : "";
  return a.fileName?.trim() ? `[${kind}${duration}: ${a.fileName.trim()}]` : `[${kind}${duration}]`;
}

const spoken = (a: BeeperMessage["attachments"][number]): string =>
  a.transcription?.transcription.trim() ?? "";

function rendersLine(message: BeeperMessage): boolean {
  if (message.isDeleted || message.isHidden || message.type === "NOTICE") return false;
  return expectedText(message).length > 0 || message.attachments.length > 0;
}

/** The line a message reads as: the format chat days had before they declared items. */
function expectedLine(message: BeeperMessage): string {
  const who = message.isSender
    ? OWNER_NAME
    : (cleanPersonName(message.senderName ?? undefined) ?? "Unknown");
  const pieces = [
    expectedText(message),
    ...message.attachments.map((a) =>
      spoken(a) ? `${expectedPlaceholder(a)} ${spoken(a)}` : expectedPlaceholder(a),
    ),
  ].filter((piece) => piece.length > 0);
  const reactions = message.reactions.length > 0 ? " _(reactions: 👍×2)_" : "";
  const time = new Date(message.time).toISOString().slice(11, 16);
  return `**${time}** ${who}: ${pieces.join(" ")}${message.edited ? " _(edited)_" : ""}${reactions}`;
}

/** What the text range of a message should hold; `undefined` when it has no words. */
function expectedWords(message: BeeperMessage): string | undefined {
  const text = expectedText(message);
  if (text) return text;
  const first = message.attachments[0];
  return first && spoken(first) ? spoken(first) : undefined;
}

function ordered(messages: BeeperMessage[]): BeeperMessage[] {
  return [...messages].sort((a, b) =>
    a.time !== b.time ? a.time - b.time : a.sortKey! < b.sortKey! ? -1 : 1,
  );
}

function check(generated: Generated[], docsByChat: DocumentInput[][]): void {
  const everyId = new Set<string>();
  generated.forEach(({ chat, messages }, chatIndex) => {
    const docs = docsByChat[chatIndex]!;
    const byId = new Map(messages.map((m) => [beeperItemId(chat.id, m.id), m]));
    const holder = new Map<string, string>();
    for (const doc of docs) {
      for (const item of doc.items!.items) holder.set(item.id, doc.externalId);
    }
    const days = new Map<string, DocumentInput[]>();
    for (const doc of docs) {
      expect(documentItemsProblem(doc.content, doc.items), doc.externalId).toBeNull();
      if (doc.continuation) {
        expect(documentContinuationProblem(doc.externalId, doc.continuation)).toBeNull();
      }
      const day = String(doc.metadata.extra?.date);
      days.set(day, [...(days.get(day) ?? []), doc]);
      for (const item of doc.items!.items) {
        expect(everyId.has(item.id), `item ${item.id} is declared twice`).toBe(false);
        everyId.add(item.id);
        const message = byId.get(item.id)!;
        expect(item.at).toBe(new Date(message.time).toISOString());
        expect(utcDay(message.time)).toBe(day);
        expect(doc.content.slice(item.start, item.end)).toBe(expectedLine(message));
        const words =
          item.textStart === undefined
            ? undefined
            : doc.content.slice(item.textStart, item.textEnd);
        expect(words).toBe(expectedWords(message));
        expect(item.flags?.includes("fromSelf") ?? false).toBe(message.isSender);
        expect(item.author?.isSelf ?? false).toBe(message.isSender);
        expect(item.flags?.includes("edited") ?? false).toBe(message.edited);
        expect(item.flags?.includes("automated") ?? false).toBe(
          message.senderID === "@linkedin_bot:beeper.example",
        );
        if (!message.isSender && message.senderID !== "@linkedin_bot:beeper.example") {
          // The author is one of the document's people, by the same identifiers.
          const known = (doc.metadata.people ?? []).map((person) =>
            JSON.stringify(personIdentifiers(person)),
          );
          expect(known).toContain(JSON.stringify(item.author?.identifiers));
        } else {
          expect(item.author?.identifiers).toBeUndefined();
        }
        const linked = message.linkedMessageID
          ? byId.get(beeperItemId(chat.id, message.linkedMessageID))
          : undefined;
        if (linked && linked !== message && rendersLine(linked)) {
          const parentId = beeperItemId(chat.id, linked.id);
          expect(item.parent?.id).toBe(parentId);
          const at = holder.get(parentId)!;
          expect(item.parent?.externalId).toBe(at === doc.externalId ? undefined : at);
          expect(item.flags?.includes("repliesToSelf") ?? false).toBe(linked.isSender);
        } else {
          expect(item.parent).toBeUndefined();
          expect(item.flags?.includes("repliesToSelf") ?? false).toBe(false);
        }
      }
    }
    // Every message that renders a line is in exactly one document of its day, in order.
    const expectedDays = new Map<string, BeeperMessage[]>();
    for (const message of ordered(messages).filter(rendersLine)) {
      const day = utcDay(message.time);
      expectedDays.set(day, [...(expectedDays.get(day) ?? []), message]);
    }
    expect([...days.keys()].sort()).toEqual([...expectedDays.keys()].sort());
    for (const [day, dayMessages] of expectedDays) {
      const parts = days.get(day)!;
      expect(parts.flatMap((doc) => doc.items!.items.map((item) => item.id))).toEqual(
        dayMessages.map((m) => beeperItemId(chat.id, m.id)),
      );
      parts.forEach((doc, index) => {
        expect(doc.continuation).toEqual({
          of: parts[0]!.externalId,
          part: index + 1,
          parts: parts.length,
        });
        expect(doc.metadata.extra?.messageCount).toBe(doc.items!.items.length);
        if (doc.content.length > MAX_PART_CHARS) expect(doc.items!.items).toHaveLength(1);
      });
      if (parts.length === 1) {
        // One document: the body chat days had before they declared items.
        const doc = parts[0]!;
        expect(doc.continuation).toEqual({ of: doc.externalId, part: 1, parts: 1 });
        expect(doc.content).toBe(
          [`# ${doc.title}`, "", ...dayMessages.map(expectedLine)].join("\n"),
        );
      } else {
        const lines = parts.flatMap((doc) => doc.content.split("\n\n").slice(1).join("\n\n"));
        expect(lines.join("\n")).toBe(dayMessages.map(expectedLine).join("\n"));
      }
    }
  });
}

describe("randomized Beeper chats", () => {
  test("every day that fits one document reads as it did before items, each message one item", () => {
    const random = seeded(20261214);
    for (let round = 0; round < 150; round++) {
      const generated = [
        generate(random, "!a:beeper.example", false),
        generate(random, "!b:beeper.example", false),
      ];
      const docs = generated.map(({ chat, messages }) =>
        normalizeChat(chat, messages, { ...ctx, account }),
      );
      check(generated, docs);
      for (const doc of docs.flat())
        expect(doc.continuation).toEqual({ of: doc.externalId, part: 1, parts: 1 });
    }
  });

  test("days of very long messages continue in further documents with nothing cut or lost", () => {
    const random = seeded(7);
    let split = 0;
    for (let round = 0; round < 25; round++) {
      const generated = [generate(random, "!long:beeper.example", true)];
      const docs = generated.map(({ chat, messages }) =>
        normalizeChat(chat, messages, { ...ctx, account }),
      );
      check(generated, docs);
      split += docs.flat().filter((doc) => doc.continuation).length;
    }
    expect(split).toBeGreaterThan(10);
  });

  test("rendering is the same whatever order the messages arrive in", () => {
    const random = seeded(99);
    for (let round = 0; round < 30; round++) {
      const { chat, messages } = generate(random, "!a:beeper.example", false);
      const shuffled = [...messages].sort(() => random() - 0.5);
      expect(normalizeChat(chat, shuffled, { ...ctx, account })).toEqual(
        normalizeChat(chat, messages, { ...ctx, account }),
      );
    }
  });
});
