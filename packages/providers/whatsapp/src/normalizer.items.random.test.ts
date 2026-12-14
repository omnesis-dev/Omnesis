// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Randomized days, from a fixed seed: whatever a day holds, its declaration
 * is sound, every message that can be an item is one exactly once, each
 * item's ranges hold exactly its rendering and its words, its author carries
 * the identifiers of that person's participant entry, and declaring items
 * changes nothing in the body.
 */

import { describe, test, expect } from "vitest";
import { DOCUMENT_ITEM_LIMITS, documentItemsProblem, ProviderId, SourceId } from "@omnesis/types";
import { normalizeDayChat, normalizeDayChatParts, whatsappItemId } from "./normalizer.js";
import whatsapp from "./index.js";
import type { QuotedMessageLocation } from "./normalizer.js";
import type { DocumentInput, DocumentItem } from "@omnesis/types";
import type { StoredChat, StoredContact, StoredMessage } from "./types.js";

/** JIDs are assembled from their parts so no literal reads as an address. */
const pn = (user: string): string => `${user}@s.whatsapp.net`;
const lid = (id: string): string => `${id}@lid`;

const ACCOUNT = "+12025550101";
const PROVIDER = ProviderId(`whatsapp:${ACCOUNT}`);
const SOURCE = SourceId(`whatsapp-messages:${ACCOUNT}`);
const DATE = "2024-03-08";
/** 2024-03-08T00:10:00Z: a day's messages stay inside the UTC day. */
const DAY_START = 1_709_856_600;
const GROUP = "120000000000000001@g.us";
const SELF_DEVICE = pn("12025550101:3");
const SENDERS = [
  pn("12025550123"),
  pn("12025550142"),
  lid("200000000000009"),
  lid("200000000000010"),
  SELF_DEVICE,
];

const TEXTS = [
  "",
  "On my way",
  "line one\r\nline two",
  "**bold** and > _Maya: quoted_",
  "[Image: not-a-file.jpg] [Voice note, 0:05]: no",
  "👩‍👩‍👧‍👦 family 🇫🇷 flag 👍🏽",
  "é ä ñ combining",
  "漢字かなカナ 한국어",
  "שלום עולם مرحبا بالعالم",
  "trailing spaces   \n",
  "\n\nleading breaks",
  "_(reaction)_ **12:00** You: ",
  "\u{1F600}",
  "a".repeat(100_000),
];
const NAMES = [
  "Maya",
  "",
  "Jamie 🎸",
  "名前 太郎",
  "أحمد",
  "A**B**",
  "> _quoted",
  "Ñame",
  "x".repeat(DOCUMENT_ITEM_LIMITS.nameChars + 5),
];
const TYPES: StoredMessage["type"][] = [
  "text",
  "image",
  "video",
  "audio",
  "document",
  "sticker",
  "media",
  "location",
  "contact",
  "reaction",
  "system",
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
  chatJid: string;
  messages: StoredMessage[];
  chat: StoredChat | undefined;
  contacts: Map<string, StoredContact>;
  lidPhoneMap: Map<string, string>;
  quotedElsewhere: Map<string, QuotedMessageLocation>;
}

function randomDay(random: () => number, label: string): Day {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const kind = pick(["group", "phone", "lid"] as const);
  const chatJid = kind === "group" ? GROUP : kind === "phone" ? SENDERS[0]! : SENDERS[2]!;
  const count = 1 + Math.floor(random() * 14);
  const messages: StoredMessage[] = [];
  let timestamp = DAY_START;
  for (let index = 0; index < count; index += 1) {
    timestamp += Math.floor(random() * 3) * 61;
    const type = pick(TYPES);
    const fromMe = random() < 0.3;
    const message: StoredMessage = {
      // Mostly ids of their own; some empty, some repeated, some past the bound.
      id:
        random() < 0.05
          ? ""
          : random() < 0.1
            ? `${label}-dup`
            : random() < 0.03
              ? "L".repeat(DOCUMENT_ITEM_LIMITS.idChars)
              : `${label}-${index}`,
      chatJid,
      senderJid: kind === "group" ? (fromMe ? SELF_DEVICE : pick(SENDERS)) : chatJid,
      senderName: pick(NAMES),
      fromMe,
      timestamp,
      type,
      text: pick(TEXTS),
    };
    if (random() < 0.35) {
      message.quotedText = pick(TEXTS);
      if (random() < 0.7) message.quotedSender = pick(SENDERS);
      message.quotedId = pick([
        `${label}-${Math.floor(random() * count)}`,
        `${label}-dup`,
        "elsewhere-own",
        "elsewhere-theirs",
        "elsewhere-today",
        "never-stored",
        message.id,
      ]);
    }
    if (type === "reaction") {
      message.reactionEmoji = pick(["👍", "❤️", "🇫🇷"]);
      message.reactionTargetId = `${label}-0`;
    }
    if (["image", "video", "audio", "document"].includes(type) && random() < 0.6) {
      message.media = {
        mimeType: "application/octet-stream",
        filename: pick(NAMES) || undefined,
        seconds: Math.floor(random() * 200),
        isVoiceNote: random() < 0.5,
      } as StoredMessage["media"];
    }
    if (type === "audio" && random() < 0.6) message.transcript = pick(TEXTS);
    if (random() < 0.2) message.mentionedJids = [pick([SELF_DEVICE, SENDERS[1]!])];
    if (random() < 0.2) message.edited = true;
    messages.push(message);
  }
  const chat: StoredChat | undefined =
    random() < 0.2
      ? undefined
      : {
          jid: chatJid,
          name: random() < 0.3 ? chatJid : pick(NAMES),
          isGroup: kind === "group",
          ...(kind === "group" && random() < 0.5 ? { participants: SENDERS.slice(0, 4) } : {}),
        };
  const contacts = new Map<string, StoredContact>();
  for (const jid of SENDERS.slice(0, 4)) {
    if (random() < 0.4) contacts.set(jid, { jid, name: pick(NAMES) });
  }
  const lidPhoneMap = new Map<string, string>(
    random() < 0.5 ? [["200000000000009", "+12025550177"]] : [],
  );
  const quotedElsewhere = new Map<string, QuotedMessageLocation>([
    ["elsewhere-own", { date: "2024-03-01", fromMe: true }],
    ["elsewhere-theirs", { date: "2024-02-27", fromMe: false }],
    ["elsewhere-today", { date: DATE, fromMe: false }],
  ]);
  return { chatJid, messages, chat, contacts, lidPhoneMap, quotedElsewhere };
}

function render(day: Day, messages = day.messages): DocumentInput {
  return normalizeDayChat(
    day.chatJid,
    DATE,
    messages,
    day.chat,
    day.contacts,
    PROVIDER,
    SOURCE,
    day.lidPhoneMap,
    undefined,
    false,
    day.quotedElsewhere,
  );
}

/** The words the sender wrote, as the body should show them; `undefined` for none. */
function expectedWords(message: StoredMessage): string | undefined {
  if (["text", "image", "video", "media"].includes(message.type)) return message.text || undefined;
  if (message.type === "audio") return message.transcript?.trim() || undefined;
  return undefined;
}

/** What one message renders as when it is the only one and no item: the body after the title. */
function lineOf(day: Day, message: StoredMessage): string {
  const doc = render(day, [{ ...message, id: "" }]);
  const header = `# ${doc.title}\n\n`;
  expect(doc.content.startsWith(header)).toBe(true);
  return doc.content.slice(header.length);
}

function identifierValues(item: DocumentItem, kind: string): string[] {
  return (item.author?.identifiers ?? [])
    .filter((identifier) => identifier.kind === kind)
    .map((identifier) => identifier.value);
}

describe("random WhatsApp days", () => {
  const declaredFlags = new Set<string>(whatsapp.documentEventProfile?.items?.flags ?? []);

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
      const plain = render(
        day,
        day.messages.map((message) => ({ ...message, id: "" })),
      );
      expect(plain.items!.items, where).toEqual([]);
      expect(doc.content, where).toBe(plain.content);

      // Every message that can be an item is one, exactly once, in body order.
      const seen = new Set<string>();
      const declarable = day.messages.filter((message) => {
        if (message.type === "reaction" || !message.id) return false;
        const id = whatsappItemId(day.chatJid, message.id);
        if (id.length > DOCUMENT_ITEM_LIMITS.idChars || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      expect(
        items.map((item) => item.id),
        where,
      ).toEqual(declarable.map((message) => whatsappItemId(day.chatJid, message.id)));

      const self = doc.metadata.people!.find((person) => person.name === "You")!;
      items.forEach((item, index) => {
        const message = declarable[index]!;
        expect(doc.content.slice(item.start, item.end), where).toBe(lineOf(day, message));
        const words =
          item.textStart === undefined
            ? undefined
            : doc.content.slice(item.textStart, item.textEnd);
        expect(words, where).toBe(message.type === "system" ? undefined : expectedWords(message));
        expect(item.at, where).toBe(new Date(message.timestamp * 1000).toISOString());

        for (const flag of item.flags ?? []) emittedFlags.add(flag);
        expect(item.flags?.includes("system") ?? false, where).toBe(message.type === "system");
        if (message.type === "system") {
          expect(item.author, where).toBeUndefined();
          expect(item.parent, where).toBeUndefined();
          return;
        }
        expect(item.flags?.includes("fromSelf") ?? false, where).toBe(message.fromMe);
        expect(item.author?.isSelf ?? false, where).toBe(message.fromMe);
        expect(item.flags?.includes("edited") ?? false, where).toBe(message.edited === true);
        expect(item.flags?.includes("mentionsSelf") ?? false, where).toBe(
          message.mentionedJids?.includes(SELF_DEVICE) ?? false,
        );

        // The author is named by the identifiers of one participant entry.
        const phones = identifierValues(item, "phone");
        const lids = identifierValues(item, "lid");
        if (message.fromMe) {
          expect(phones, where).toEqual(self.phones);
          expect(lids, where).toEqual([]);
        } else if (phones.length + lids.length > 0) {
          const entry = doc.metadata.people!.find(
            (person) =>
              person.role === "participant" &&
              phones.every((phone) => person.phones?.includes(phone)) &&
              lids.every((value) => person.lids?.includes(value)) &&
              (person.phones?.length ?? 0) === phones.length &&
              (person.lids?.length ?? 0) === lids.length,
          );
          expect(entry, `${where}: ${JSON.stringify(item.author)}`).toBeDefined();
        }

        // A parent is another item of this day, or a message of another day.
        if (item.parent) {
          expect(item.parent.id, where).not.toBe(item.id);
          expect(item.parent.id, where).toBe(whatsappItemId(day.chatJid, message.quotedId!));
          if (item.parent.externalId === undefined) {
            expect(seen.has(item.parent.id), where).toBe(true);
          } else {
            const location = day.quotedElsewhere.get(message.quotedId!)!;
            expect(location.date, where).not.toBe(DATE);
            expect(item.parent.externalId, where).toBe(`${day.chatJid}:${location.date}`);
          }
        } else if (message.quotedId) {
          expect(
            ["never-stored", "elsewhere-today", message.id].includes(message.quotedId) ||
              !seen.has(whatsappItemId(day.chatJid, message.quotedId)),
            where,
          ).toBe(true);
        }
      });
    }
    // The profile names exactly the flags a day can carry.
    expect([...emittedFlags].sort()).toEqual([...declaredFlags].sort());
  }, 120_000);

  test("60 days cut into small parts hold every item once and join back to the whole body", () => {
    const random = generator(77);
    for (let iteration = 0; iteration < 60; iteration += 1) {
      const day = randomDay(random, `p${iteration}`);
      const whole = render(day);
      const parts = normalizeDayChatParts(
        day.chatJid,
        DATE,
        day.messages,
        day.chat,
        day.contacts,
        PROVIDER,
        SOURCE,
        day.lidPhoneMap,
        undefined,
        false,
        day.quotedElsewhere,
        120,
      );
      const where = `seed day ${iteration}`;
      const header = (part: DocumentInput): string => `# ${part.title}\n\n`;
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
      // A same-day parent in another part is named with that part's document.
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
