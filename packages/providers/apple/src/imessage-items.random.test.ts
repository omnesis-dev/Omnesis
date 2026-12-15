// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Randomized iMessage days, from a fixed seed: whatever a day holds, its
 * declaration is sound, every message that can be an item is one exactly
 * once, each item's ranges hold exactly its rendering and its words, its
 * author carries the identifiers of that person's participant entry, and
 * declaring items changes nothing in the body.
 */

import { describe, expect, test } from "vitest";
import { DOCUMENT_ITEM_LIMITS, ProviderId, SourceId, documentItemsProblem } from "@omnesis/types";
import { appleIMessageDocumentProfile } from "./document-profiles.js";
import {
  imessageItemId,
  normalizeDayChat,
  normalizeDayChatParts,
  replyTargetGuid,
} from "./imessage-normalizer.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { IMessageReplyTarget } from "./imessage-normalizer.js";
import type { IMessageChatInfo, ParsedIMessage } from "./imessage-types.js";

const DAY = "2024-03-08";
const PROVIDER = ProviderId("apple:test");
const SELF_EMAIL = "owner@example.com";
const SELF_PHONE = "+14155550100";
const HANDLES = [
  "+14155550123",
  "+14155550124",
  "Maya.Reeves@Example.com",
  "12345",
  "STELLARSND",
  "Unknown",
  SELF_EMAIL,
];
const NAMES = [
  undefined,
  "Maya Reeves",
  "Jamie 🎸 Lopez",
  "名前 太郎",
  "أحمد",
  "A**B**",
  "Ñame",
  "x".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 5),
];
const TEXTS = [
  "",
  "On my way",
  "line one\r\nline two",
  "**08:16** You: not a heading\n  → Loved",
  "[Image: not-a-file.jpg] [Audio, 0:05]: no",
  "👩‍👩‍👧‍👦 family 🇫🇷 flag 👍🏽",
  "é ä ñ combining",
  "漢字かなカナ 한국어",
  "שלום עולם مرحبا بالعالم",
  "trailing spaces   \n",
  "\n\nleading breaks",
  "write to jamie@example.org or +1 (555) 010-0142",
  "\u{1F600}",
  "a".repeat(100_000),
];

/** mulberry32: a small generator with a fixed seed, so a failure reproduces. */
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

interface Day {
  chat: IMessageChatInfo;
  account: string;
  messages: ParsedIMessage[];
  targets: Map<string, IMessageReplyTarget>;
}

function randomDay(random: () => number, label: string): Day {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const isGroup = random() < 0.5;
  const chat: IMessageChatInfo = isGroup
    ? {
        chatIdentifier: `chat${label}`,
        displayName: random() < 0.3 ? null : pick(["Trail crew", "名前 🎸", "A**B**"]),
        isGroup: true,
        service: "iMessage",
        participantHandles: HANDLES.slice(0, 3),
        ...(random() < 0.5 ? { handleNames: { [HANDLES[0]!]: "Maya Reeves" } } : {}),
      }
    : {
        chatIdentifier: pick(HANDLES.slice(0, 5)),
        displayName: null,
        isGroup: false,
        service: pick(["iMessage", "SMS"]),
      };
  const count = 1 + Math.floor(random() * 14);
  const messages: ParsedIMessage[] = [];
  let rowId = 0;
  let time = Date.parse(`${DAY}T00:10:00Z`);
  for (let index = 0; index < count; index += 1) {
    time += Math.floor(random() * 3) * 61_000;
    const isFromMe = random() < 0.3;
    const handle = isGroup ? pick(HANDLES) : chat.chatIdentifier;
    const known = handle !== "Unknown" && random() < 0.9;
    const guid = random() < 0.05 ? "" : random() < 0.1 ? `${label}-dup` : `${label}-${index}`;
    const attachments: ParsedIMessage["attachments"] = [];
    if (random() < 0.3) {
      attachments.push({
        filename: pick(["IMG_0001.heic", "名前.pdf", "a]b[c.jpg"]),
        mimeType: pick(["image/heic", "application/pdf", null]),
        filePath: null,
        totalBytes: 10,
      });
    }
    if (random() < 0.3) {
      const transcript = pick([undefined, "", ...TEXTS.slice(1, 9)]);
      attachments.push({
        filename: "Audio Message.caf",
        mimeType: "audio/x-caf",
        filePath: null,
        totalBytes: 10,
        ...(transcript === undefined ? {} : { transcript }),
        ...(random() < 0.5 ? { durationSec: Math.floor(random() * 400) } : {}),
        ...(!transcript && random() < 0.5
          ? { transcription: pick(["awaiting", "no-speech", "audio-missing"] as const) }
          : {}),
      });
    }
    const message: ParsedIMessage = {
      rowId: (rowId += 1),
      guid,
      text: pick(TEXTS),
      date: new Date(time),
      isFromMe,
      isSystemMessage: random() < 0.08,
      sender: isFromMe ? "You" : handle,
      ...(isFromMe || !known ? {} : { contactId: handle }),
      ...(isFromMe ? {} : { senderName: pick(NAMES) }),
      service: chat.service,
      attachments,
    };
    if (random() < 0.3) {
      message.threadOriginatorGuid = pick([
        `${label}-${Math.floor(random() * count)}`,
        `${label}-dup`,
        "elsewhere-own",
        "elsewhere-theirs",
        "elsewhere-today",
        "never-stored",
        guid,
      ]);
    }
    if (random() < 0.3) message.replyToGuid = `${label}-${Math.floor(random() * count)}`;
    if (random() < 0.15) message.dateEdited = new Date(time + 5000);
    if (random() < 0.05) {
      message.dateRetracted = new Date(time + 9000);
      message.text = "";
    }
    messages.push(message);
    // Reactions are rows of their own, dated any time after their target.
    if (guid && random() < 0.3) {
      messages.push({
        rowId: (rowId += 1),
        guid: `${label}-tap-${index}`,
        text: "",
        date: new Date(time + 1000),
        isFromMe: random() < 0.5,
        isSystemMessage: false,
        sender: random() < 0.5 ? "You" : pick(HANDLES),
        service: chat.service,
        attachments: [],
        tapback: {
          type: pick(["Loved", "Liked", "🇫🇷"]),
          targetGuid: guid,
          action: random() < 0.85 ? "add" : "remove",
        },
      });
    }
  }
  const targets = new Map<string, IMessageReplyTarget>([
    ["elsewhere-own", { date: new Date("2024-03-01T23:59:59Z"), isFromMe: true }],
    ["elsewhere-theirs", { date: new Date("2024-02-27T00:00:00Z"), isFromMe: false }],
    ["elsewhere-today", { date: new Date(`${DAY}T05:00:00Z`), isFromMe: false }],
  ]);
  return { chat, account: pick([SELF_EMAIL, SELF_PHONE]), messages, targets };
}

function render(day: Day, messages = day.messages, chat = day.chat): DocumentInput {
  return normalizeDayChat(
    DAY,
    messages,
    chat,
    PROVIDER,
    SourceId(`apple-imessage:${day.account}`),
    false,
    day.targets,
  );
}

/** A chat whose identifier makes every item id too long, so every line is written undeclared. */
function undeclarable(chat: IMessageChatInfo): IMessageChatInfo {
  return { ...chat, chatIdentifier: `${chat.chatIdentifier}${"-".repeat(300)}` };
}

/** The body after its title line. */
function afterTitle(doc: DocumentInput): string {
  const title = `# ${doc.title}\n`;
  expect(doc.content.startsWith(title)).toBe(true);
  return doc.content.slice(title.length);
}

/** The words a message's item should point at; `undefined` for none. */
function expectedWords(message: ParsedIMessage): string | undefined {
  if (message.isSystemMessage) return undefined;
  if (message.text) return message.text;
  const clip = message.attachments.find(
    (attachment) => attachment.mimeType?.startsWith("audio/") && attachment.transcript,
  );
  return clip?.transcript;
}

function identifierValues(item: DocumentItem, kind: string): string[] {
  return (item.author?.identifiers ?? [])
    .filter((identifier) => identifier.kind === kind)
    .map((identifier) => identifier.value);
}

describe("random iMessage days", () => {
  const declaredFlags = [...(appleIMessageDocumentProfile.items?.flags ?? [])].sort();

  test("400 days keep every invariant of the item declaration", () => {
    const random = generator(20_261_214);
    const emittedFlags = new Set<string>();
    for (let iteration = 0; iteration < 400; iteration += 1) {
      const day = randomDay(random, `d${iteration}`);
      const doc = render(day);
      const where = `seed day ${iteration}`;
      expect(documentItemsProblem(doc.content, doc.items), where).toBeNull();
      const items = doc.items!.items;

      // Declaring items changes no byte of the body.
      const plain = render(day, day.messages, undeclarable(day.chat));
      expect(plain.items!.items, where).toEqual([]);
      expect(afterTitle(doc), where).toBe(afterTitle(plain));

      // Every message that can be an item is one, exactly once, in body order.
      const regular = day.messages
        .filter((message) => !message.tapback)
        .sort((a, b) => a.date.getTime() - b.date.getTime());
      const seen = new Set<string>();
      const declarable = regular.filter((message) => {
        if (!message.guid || seen.has(message.guid)) return false;
        seen.add(message.guid);
        return true;
      });
      expect(
        items.map((item) => item.id),
        where,
      ).toEqual(declarable.map((message) => imessageItemId(day.chat.chatIdentifier, message.guid)));

      const self = doc.metadata.people!.find((person) => person.isSelf)!;
      const groupLine =
        day.chat.isGroup && day.chat.displayName ? `\n**Group:** ${day.chat.displayName}\n` : "";
      items.forEach((item, index) => {
        const message = declarable[index]!;
        // The line as it is written when the message is alone and undeclared.
        // The last message of a repeated guid is the one reactions attach to.
        const alone = render(
          day,
          [
            message,
            ...day.messages.filter(
              (other) =>
                other.tapback?.targetGuid === message.guid &&
                regular.filter((m) => m.guid === message.guid).length === 1,
            ),
          ],
          undeclarable(day.chat),
        );
        if (regular.filter((m) => m.guid === message.guid).length === 1) {
          expect(doc.content.slice(item.start, item.end), where).toBe(
            afterTitle(alone).slice(groupLine.length + 1),
          );
        }
        const words =
          item.textStart === undefined
            ? undefined
            : doc.content.slice(item.textStart, item.textEnd);
        expect(words, where).toBe(expectedWords(message));
        expect(item.at, where).toBe(message.date.toISOString());

        for (const flag of item.flags ?? []) emittedFlags.add(flag);
        expect(item.flags?.includes("system") ?? false, where).toBe(message.isSystemMessage);
        if (message.isSystemMessage) {
          expect(item.author, where).toBeUndefined();
          expect(item.parent, where).toBeUndefined();
          return;
        }
        expect(item.flags?.includes("fromSelf") ?? false, where).toBe(message.isFromMe);
        expect(item.author?.isSelf ?? false, where).toBe(message.isFromMe);
        expect(item.flags?.includes("edited") ?? false, where).toBe(
          message.dateEdited !== undefined,
        );

        // The author is named by the identifiers of one participant entry.
        const emails = identifierValues(item, "email");
        const phones = identifierValues(item, "phone");
        if (message.isFromMe) {
          expect(emails, where).toEqual(self.emails ?? []);
          expect(phones, where).toEqual(self.phones ?? []);
        } else if (emails.length + phones.length > 0) {
          const entry = doc.metadata.people!.find(
            (person) =>
              person.role === "participant" &&
              emails.every((email) => person.emails?.includes(email)) &&
              phones.every((phone) => person.phones?.includes(phone)),
          );
          expect(entry, `${where}: ${JSON.stringify(item.author)}`).toBeDefined();
        }

        // A parent is another item of this day, or a message of another day.
        const target = replyTargetGuid(message);
        if (item.parent) {
          expect(item.parent.id, where).not.toBe(item.id);
          expect(item.parent.id, where).toBe(imessageItemId(day.chat.chatIdentifier, target!));
          if (item.parent.externalId === undefined) {
            expect(seen.has(target!), where).toBe(true);
          } else {
            const other = day.targets.get(target!)!;
            const otherDay = other.date.toISOString().slice(0, 10);
            expect(otherDay, where).not.toBe(DAY);
            expect(item.parent.externalId, where).toBe(`${day.chat.chatIdentifier}:${otherDay}`);
          }
        } else if (target) {
          expect(
            ["never-stored", "elsewhere-today"].includes(target) || !seen.has(target),
            where,
          ).toBe(true);
        }
      });
    }
    // The profile names exactly the flags a day can carry.
    expect([...emittedFlags].sort()).toEqual(declaredFlags);
  }, 120_000);

  test("60 days cut into small parts hold every item once and join back to the whole body", () => {
    const random = generator(77);
    for (let iteration = 0; iteration < 60; iteration += 1) {
      const day = randomDay(random, `p${iteration}`);
      const whole = render(day);
      const parts = normalizeDayChatParts(
        DAY,
        day.messages,
        day.chat,
        PROVIDER,
        SourceId(`apple-imessage:${day.account}`),
        false,
        day.targets,
        150,
      );
      const where = `seed day ${iteration}`;
      const groupLine =
        day.chat.isGroup && day.chat.displayName ? `\n**Group:** ${day.chat.displayName}\n` : "";
      const header = (part: DocumentInput): string => `# ${part.title}\n${groupLine}\n`;
      for (const part of parts) {
        expect(documentItemsProblem(part.content, part.items), where).toBeNull();
        expect(part.content.startsWith(header(part)), where).toBe(true);
      }
      expect(
        header(parts[0]!) + parts.map((part) => part.content.slice(header(part).length)).join("\n"),
        where,
      ).toBe(whole.content);
      expect(
        parts.flatMap((part) => part.items!.items.map((item) => item.id)),
        where,
      ).toEqual(whole.items!.items.map((item) => item.id));
      expect(
        parts.reduce((sum, part) => sum + Number(part.metadata.extra?.messageCount), 0),
        where,
      ).toBe(whole.metadata.extra?.messageCount);
      const holder = new Map<string, string>();
      for (const part of parts) {
        for (const item of part.items!.items) holder.set(item.id, part.externalId);
      }
      for (const part of parts) {
        for (const item of part.items!.items) {
          if (!item.parent || !holder.has(item.parent.id)) continue;
          const at = holder.get(item.parent.id)!;
          expect(item.parent.externalId, where).toBe(at === part.externalId ? undefined : at);
        }
      }
    }
  }, 120_000);
});
