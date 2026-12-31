// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One chat's UTC day → one conversation document (`docs/telegram-source.md` §8),
 * or several when the day is too long for one.
 *
 * The same shape as WhatsApp's day documents
 * (`packages/providers/whatsapp/src/normalizer.ts`): a title, one markdown line
 * per message, and the people who spoke. It renders from the archive, never
 * from what one sync page happened to fetch, so a day re-rendered after an
 * edit, a deletion or a late page is always the whole day.
 *
 * The day boundary is UTC, so a document's external id is the same on every
 * host; clock times are the collector host's local time, as WhatsApp writes
 * them. The account holder is "You". Bots and deleted accounts are not people.
 */

import {
  cleanPersonName,
  computeContentHash,
  describeChatPicture,
  extractEmailsFromText,
  extractPhonesFromText,
  isAutomatedSenderAddress,
  isNonIdentifyingEmail,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { DOCUMENT_ITEM_LIMITS, renderItemizedParts } from "@omnesis/types";
import { servicePhrase } from "./message-extractor.js";
import { telegramLinks } from "./links.js";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemizedPart,
  ItemWriter,
  PersonIdentifier,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import type { StoredUser } from "./message-store.js";
import type { MediaDescriptor, StoredChat, StoredMessage } from "./types.js";

/** The alias prefix the descriptor's `selfIdentity` declares. */
const TELEGRAM_LID_PREFIX = "telegram-user";

export interface DayRenderInput {
  chat: StoredChat;
  /** `YYYY-MM-DD`, UTC. */
  date: string;
  /** The day's surviving messages, oldest first; never empty. */
  messages: readonly StoredMessage[];
  /** Everyone the archive knows who appears in the day. */
  users: ReadonlyMap<number, StoredUser>;
  /** Messages the day replies to, by id, when the archive holds them. */
  replies: ReadonlyMap<number, StoredMessage>;
  /** A forum's topic titles by topic id; a message in an unknown topic renders without one. */
  topics?: ReadonlyMap<number, string>;
  self: { id: number; phoneE164?: string };
  providerId: ProviderId;
  sourceId: SourceId;
  /** For phones found in message text, which may be written nationally. */
  phoneRegion?: string;
  /** Unix seconds the day last changed after it was archived, deleted messages included. */
  changedAt?: number;
  /**
   * Unix seconds before which no message is published. A reply to a message
   * older than it names no parent, since no document holds that message.
   */
  cutoffTs?: number;
}

type PhoneRegion = Parameters<typeof extractPhonesFromText>[1];

const GROUPISH = new Set(["group", "supergroup", "forum"]);

/** Telegram's own service-notifications account (login codes, security notices). */
const TELEGRAM_SERVICE_USER_ID = 777_000;

/**
 * A display name worth giving a person: cleaned, and not a phone number or a
 * bare number, which some accounts carry as their name and which would name
 * a person after a number rather than identify them by it.
 */
function personName(raw: string | undefined): string | undefined {
  const name = cleanPersonName(raw);
  if (!name) return undefined;
  if (/^[\d\s+().-]+$/u.test(name) && /\d/u.test(name)) return undefined;
  return name;
}

/**
 * How a Telegram user is identified to the people graph: their account LID,
 * and their phone when Telegram shows it.
 */
export function telegramPersonIdentifiers(
  userId: number,
  users: ReadonlyMap<number, StoredUser>,
): PersonIdentifier[] {
  const phone = users.get(userId)?.phoneE164;
  return [
    { kind: "lid", value: `${TELEGRAM_LID_PREFIX}:${userId}` },
    ...(phone ? [{ kind: "phone" as const, value: phone }] : []),
  ];
}

/** The day document's external id: the marked chat id and the UTC date. */
export function dayExternalId(chatId: number, date: string): string {
  return `${chatId}:${date}`;
}

/**
 * The id of a message's item. Telegram numbers messages per chat (and shares
 * one sequence across private chats and basic groups), so the chat scopes it.
 */
export function telegramItemId(chatId: number, msgId: number): string {
  return `${chatId}:${msgId}`;
}

/** The UTC calendar day a unix-seconds timestamp falls on, `YYYY-MM-DD`. */
export function utcDate(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

/**
 * The most characters one document of a day holds. A day past it, or with
 * more messages than one document may declare, continues in further
 * documents; no message is cut or left out.
 */
export const MAX_PART_CHARS = 2_000_000;

/**
 * Bumped when a day's rendering changes for the same archive rows, so an
 * archive opened by a newer build re-renders the days an older one published.
 * 2: clock times in the host's local time instead of UTC.
 * 3: every message is declared as an item of its day.
 * 4: a transcribed voice note's item says its words were spoken.
 */
export const RENDER_REVISION = 4;

/**
 * `HH:MM` in the collector host's local time, as WhatsApp's day documents
 * write it. See #406 — planned: write clock times with a zone.
 */
function formatTime(ts: number): string {
  return new Date(ts * 1000).toTimeString().slice(0, 5);
}

/** The line that stands for a picture, video or PDF without text; see `describeChatPicture`. */
export function describeTelegramPicture(
  m: StoredMessage,
  chat: StoredChat,
  users: ReadonlyMap<number, StoredUser>,
  selfId: number,
  mimeType: string,
): string {
  const fromSelf = m.outgoing || m.senderId === selfId;
  const user = m.senderId !== undefined ? users.get(m.senderId) : undefined;
  return describeChatPicture({
    mimeType,
    chat: chat.title,
    isGroup: chat.kind !== "private",
    ...(fromSelf ? {} : { sender: personName(user?.displayName) ?? chat.title }),
    date: utcDate(m.ts),
    time: formatTime(m.ts),
  });
}

function formatDuration(seconds: number | undefined): string | undefined {
  if (seconds === undefined) return undefined;
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The placeholder a media message renders as; `undefined` for none. */
export function mediaPlaceholder(media: MediaDescriptor): string | undefined {
  const duration = formatDuration(media.durationSec);
  switch (media.kind) {
    case "photo":
      return "[Photo]";
    case "document":
      return media.fileName ? `[Document: ${media.fileName}]` : "[Document]";
    case "voice":
      return duration ? `[Voice note, ${duration}]` : "[Voice note]";
    case "audio":
      return duration ? `[Audio, ${duration}]` : "[Audio]";
    case "video":
      return duration ? `[Video, ${duration}]` : "[Video]";
    case "video_note":
      return "[Video message]";
    case "sticker":
      return media.summary ? `[Sticker ${media.summary}]` : "[Sticker]";
    case "animation":
      return "[GIF]";
    case "location":
      return media.summary ? `[Location: ${media.summary}]` : "[Location]";
    case "contact":
      return "[Contact]";
    case "poll":
      return media.summary ? `[Poll: ${media.summary}]` : "[Poll]";
    case "webpage":
      // A link preview: the URL is already in the message text.
      return undefined;
    case "other":
      return "[Media]";
  }
}

/**
 * Render one chat's messages of one UTC day, each as one item. Returns one
 * document, or several when the day is longer than {@link MAX_PART_CHARS} or
 * holds more messages than one document may declare: every later one is a
 * continuation of the first, and each document's metadata describes the
 * messages in that document.
 */
export function normalizeDayParts(input: DayRenderInput): DocumentInput[] {
  const { chat, date, messages, users, replies, self } = input;
  const isGroup = GROUPISH.has(chat.kind);
  const base = dayExternalId(chat.chatId, date);

  const senderName = (m: Pick<StoredMessage, "outgoing" | "senderId" | "senderName">): string => {
    if (m.outgoing || m.senderId === self.id) return "You";
    const user = m.senderId !== undefined ? users.get(m.senderId) : undefined;
    return user?.displayName || m.senderName || "Unknown";
  };

  const topicOf = (m: StoredMessage): string | undefined =>
    m.topicId !== undefined ? input.topics?.get(m.topicId) : undefined;

  const isSelf = (m: Pick<StoredMessage, "outgoing" | "senderId">): boolean =>
    m.outgoing || m.senderId === self.id;
  const selfIdentifiers: PersonIdentifier[] = [
    { kind: "lid", value: `${TELEGRAM_LID_PREFIX}:${self.id}` },
    ...(self.phoneE164 ? [{ kind: "phone" as const, value: self.phoneE164 }] : []),
  ];

  /** Who wrote a message, as the day's `people` identify them. */
  const authorOf = (m: StoredMessage): DocumentItemAuthor | undefined => {
    const shown = senderName(m);
    const name =
      shown !== "Unknown" && shown.length <= DOCUMENT_ITEM_LIMITS.nameChars ? shown : undefined;
    if (isSelf(m)) return { name: "You", identifiers: selfIdentifiers, isSelf: true };
    const user = m.senderId !== undefined ? users.get(m.senderId) : undefined;
    // A bot, and Telegram's own account for login codes and notices, are software.
    if (user?.isBot || m.senderId === TELEGRAM_SERVICE_USER_ID) {
      return { ...(name ? { name } : {}), kind: "agent" };
    }
    // A deleted account and a channel or anonymous admin posting as the chat
    // are not people: a name and nothing else.
    const person = m.senderId !== undefined && m.senderId > 0 && !user?.isDeleted;
    if (!person) return name ? { name } : undefined;
    return {
      ...(name ? { name } : {}),
      identifiers: telegramPersonIdentifiers(m.senderId!, users),
    };
  };

  const inDay = new Set(messages.map((m) => m.msgId));
  /**
   * `home` names the document each of the day's messages was placed in, once
   * that is known; until then an answered message of this day counts as
   * being in the same document as its answer.
   */
  const factsOf = (m: StoredMessage, home?: ReadonlyMap<number, string>): DocumentItemFacts => {
    const facts: DocumentItemFacts = {
      id: telegramItemId(chat.chatId, m.msgId),
      at: m.ts * 1000,
    };
    // A service line is the platform's: no author, and the action is all
    // that can change about it.
    if (m.service) return { ...facts, flags: ["system"], fingerprintOf: m.service };
    const author = authorOf(m);
    if (author) facts.author = author;
    const flags: DocumentItemFlag[] = [];
    if (author?.isSelf) flags.push("fromSelf");
    if (author?.kind === "agent") flags.push("automated");
    const target =
      m.replyToId !== undefined && m.replyToId !== m.msgId ? replies.get(m.replyToId) : undefined;
    if (target) {
      if (isSelf(target)) flags.push("repliesToSelf");
      const id = telegramItemId(chat.chatId, target.msgId);
      const targetDate = utcDate(target.ts);
      if (inDay.has(target.msgId)) {
        const targetHome = home?.get(target.msgId);
        facts.parent =
          targetHome !== undefined && targetHome !== home?.get(m.msgId)
            ? { id, externalId: targetHome }
            : { id };
      } else if (
        targetDate !== date &&
        (input.cutoffTs === undefined || target.ts >= input.cutoffTs)
      ) {
        // Which of a long day's documents holds it is not known here; the
        // first one names the whole day.
        facts.parent = { id, externalId: dayExternalId(chat.chatId, targetDate) };
      }
    }
    if (m.editTs) flags.push("edited");
    if (flags.length > 0) facts.flags = flags;
    return facts;
  };

  const dayTitle = `${chat.title} — ${date}`;
  const partTitle = (part: number, parts: number): string =>
    part === 1 ? dayTitle : `${dayTitle} (part ${part} of ${parts})`;
  const render = (home?: ReadonlyMap<number, string>): ItemizedPart[] =>
    renderItemizedParts({
      externalId: base,
      maxChars: MAX_PART_CHARS,
      separator: "\n",
      header: (part, parts) => `# ${partTitle(part, parts)}\n\n`,
      blocks: messages.map((m): ItemizedBlock => ({
        facts: factsOf(m, home),
        write: (w) => writeMessage(w, m, senderName, replies, topicOf(m)),
      })),
    });
  const byItemId = new Map(messages.map((m) => [telegramItemId(chat.chatId, m.msgId), m]));
  let parts = render();
  if (parts.length > 1) {
    // Where each message landed decides which answered messages sit in
    // another document. Naming them changes no body, so the split is the same.
    const home = new Map<number, string>();
    for (const part of parts) {
      for (const item of part.items.items) home.set(byItemId.get(item.id)!.msgId, part.externalId);
    }
    parts = render(home);
  }

  return parts.map((part, index) => {
    const { content } = part;
    const mine = part.items.items.map((item) => byItemId.get(item.id)!);
    // The forum topics this document's messages were posted in, in order of first appearance.
    const topics = [...new Set(mine.flatMap((m) => topicOf(m) ?? []))];

    // People: self first, the other side of a private chat, then whoever spoke.
    const people: PersonMention[] = [
      { role: "participant", name: "You", identifiers: [...selfIdentifiers] },
    ];
    const participants = new Set<string>(["You"]);
    const seen = new Set<number>([self.id]);
    const phones = new Set<string>(self.phoneE164 ? [self.phoneE164] : []);
    const addUser = (userId: number, fallbackName?: string): void => {
      if (seen.has(userId)) return;
      seen.add(userId);
      const user = users.get(userId);
      if (user?.isBot || user?.isDeleted) return;
      // A channel or anonymous admin posts as the chat, and Telegram's service
      // account sends notifications: neither is a person.
      if (userId <= 0 || userId === TELEGRAM_SERVICE_USER_ID) return;
      const name = personName(user?.displayName || fallbackName);
      const identifiers = telegramPersonIdentifiers(userId, users);
      if (user?.phoneE164) phones.add(user.phoneE164);
      people.push({ role: "participant", ...(name ? { name } : {}), identifiers });
      if (name) participants.add(name);
    };
    if (chat.kind === "private") addUser(chat.chatId, chat.title);
    for (const m of mine) {
      if (m.outgoing || m.senderId === undefined || m.service) continue;
      addUser(m.senderId, m.senderName);
    }

    const emails = new Set<string>();
    for (const email of extractEmailsFromText(content)) {
      if (emails.has(email)) continue;
      emails.add(email);
      // An address in a message names someone at most: never a new person,
      // and never a no-reply or automated sender at all.
      if (isNonIdentifyingEmail(email) || isAutomatedSenderAddress(email)) continue;
      people.push({
        role: "mentioned",
        identifiers: [{ kind: "email", value: email }],
        allowPersonCreation: false,
      });
    }
    for (const phone of extractPhonesFromText(content, input.phoneRegion as PhoneRegion)) {
      if (phones.has(phone)) continue;
      phones.add(phone);
      people.push({
        role: "mentioned",
        identifiers: [{ kind: "phone", value: phone }],
        allowPersonCreation: false,
      });
    }

    const first = mine[0]!;
    // The latest message, edit or later change (a transcript, a renamed topic,
    // a deleted message of the day, which `changedAt` counts); a loop, since
    // a document can hold more messages than a spread may pass.
    let updated = input.changedAt ?? 0;
    for (const m of mine) updated = Math.max(updated, m.ts, m.editTs ?? 0, m.changedAt ?? 0);
    const links = telegramLinks(chat, first);

    return {
      providerId: input.providerId,
      sourceId: input.sourceId,
      externalId: part.externalId,
      title: partTitle(index + 1, parts.length),
      content,
      contentHash: computeContentHash(content),
      items: part.items,
      ...(part.continuation ? { continuation: part.continuation } : {}),
      metadata: {
        documentType: "conversation",
        tags: isGroup ? ["group"] : [],
        ...links,
        people,
        extra: {
          chatId: String(chat.chatId),
          conversationId: String(chat.chatId),
          chatName: chat.title,
          chatKind: chat.kind,
          isGroup,
          isArchived: chat.isArchived,
          messageCount: mine.filter((m) => !m.service).length,
          mediaCount: mine.filter((m) => m.media && m.media.kind !== "webpage").length,
          participants: [...participants],
          ...(topics.length > 0 ? { topics } : {}),
          date,
        },
      },
      sourceCreatedAt: new Date(first.ts * 1000).toISOString(),
      sourceUpdatedAt: new Date(updated * 1000).toISOString(),
    };
  });
}

/**
 * The placeholder of media that carries no transcript; a voice note's says
 * why it has none.
 */
function messagePlaceholder(m: StoredMessage): string | undefined {
  const media = m.media!;
  if (media.kind !== "voice" || !m.transcription) return mediaPlaceholder(media);
  return `${mediaPlaceholder(media)!.slice(0, -1)} — ${transcriptionPlaceholderNote(m.transcription)}]`;
}

/**
 * Write one message's line through `w`: the reply preview, time, topic tag,
 * sender, forward origin, media placeholder and edit marker with `append`,
 * the sender's own words with `text`. A voice note's transcript and the
 * message's text are words; when a message has both they are one run, the
 * space between them included.
 */
function writeMessage(
  w: ItemWriter,
  m: StoredMessage,
  senderName: (m: Pick<StoredMessage, "outgoing" | "senderId" | "senderName">) => string,
  replies: ReadonlyMap<number, StoredMessage>,
  topic: string | undefined,
): void {
  const time = topic ? `**${formatTime(m.ts)}** [#${topic}]` : `**${formatTime(m.ts)}**`;
  const sender = senderName(m);
  if (m.service) {
    w.append(`${time} _${sender} ${servicePhrase(m.service)}_`);
    return;
  }

  let quote = "";
  const target = m.replyToId !== undefined ? replies.get(m.replyToId) : undefined;
  if (target) {
    const quoted = target.text.split("\n")[0] || (target.media && mediaPlaceholder(target.media));
    if (quoted) quote = `> _${senderName(target)}: ${quoted}_\n`;
  }
  w.append(`${quote}${time} ${sender}: `);

  // Pieces are separated by one space; `wrote` says whether one came before.
  let wrote = false;
  let spoke = false;
  if (m.forwardFrom) {
    w.append(`(forwarded from ${m.forwardFrom})`);
    wrote = true;
  }
  if (m.media) {
    const transcript = m.media.kind === "voice" ? m.transcript?.trim() : undefined;
    if (transcript) {
      w.append(`${wrote ? " " : ""}${mediaPlaceholder(m.media)!}: `);
      w.transcript(transcript);
      wrote = true;
      spoke = true;
    } else {
      const placeholder = messagePlaceholder(m);
      if (placeholder) {
        w.append(`${wrote ? " " : ""}${placeholder}`);
        wrote = true;
      }
    }
  }
  if (m.text) {
    if (spoke) w.text(" ");
    else if (wrote) w.append(" ");
    w.text(m.text);
  }
  if (m.editTs) w.append(" (edited)");
}
