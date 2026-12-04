// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * One document per chat per UTC day, the shape iMessage, WhatsApp, Slack,
 * Discord and Kondo use, so search, the people graph and message counting
 * treat a chat read through Beeper like any other messaging source.
 *
 * Beeper puts every network behind one chat and message shape. What tells the
 * networks apart on a document is `extra.network` (Beeper's display name, for
 * example "LinkedIn"), `extra.bridgeType` (Beeper's stable bridge key) and the
 * first tag, which is the network name lower-cased with dashes.
 */

import {
  cleanPersonName,
  computeContentHash,
  formatLid,
  htmlToMarkdown,
  isNonIdentifyingEmail,
  normalizePhone,
} from "@omnesis/core";
import { chatDayExternalId, utcDay } from "./types.js";
import type { DocumentInput, PersonMention, ProviderId, SourceId } from "@omnesis/types";
import type {
  BeeperAccount,
  BeeperAttachment,
  BeeperChat,
  BeeperMessage,
  BeeperUser,
} from "./types.js";

export interface NormalizeContext {
  providerId: ProviderId;
  sourceId: SourceId;
  /** The Beeper account the chat belongs to, when the account list named it. */
  account?: BeeperAccount;
  /** Region hint for phone numbers that arrive without a country code. */
  phoneRegion?: string;
}

/** Longest day document rendered; a day past it ends with a count of what was left out. */
const MAX_CONTENT_CHARS = 200_000;

/** Longest single message rendered; the rest is cut with a marker. */
const MAX_MESSAGE_CHARS = 20_000;

/** The platform half of the lid a Beeper user id is filed under. */
export const BEEPER_LID_PLATFORM = "beeper";

/** Message types that are not something a person said in the chat. */
const NON_CONTENT_TYPES = new Set(["NOTICE", "REACTION"]);

/** `linkedin`, `facebook-messenger`: the network as a tag a search can filter on. */
export function networkTag(network: string | undefined): string | undefined {
  const tag = (network ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return tag || undefined;
}

function personName(raw: string | null | undefined): string | undefined {
  return cleanPersonName(raw ?? undefined);
}

function mentionFor(user: BeeperUser, phoneRegion: string | undefined): PersonMention {
  const name = personName(user.fullName);
  const email = user.email?.trim().toLowerCase();
  const phone = user.phoneNumber
    ? normalizePhone(user.phoneNumber, phoneRegion as Parameters<typeof normalizePhone>[1])
    : null;
  // Built field by field: a spread would let a misnamed key through unchecked.
  const mention: PersonMention = {
    role: "participant",
    lids: [formatLid(BEEPER_LID_PLATFORM, user.id)],
  };
  if (name) mention.name = name;
  if (email && email.includes("@") && !isNonIdentifyingEmail(email)) mention.emails = [email];
  if (phone) mention.phones = [phone];
  return mention;
}

interface Roster {
  people: PersonMention[];
  /** Display names of the other people in the chat. */
  others: string[];
  /** Beeper user ids of the other people in the chat. */
  otherIds: string[];
  selfName?: string;
  /** Display name by Beeper user id, for a message that names no sender. */
  names: Map<string, string>;
}

/**
 * Who is in the chat. The owner is marked `isSelf`: one Beeper inbox spans
 * several networks, each with its own identity for the owner, so no single
 * account id could name them. Everyone else is a participant keyed by their
 * Beeper user id, with the phone number or email Beeper exposes for them.
 */
function roster(chat: BeeperChat, messages: BeeperMessage[], ctx: NormalizeContext): Roster {
  const selfId = ctx.account?.user?.id;
  const isSelf = (user: BeeperUser): boolean =>
    user.isSelf === true || (selfId !== undefined && user.id === selfId);

  const people: PersonMention[] = [];
  const others: string[] = [];
  const otherIds: string[] = [];
  const names = new Map<string, string>();
  const seen = new Set<string>();
  let selfName = personName(ctx.account?.user?.fullName);
  let selfPresent = false;

  for (const user of chat.participants) {
    if (seen.has(user.id)) continue;
    seen.add(user.id);
    const name = personName(user.fullName);
    if (name) names.set(user.id, name);
    if (isSelf(user)) {
      selfPresent = true;
      selfName ??= name;
      continue;
    }
    if (user.isNetworkBot === true) continue;
    if (name) others.push(name);
    otherIds.push(user.id);
    people.push(mentionFor(user, ctx.phoneRegion));
  }

  // A sender Beeper did not list as a participant (a large group returns a
  // subset) is still someone in the conversation.
  for (const message of messages) {
    if (message.isSender || !message.senderID || seen.has(message.senderID)) continue;
    seen.add(message.senderID);
    const name = personName(message.senderName);
    if (name) {
      names.set(message.senderID, name);
      others.push(name);
    }
    otherIds.push(message.senderID);
    const mention: PersonMention = {
      role: "participant",
      lids: [formatLid(BEEPER_LID_PLATFORM, message.senderID)],
    };
    if (name) mention.name = name;
    people.push(mention);
  }

  if (selfPresent || messages.some((m) => m.isSender)) {
    const self: PersonMention = { role: "participant", isSelf: true };
    if (selfName) self.name = selfName;
    people.unshift(self);
  }
  return { people, others, otherIds, selfName, names };
}

function formatTime(ms: number): string {
  return new Date(ms).toISOString().slice(11, 16);
}

function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function attachmentKind(a: BeeperAttachment): string {
  if (a.isVoiceNote) return "voice note";
  if (a.isSticker) return "sticker";
  if (a.isGif) return "GIF";
  if (a.type === "img") return "image";
  if (a.type === "video") return "video";
  if (a.type === "audio") return "audio";
  return "file";
}

/** `[image: plan.png]`, or a voice note's transcription where Beeper made one. */
function describeAttachment(a: BeeperAttachment): string {
  const parts = [attachmentKind(a)];
  if (typeof a.duration === "number" && a.duration > 0) parts.push(formatDuration(a.duration));
  const label = a.fileName?.trim() ? `${parts.join(" ")}: ${a.fileName.trim()}` : parts.join(" ");
  const spoken = a.transcription?.transcription.trim();
  return spoken ? `[${label}] ${spoken}` : `[${label}]`;
}

/** A tag, or a character entity: what marks a message body as HTML rather than plain text. */
const MARKUP = /<\/?[a-z][^>]*>|&(?:[a-z]{2,8}|#\d{1,6}|#x[0-9a-f]{1,5});/i;

/** Beeper returns rich text; markup and entities are converted, plain text passes through. */
function messageText(message: BeeperMessage): string {
  const raw = (message.text ?? "").trim();
  const text = MARKUP.test(raw) ? htmlToMarkdown(raw).trim() : raw;
  const title = message.fullTitle?.trim();
  const body = title && !text.includes(title) ? [title, text].filter(Boolean).join("\n") : text;
  return body.length > MAX_MESSAGE_CHARS ? `${body.slice(0, MAX_MESSAGE_CHARS)}…` : body;
}

function reactionSummary(reactions: string[]): string {
  if (reactions.length === 0) return "";
  const counts = new Map<string, number>();
  for (const key of reactions) counts.set(key, (counts.get(key) ?? 0) + 1);
  const parts = [...counts].map(([key, count]) => (count > 1 ? `${key}×${count}` : key));
  return ` _(reactions: ${parts.join(" ")})_`;
}

/** Whether a message is something a person said that is still there to read. */
function isContent(message: BeeperMessage): boolean {
  return !message.isDeleted && !message.isHidden && !NON_CONTENT_TYPES.has(message.type ?? "");
}

function compareMessages(a: BeeperMessage, b: BeeperMessage): number {
  if (a.time !== b.time) return a.time - b.time;
  const left = a.sortKey ?? a.id;
  const right = b.sortKey ?? b.id;
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Render every UTC day of a chat from `fromDay` on (inclusive). Days that
 * render no message produce no document.
 */
export function normalizeChat(
  chat: BeeperChat,
  rawMessages: readonly BeeperMessage[],
  ctx: NormalizeContext,
  fromDay?: string,
): DocumentInput[] {
  const unique = new Map<string, BeeperMessage>();
  for (const message of rawMessages) unique.set(message.id, message);
  const messages = [...unique.values()].filter(isContent).sort(compareMessages);

  const byDay = new Map<string, BeeperMessage[]>();
  for (const message of messages) {
    const day = utcDay(message.time);
    if (fromDay && day < fromDay) continue;
    const bucket = byDay.get(day);
    if (bucket) bucket.push(message);
    else byDay.set(day, [message]);
  }
  if (byDay.size === 0) return [];

  const people = roster(chat, messages, ctx);
  const network = chat.network ?? ctx.account?.network?.trim() ?? undefined;
  const shared: Shared = {
    ctx,
    people,
    network,
    chatName: chat.isGroup
      ? (chat.title ?? (people.others.join(", ") || "Group chat"))
      : people.others.length > 0
        ? people.others.join(", ")
        : (chat.title ?? "Conversation"),
    tags: [...new Set([networkTag(network), ...chat.labels].filter((t): t is string => !!t))],
  };
  const docs: DocumentInput[] = [];
  for (const [day, dayMessages] of byDay) {
    const doc = renderDay(chat, day, dayMessages, shared);
    if (doc) docs.push(doc);
  }
  return docs;
}

interface Shared {
  ctx: NormalizeContext;
  people: Roster;
  network?: string;
  chatName: string;
  tags: string[];
}

function renderDay(
  chat: BeeperChat,
  day: string,
  messages: BeeperMessage[],
  shared: Shared,
): DocumentInput | null {
  let attachmentCount = 0;
  const rendered = messages
    .map((message) => {
      const pieces = [messageText(message), ...message.attachments.map(describeAttachment)].filter(
        (piece) => piece.length > 0,
      );
      if (pieces.length === 0) return null;
      attachmentCount += message.attachments.length;
      const who = message.isSender
        ? (shared.people.selfName ?? "You")
        : (personName(message.senderName) ??
          (message.senderID ? shared.people.names.get(message.senderID) : undefined) ??
          "Unknown");
      const edited = message.edited ? " _(edited)_" : "";
      return {
        message,
        line: `**${formatTime(message.time)}** ${who}: ${pieces.join(" ")}${edited}${reactionSummary(message.reactions)}`,
      };
    })
    .filter((r): r is { message: BeeperMessage; line: string } => r !== null);
  if (rendered.length === 0) return null;

  const selfMessages = rendered.filter((r) => r.message.isSender);
  const last = rendered[rendered.length - 1].message;
  const lastSelf = selfMessages[selfMessages.length - 1]?.message;

  const label = shared.network ? `${shared.network} ` : "";
  const title = chat.isGroup
    ? `${label}group chat ${shared.chatName} — ${day}`
    : `${label}chat with ${shared.chatName} — ${day}`;
  const lines = [`# ${title}`, ""];
  let length = lines[0].length + 1;
  let shown = 0;
  for (const { line } of rendered) {
    if (length + line.length > MAX_CONTENT_CHARS) break;
    lines.push(line);
    length += line.length + 1;
    shown++;
  }
  const omitted = rendered.length - shown;
  if (omitted > 0) lines.push("", `_… ${omitted} more messages not shown_`);
  const content = lines.join("\n");
  const bridgeType = shared.ctx.account?.bridge?.type?.trim();

  return {
    providerId: shared.ctx.providerId,
    sourceId: shared.ctx.sourceId,
    externalId: chatDayExternalId(chat.id, day),
    title,
    content,
    contentHash: computeContentHash(content),
    metadata: {
      // Beeper documents no link that opens one chat, so none is invented.
      documentType: "conversation",
      tags: shared.tags,
      people: shared.people.people,
      extra: {
        chatId: chat.id,
        conversationId: chat.id,
        chatName: shared.chatName,
        ...(shared.network ? { network: shared.network } : {}),
        ...(bridgeType ? { bridgeType } : {}),
        accountId: chat.accountID,
        isGroup: chat.isGroup,
        messageCount: rendered.length,
        attachmentCount,
        participants: shared.people.others,
        participantIds: shared.people.otherIds,
        labels: chat.labels,
        archived: chat.isArchived,
        muted: chat.isMuted,
        date: day,
        direction: selfMessages.length === 0 ? "received" : "sent",
        selfMessageCount: selfMessages.length,
        lastMessageFromSelf: last.isSender,
        ...(lastSelf ? { lastSelfMessageAt: new Date(lastSelf.time).toISOString() } : {}),
      },
    },
    sourceCreatedAt: new Date(rendered[0].message.time).toISOString(),
    sourceUpdatedAt: new Date(last.time).toISOString(),
  };
}
