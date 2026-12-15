// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What the `watch-items-*` suites share: an invented cast, six chat platforms
 * rendered the way their sources render a day (item id format, document id,
 * line format, people and metadata), a seeded generator of chat history, and
 * readers for the watch journal, the item ledger and a watch's firings.
 *
 * A chat here is the platform's own truth: every message it holds, each with
 * a stable id and time. A day's documents are always rendered from that truth
 * through `renderItemizedParts`, so a test changes a chat (a message arrives,
 * is edited, is deleted) and re-renders the day, exactly as a source re-sends
 * a day when something in it changes.
 */

import { createHash } from "node:crypto";
import Database from "better-sqlite3";
import {
  renderItemizedParts,
  type DocumentInput,
  type DocumentItemAuthor,
  type DocumentItemFacts,
  type DocumentItemFlag,
  type ItemizedBlock,
  type ItemWriter,
  type PersonIdentifier,
  type PersonMention,
} from "@omnesis/types";
import {
  safeParse,
  startOpenAiServer,
  type OpenAiServerHandle,
} from "./brain-bench/openai-server.js";
import type { PairedCollector } from "./multi-collector-harness.js";

// ── Time ────────────────────────────────────────────────────────────────────

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** The UTC day of an instant, `YYYY-MM-DD`. */
export function utcDay(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

/**
 * The start of a two-hour window that lies inside one UTC day and begins a
 * quarter of an hour after `now`, so a day's worth of what a test calls new is
 * one document.
 *
 * The window is ahead of the clock because of what makes an item news: it was
 * written after the gateway first heard from its account. A suite makes that
 * first contact while it runs, so a message dated inside the window is later
 * than any first contact of the suite, and one dated before `now` is part of
 * what the account held when it was connected.
 */
export function liveWindowStart(now = Date.now()): number {
  const start = now + 15 * MINUTE_MS;
  const end = start + 2 * HOUR_MS;
  return utcDay(start) === utcDay(end) ? start : Date.parse(`${utcDay(end)}T00:00:00.000Z`);
}

// ── Cast ────────────────────────────────────────────────────────────────────

export interface CastMember {
  readonly key: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  /** A stable number platforms that key people by number build their ids from. */
  readonly number: number;
}

export const MAYA: CastMember = {
  key: "maya",
  name: "Maya Reeves",
  phone: "+15550100142",
  email: "maya.reeves@example.com",
  number: 5550100142,
};
export const JAMIE: CastMember = {
  key: "jamie",
  name: "Jamie Lopez",
  phone: "+15550100157",
  email: "jamie.lopez@example.com",
  number: 5550100157,
};
export const DAVID: CastMember = {
  key: "david",
  name: "David Lin",
  phone: "+15550100163",
  email: "david.lin@example.com",
  number: 5550100163,
};
export const SARAH: CastMember = {
  key: "sarah",
  name: "Sarah Mendez",
  phone: "+15550100178",
  email: "sarah.mendez@example.org",
  number: 5550100178,
};
export const CAST: readonly CastMember[] = [MAYA, JAMIE, DAVID, SARAH];

/** The owner of every account in these suites, as the platforms know them. */
const OWNER = { phone: "+15550100900", email: "owner@example.com", number: 5550100900 };

// ── Chats ───────────────────────────────────────────────────────────────────

/** Who wrote a message: a cast member, the owner, a bot, or the platform itself. */
export type Sender = CastMember | "self" | { readonly bot: string } | "system";

export interface ChatMessage {
  /** Unique in its chat; the platform's message id is derived from it. */
  readonly n: number;
  readonly at: number;
  readonly from: Sender;
  /** The author's words; for a system line, the notice. */
  words: string;
  edited?: boolean;
  mentionsSelf?: boolean;
  /** The `n` of the message this one answers. */
  replyTo?: number;
  /** A reaction somebody left on it: part of what the body shows, not of its words. */
  reaction?: string;
}

export interface Chat {
  readonly key: string;
  readonly name: string;
  readonly group: boolean;
  readonly members: readonly CastMember[];
  messages: ChatMessage[];
}

let chatSerial = 0;

export function newChat(name: string, group: boolean, members: readonly CastMember[]): Chat {
  chatSerial += 1;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return { key: `${slug}-${chatSerial}`, name, group, members, messages: [] };
}

/** Append a message to a chat and return it. */
export function say(
  chat: Chat,
  from: Sender,
  at: number,
  words: string,
  extra: Partial<Pick<ChatMessage, "edited" | "mentionsSelf" | "replyTo" | "reaction">> = {},
): ChatMessage {
  const n = chat.messages.reduce((max, message) => Math.max(max, message.n), 0) + 1;
  const message: ChatMessage = { n, at, from, words, ...extra };
  chat.messages.push(message);
  return message;
}

// ── Platforms ───────────────────────────────────────────────────────────────

export type PlatformKey = "whatsapp" | "imessage" | "slack" | "beeper" | "telegram" | "discord";

interface LineParts {
  /** A quoted opening of the answered message, on its own line before the head. */
  readonly quote: string | null;
  /** Time and speaker, up to where the words start. */
  readonly head: string;
  /** What follows the words: an edit marker, a reaction. */
  readonly tail: string;
}

export interface ChatPlatform {
  readonly key: PlatformKey;
  readonly sourceType: string;
  readonly providerType: string;
  readonly accountId: string;
  /** The item flags the source's profile declares. */
  readonly flags: readonly DocumentItemFlag[];
  /** The metadata path holding the chat's name, as the profile declares it. */
  readonly chatNameField: string;
  /** The metadata path saying a chat is a group; null where the source has no such field. */
  readonly groupField: string | null;
  readonly separator: string;
  /** The size one document's body may reach before the day continues in another. */
  readonly maxPartChars: number;
  chatId(chat: Chat): string;
  messageId(chat: Chat, message: ChatMessage): string;
  /** Unique across every document of the source. */
  itemId(chat: Chat, message: ChatMessage): string;
  title(chat: Chat, day: string): string;
  partTitle(title: string, part: number, parts: number): string;
  header(partTitle: string, chat: Chat): string;
  identifiers(member: CastMember): PersonIdentifier[];
  ownerIdentifiers(): PersonIdentifier[];
  /** Whether the owner's entry in `people` is marked `isSelf`. */
  readonly ownerMentionIsSelf: boolean;
  ownerName: string;
  line(time: number, speaker: string, message: ChatMessage, quote: string | null): LineParts;
  systemLine(time: number, message: ChatMessage): string;
  extra(chat: Chat, day: string, messages: readonly ChatMessage[]): Record<string, unknown>;
  tags(chat: Chat): string[];
}

function hhmm(atMs: number): string {
  return new Date(atMs).toISOString().slice(11, 16);
}

function digits(value: string): string {
  return value.replace(/\D/g, "");
}

function quoteLine(speaker: string, words: string): string {
  return `> _${speaker}: ${words.split("\n")[0] ?? ""}_\n`;
}

/** A stable 16-hex-digit token for a chat and a message number. */
function token(chat: Chat, n: number): string {
  return createHash("sha256").update(`${chat.key}:${n}`).digest("hex").slice(0, 16).toUpperCase();
}

const phoneId = (value: string): PersonIdentifier => ({ kind: "phone", value });
const emailId = (value: string): PersonIdentifier => ({ kind: "email", value });
const lidId = (value: string): PersonIdentifier => ({ kind: "lid", value });

const WHATSAPP: ChatPlatform = {
  key: "whatsapp",
  sourceType: "whatsapp-messages",
  providerType: "whatsapp",
  accountId: OWNER.phone,
  flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "edited", "system"],
  chatNameField: "extra.chatName",
  groupField: "extra.isGroup",
  separator: "\n",
  maxPartChars: 2_000_000,
  chatId: (chat) =>
    chat.group
      ? `${1203630000000 + (Number.parseInt(token(chat, 0).slice(0, 6), 16) % 1_000_000)}@g.us`
      : `${digits((chat.members[0] ?? MAYA).phone)}@s.whatsapp.net`,
  messageId: (chat, message) => `3EB0${token(chat, message.n)}`,
  itemId(chat, message) {
    return `${this.chatId(chat)}:${this.messageId(chat, message)}`;
  },
  title: (chat, day) => `${chat.name}${chat.group ? " (group)" : ""} — ${day}`,
  partTitle: (title, part) => (part <= 1 ? title : `${title} (part ${part})`),
  header: (partTitle) => `# ${partTitle}\n\n`,
  identifiers: (member) => [
    phoneId(member.phone),
    lidId(`whatsapp:${member.number * 7 + 1_000_000_000_000}`),
  ],
  ownerIdentifiers: () => [phoneId(OWNER.phone)],
  ownerMentionIsSelf: false,
  ownerName: "You",
  line: (time, speaker, _message, quote) => ({
    quote,
    head: `**${hhmm(time)}** ${speaker}: `,
    tail: "",
  }),
  systemLine: (time, message) => `**${hhmm(time)}** _${message.words}_`,
  extra(chat, day, messages) {
    return {
      chatJid: this.chatId(chat),
      conversationId: this.chatId(chat),
      chatName: chat.name,
      isGroup: chat.group,
      messageCount: messages.filter((message) => message.from !== "system").length,
      mediaCount: 0,
      participants: [...chat.members.map((member) => member.name), "You"],
      date: day,
    };
  },
  tags: (chat) => (chat.group ? ["group"] : []),
};

const IMESSAGE: ChatPlatform = {
  key: "imessage",
  sourceType: "apple-imessage",
  providerType: "apple",
  accountId: OWNER.email,
  flags: ["fromSelf", "repliesToSelf", "edited", "system"],
  chatNameField: "extra.chatName",
  groupField: "extra.isGroup",
  separator: "\n",
  maxPartChars: 2_000_000,
  chatId: (chat) =>
    chat.group
      ? `chat${Number.parseInt(token(chat, 0).slice(0, 12), 16)}`
      : (chat.members[0] ?? MAYA).phone,
  messageId(chat, message) {
    const hex = token(chat, message.n) + token(chat, message.n + 100_000);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  },
  itemId(chat, message) {
    return `${this.chatId(chat)}:${this.messageId(chat, message)}`;
  },
  title: (chat, day) =>
    `${chat.group ? chat.name : `${(chat.members[0] ?? MAYA).phone} (${chat.name})`} — ${day}`,
  partTitle: (title, part) => (part <= 1 ? title : `${title} (part ${part})`),
  header: (partTitle, chat) =>
    `# ${partTitle}\n${chat.group ? `\n**Group:** ${chat.name}\n` : ""}\n`,
  identifiers: (member) => [phoneId(member.phone)],
  ownerIdentifiers: () => [emailId(OWNER.email)],
  ownerMentionIsSelf: true,
  ownerName: "You",
  line: (time, speaker, message) => ({
    quote: null,
    head: `**${hhmm(time)}** ${speaker}: `,
    tail: message.reaction ? `\n  → ${message.reaction}` : "",
  }),
  systemLine: (time, message) => `**${hhmm(time)}** _${message.words}_`,
  extra(chat, day, messages) {
    return {
      chatIdentifier: this.chatId(chat),
      conversationId: this.chatId(chat),
      chatName: chat.name,
      isGroup: chat.group,
      messageCount: messages.filter((message) => message.from !== "system").length,
      service: "iMessage",
      participants: [...chat.members.map((member) => member.phone), "You"],
      date: day,
    };
  },
  tags: () => ["iMessage"],
};

const SLACK_TEAM = "TEXAMPLE9";

const SLACK: ChatPlatform = {
  key: "slack",
  sourceType: "slack",
  providerType: "slack",
  accountId: `${SLACK_TEAM}-UOWNER900`,
  flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "automated", "edited", "system"],
  chatNameField: "extra.conversationName",
  groupField: "extra.isGroup",
  separator: "\n\n",
  maxPartChars: 200_000,
  chatId: (chat) => `${chat.group ? "C" : "D"}${token(chat, 0).slice(0, 9)}`,
  messageId: (_chat, message) =>
    `${Math.floor(message.at / 1000)}.${String(message.n % 1_000_000).padStart(6, "0")}`,
  itemId(chat, message) {
    return `${this.chatId(chat)}:${this.messageId(chat, message)}`;
  },
  title: (chat, day) => `Example Workshop · ${chat.name} — ${day}`,
  partTitle: (title, part, parts) => (parts <= 1 ? title : `${title} (part ${part} of ${parts})`),
  header: (partTitle) => `# ${partTitle}\n\n`,
  identifiers: (member) => [
    emailId(member.email),
    lidId(`slack:${SLACK_TEAM}-U${String(member.number).slice(-8)}`),
  ],
  ownerIdentifiers: () => [emailId(OWNER.email), lidId(`slack:${SLACK_TEAM}-UOWNER900`)],
  ownerMentionIsSelf: true,
  ownerName: "Robin Vale",
  line: (time, speaker, message, quote) => ({
    quote,
    head: `${message.replyTo === undefined ? "" : "  ↳ "}**${new Date(time).toISOString()}** ${speaker}: `,
    tail: message.edited ? " _(edited)_" : "",
  }),
  systemLine: (time, message) => `**${new Date(time).toISOString()}** Slack: ${message.words}`,
  extra(chat, day, messages) {
    return {
      workspaceName: "Example Workshop",
      workspaceId: SLACK_TEAM,
      connectionMode: "official",
      conversationName: chat.name,
      conversationKind: chat.group ? "channel" : "dm",
      channelId: this.chatId(chat),
      isGroup: chat.group,
      messageCount: messages.length,
      participants: chat.members.map((member) => member.name),
      date: day,
    };
  },
  tags: () => [],
};

const BEEPER: ChatPlatform = {
  key: "beeper",
  sourceType: "beeper",
  providerType: "beeper",
  accountId: "signal",
  flags: ["fromSelf", "repliesToSelf", "automated", "edited"],
  chatNameField: "extra.chatName",
  groupField: "extra.isGroup",
  separator: "\n",
  maxPartChars: 200_000,
  chatId: (chat) => `!signal-${chat.key}:beeper.example`,
  messageId: (chat, message) => `${token(chat, 0).slice(0, 4)}${message.n}`,
  itemId(chat, message) {
    return `${this.chatId(chat)}:${this.messageId(chat, message)}`;
  },
  title: (chat, day) =>
    chat.group
      ? `Signal group chat ${chat.name} — ${day}`
      : `Signal chat with ${chat.name} — ${day}`,
  partTitle: (title, part) => (part <= 1 ? title : `${title} (part ${part})`),
  header: (partTitle) => `# ${partTitle}\n\n`,
  identifiers: (member) => [
    phoneId(member.phone),
    lidId(`beeper:@signal_${member.key}:beeper.example`),
  ],
  ownerIdentifiers: () => [],
  ownerMentionIsSelf: true,
  ownerName: "Robin Vale",
  line: (time, speaker, message) => ({
    quote: null,
    head: `**${hhmm(time)}** ${speaker}: `,
    tail: `${message.edited ? " _(edited)_" : ""}${message.reaction ? ` _(reactions: ${message.reaction})_` : ""}`,
  }),
  systemLine: () => "",
  extra(chat, day, messages) {
    return {
      chatId: this.chatId(chat),
      conversationId: this.chatId(chat),
      chatName: chat.name,
      network: "Signal",
      accountId: "signal",
      isGroup: chat.group,
      messageCount: messages.length,
      attachmentCount: 0,
      participants: chat.members.map((member) => member.name),
      date: day,
    };
  },
  tags: () => ["signal"],
};

const TELEGRAM: ChatPlatform = {
  key: "telegram",
  sourceType: "telegram-messages",
  providerType: "telegram",
  accountId: String(OWNER.number),
  flags: ["fromSelf", "repliesToSelf", "automated", "edited", "system"],
  chatNameField: "extra.chatName",
  groupField: "extra.isGroup",
  separator: "\n",
  maxPartChars: 2_000_000,
  chatId: (chat) =>
    chat.group
      ? `-100${1_000_000_000 + (Number.parseInt(token(chat, 0).slice(0, 7), 16) % 900_000_000)}`
      : String((chat.members[0] ?? MAYA).number),
  messageId: (_chat, message) => String(1000 + message.n),
  itemId(chat, message) {
    return `${this.chatId(chat)}:${this.messageId(chat, message)}`;
  },
  title: (chat, day) => `${chat.name} — ${day}`,
  partTitle: (title, part, parts) => (parts <= 1 ? title : `${title} (part ${part} of ${parts})`),
  header: (partTitle) => `# ${partTitle}\n\n`,
  identifiers: (member) => [lidId(`telegram-user:${member.number}`), phoneId(member.phone)],
  ownerIdentifiers: () => [lidId(`telegram-user:${OWNER.number}`), phoneId(OWNER.phone)],
  ownerMentionIsSelf: false,
  ownerName: "You",
  line: (time, speaker, message, quote) => ({
    quote,
    head: `**${hhmm(time)}** ${speaker}: `,
    tail: message.edited ? " (edited)" : "",
  }),
  systemLine: (time, message) => `${hhmm(time)} _${message.words}_`,
  extra(chat, day, messages) {
    return {
      chatId: this.chatId(chat),
      conversationId: this.chatId(chat),
      chatName: chat.name,
      chatKind: chat.group ? "group" : "private",
      isGroup: chat.group,
      isArchived: false,
      messageCount: messages.filter((message) => message.from !== "system").length,
      mediaCount: 0,
      participants: [...chat.members.map((member) => member.name), "You"],
      date: day,
    };
  },
  tags: (chat) => (chat.group ? ["group"] : []),
};

const DISCORD: ChatPlatform = {
  key: "discord",
  sourceType: "discord",
  providerType: "discord",
  accountId: "900000000000000900",
  flags: ["fromSelf", "mentionsSelf", "repliesToSelf", "automated", "edited"],
  chatNameField: "extra.channelName",
  groupField: null,
  separator: "\n",
  maxPartChars: 200_000,
  chatId: (chat) => `11${BigInt(`0x${token(chat, 0)}`) % 10n ** 16n}`.padEnd(18, "0"),
  // A snowflake is unique on the whole platform, so the item id is the bare
  // message id: the chat's own number keeps two chats' messages apart here.
  messageId: (chat, message) =>
    `12${(BigInt(`0x${token(chat, 0)}`) % 10n ** 10n) * 1_000_000n + BigInt(message.n)}`,
  itemId(chat, message) {
    return this.messageId(chat, message);
  },
  title: (chat, day) => `Example Guild #${chat.name} — ${day}`,
  partTitle: (title, part, parts) => (parts <= 1 ? title : `${title} (part ${part} of ${parts})`),
  header: (partTitle) => `# ${partTitle}\n\n`,
  identifiers: (member) => [lidId(`discord:${700000000000000000n + BigInt(member.number)}`)],
  ownerIdentifiers: () => [lidId("discord:900000000000000900")],
  ownerMentionIsSelf: true,
  ownerName: "Robin Vale",
  line: (time, speaker, message, quote) => ({
    quote,
    head: `**${hhmm(time)}** ${speaker}: `,
    tail: message.edited ? " _(edited)_" : "",
  }),
  systemLine: () => "",
  extra(chat, day, messages) {
    return {
      guildId: "800000000000000001",
      guildName: "Example Guild",
      channelId: this.chatId(chat),
      channelName: chat.name,
      channelKind: "text",
      participants: chat.members.map((member) => member.name),
      messageCount: messages.length,
      date: day,
    };
  },
  tags: () => [],
};

export const PLATFORMS: Readonly<Record<PlatformKey, ChatPlatform>> = {
  whatsapp: WHATSAPP,
  imessage: IMESSAGE,
  slack: SLACK,
  beeper: BEEPER,
  telegram: TELEGRAM,
  discord: DISCORD,
};

export function sourceIdOf(platform: ChatPlatform, accountId = platform.accountId): string {
  return `${platform.sourceType}:${accountId}`;
}

export function dayExternalId(platform: ChatPlatform, chat: Chat, day: string): string {
  return `${platform.chatId(chat)}:${day}`;
}

/**
 * The document-event profile a collector publishes for a platform: the item
 * declaration the real source makes, with the metadata fields these suites
 * filter on. `items: false` is the profile of a build from before items.
 */
export function profileEntry(
  platform: ChatPlatform,
  options: { items?: boolean; outputRevision?: number } = {},
): Record<string, unknown> {
  const fields: Record<string, unknown>[] = [
    { path: platform.chatNameField, type: "string", description: "The chat's name" },
  ];
  if (platform.groupField) {
    fields.push({
      path: platform.groupField,
      type: "boolean",
      description: "Whether the chat has more than two people",
    });
  }
  return {
    sourceType: platform.sourceType,
    outputRevision: options.outputRevision ?? 1,
    profile: {
      documentTypes: ["conversation"],
      personRoles: ["participant", "mentioned"],
      metadataFields: fields,
      ...(options.items === false
        ? {}
        : {
            items: {
              noun: "message",
              authored: true,
              threaded: true,
              flags: [...platform.flags],
            },
          }),
    },
  };
}

// ── Rendering a day ─────────────────────────────────────────────────────────

function speakerOf(platform: ChatPlatform, from: Sender): string {
  if (from === "self") return platform.ownerName;
  if (from === "system") return "";
  return "bot" in from ? from.bot : from.name;
}

function authorOf(platform: ChatPlatform, from: Sender): DocumentItemAuthor | undefined {
  if (from === "system") return undefined;
  if (from === "self") {
    const identifiers = platform.ownerIdentifiers();
    return {
      name: platform.ownerName,
      ...(identifiers.length > 0 ? { identifiers } : {}),
      isSelf: true,
    };
  }
  if ("bot" in from) return { name: from.bot, kind: "agent" };
  return { name: from.name, identifiers: platform.identifiers(from) };
}

function mentionOf(platform: ChatPlatform, member: CastMember): PersonMention {
  return { role: "participant", name: member.name, identifiers: platform.identifiers(member) };
}

function ownerMention(platform: ChatPlatform): PersonMention {
  const identifiers = platform.ownerIdentifiers();
  return {
    role: "participant",
    name: platform.ownerName,
    ...(identifiers.length > 0 ? { identifiers } : {}),
    ...(platform.ownerMentionIsSelf ? { isSelf: true } : {}),
  };
}

function flagsOf(platform: ChatPlatform, chat: Chat, message: ChatMessage): DocumentItemFlag[] {
  const declared = new Set(platform.flags);
  const flags: DocumentItemFlag[] = [];
  const add = (flag: DocumentItemFlag): void => {
    if (declared.has(flag)) flags.push(flag);
  };
  if (message.from === "system") {
    add("system");
    return flags;
  }
  if (message.from === "self") add("fromSelf");
  if (message.mentionsSelf) add("mentionsSelf");
  if (typeof message.from === "object" && "bot" in message.from) add("automated");
  if (message.edited) add("edited");
  if (message.replyTo !== undefined) {
    const parent = chat.messages.find((candidate) => candidate.n === message.replyTo);
    if (parent?.from === "self") add("repliesToSelf");
  }
  return flags;
}

export interface RenderOptions {
  /** Overrides the platform's own size limit, to force a day into parts. */
  maxChars?: number;
  /** `false` renders the day as a collector from before items did: the same body, no declaration. */
  items?: boolean;
  /** The account the documents belong to; the platform's own by default. */
  accountId?: string;
}

/**
 * Every document a chat's day is stored as right now: one, or several parts
 * when the day is past the size limit. Empty when the day holds no message.
 */
export function renderDay(
  platform: ChatPlatform,
  chat: Chat,
  day: string,
  options: RenderOptions = {},
): DocumentInput[] {
  const messages = chat.messages
    .filter((message) => utcDay(message.at) === day)
    // A platform without system notices does not render them at all.
    .filter((message) => message.from !== "system" || platform.flags.includes("system"))
    .sort((a, b) => a.at - b.at || a.n - b.n);
  if (messages.length === 0) return [];
  const externalId = dayExternalId(platform, chat, day);
  const title = platform.title(chat, day);

  const blocks: ItemizedBlock[] = messages.map((message) => {
    const parent =
      message.replyTo === undefined
        ? undefined
        : chat.messages.find((candidate) => candidate.n === message.replyTo);
    const facts: DocumentItemFacts = {
      id: platform.itemId(chat, message),
      at: message.at,
      flags: flagsOf(platform, chat, message),
    };
    const author = authorOf(platform, message.from);
    if (author) facts.author = author;
    if (parent) {
      const parentDay = utcDay(parent.at);
      facts.parent =
        parentDay === day
          ? { id: platform.itemId(chat, parent) }
          : {
              id: platform.itemId(chat, parent),
              externalId: dayExternalId(platform, chat, parentDay),
            };
    }
    const write = (writer: ItemWriter): void => {
      if (message.from === "system") {
        writer.append(platform.systemLine(message.at, message));
        return;
      }
      const quote = parent ? quoteLine(speakerOf(platform, parent.from), parent.words) : null;
      const line = platform.line(message.at, speakerOf(platform, message.from), message, quote);
      if (line.quote) writer.append(line.quote);
      writer.append(line.head).text(message.words);
      if (line.tail) writer.append(line.tail);
    };
    return { facts, write };
  });

  const parts = renderItemizedParts({
    externalId,
    maxChars: options.maxChars ?? platform.maxPartChars,
    separator: platform.separator,
    header: (part, count) => platform.header(platform.partTitle(title, part, count), chat),
    blocks,
  });

  // A reply whose parent landed in another part of the same day names that part.
  const partOf = new Map<string, string>();
  for (const part of parts) {
    for (const item of part.items.items) partOf.set(item.id, part.externalId);
  }
  for (const part of parts) {
    for (const item of part.items.items) {
      if (!item.parent || item.parent.externalId !== undefined) continue;
      const holder = partOf.get(item.parent.id);
      if (holder !== undefined && holder !== part.externalId) item.parent.externalId = holder;
    }
  }

  const accountId = options.accountId ?? platform.accountId;
  const people: PersonMention[] = [
    ...chat.members.map((member) => mentionOf(platform, member)),
    ownerMention(platform),
  ];
  const first = messages[0] as ChatMessage;
  const last = messages[messages.length - 1] as ChatMessage;
  return parts.map((part, index) => {
    const document = {
      providerId: `${platform.providerType}:${accountId}`,
      sourceId: `${platform.sourceType}:${accountId}`,
      externalId: part.externalId,
      title: platform.partTitle(title, index + 1, parts.length),
      content: part.content,
      contentHash: `sha256:${createHash("sha256").update(part.content).digest("hex")}`,
      metadata: {
        documentType: "conversation",
        tags: platform.tags(chat),
        people,
        extra: platform.extra(chat, day, messages),
      },
      sourceCreatedAt: new Date(first.at).toISOString(),
      sourceUpdatedAt: new Date(last.at).toISOString(),
      ...(options.items === false ? {} : { items: part.items }),
      ...(part.continuation && options.items !== false ? { continuation: part.continuation } : {}),
    };
    return document as unknown as DocumentInput;
  });
}

/** Every day a chat has a message on, oldest first. */
export function daysOf(chat: Chat): string[] {
  return [...new Set(chat.messages.map((message) => utcDay(message.at)))].sort();
}

/** Every document of every day of the given chats. */
export function renderChats(
  platform: ChatPlatform,
  chats: readonly Chat[],
  options: RenderOptions = {},
): DocumentInput[] {
  return chats.flatMap((chat) =>
    daysOf(chat).flatMap((day) => renderDay(platform, chat, day, options)),
  );
}

// ── Seeded history ──────────────────────────────────────────────────────────

/** A small deterministic generator (mulberry32). */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Small talk no watch in these suites is about. None of these lines holds a
 * word a recall arm looks for, so a firing on one is always a defect.
 */
const SMALL_TALK = [
  "Morning all, coffee is on",
  "Did anyone water the ferns",
  "The projector cable is back in the drawer",
  "Lunch at the corner place around noon",
  "I moved the easels to the back room",
  "Rain again, bring a jacket",
  "The kiln finished its cycle overnight",
  "Parking is free on the east side today",
  "New glaze samples are on the shelf",
  "Can someone lock up tonight",
  "Thanks, that worked",
  "On it",
  "Sounds good to me",
  "Photos from the open studio are up",
  "The delivery slot moved to Thursday",
  "I will bring the folding chairs",
  "Half the class signed up already",
  "The heater in room two is fixed",
  "Running the test print now",
  "See everyone at the usual time",
] as const;

const GROUP_NAMES = [
  "Riverside Estate",
  "Stellar Sound",
  "Clay Club",
  "Open Studio Volunteers",
  "Friday Print Run",
  "Trail Crew",
  "Book Swap",
  "Allotment Rota",
] as const;

export interface HistoryOptions {
  readonly seed: number;
  /** Direct chats, one per cast member in order. */
  readonly directChats: number;
  readonly groupChats: number;
  /** Days of history per chat. */
  readonly days: number;
  readonly messagesPerDay: number;
  /** The instant the newest day of history starts at. */
  readonly newestDayStart: number;
}

/**
 * Chats with days of small talk behind them: what a source holds before a
 * watch is asked for. Every message is dated from `newestDayStart` backwards.
 */
export function generateHistory(options: HistoryOptions): Chat[] {
  const random = seeded(options.seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)] as T;
  const chats: Chat[] = [];
  for (let index = 0; index < options.directChats; index += 1) {
    const member = CAST[index % CAST.length] as CastMember;
    chats.push(newChat(member.name, false, [member]));
  }
  for (let index = 0; index < options.groupChats; index += 1) {
    const size = 2 + Math.floor(random() * (CAST.length - 1));
    const members = [...CAST].sort(() => random() - 0.5).slice(0, size);
    chats.push(newChat(GROUP_NAMES[index % GROUP_NAMES.length] as string, true, members));
  }
  for (const chat of chats) {
    for (let day = 0; day < options.days; day += 1) {
      const start = options.newestDayStart - day * DAY_MS + 8 * HOUR_MS;
      for (let index = 0; index < options.messagesPerDay; index += 1) {
        const from: Sender = random() < 0.3 ? "self" : pick(chat.members);
        const at = start + index * 7 * MINUTE_MS + Math.floor(random() * MINUTE_MS);
        const previous = chat.messages.filter((message) => utcDay(message.at) === utcDay(at));
        const replyTo = previous.length > 0 && random() < 0.2 ? pick(previous).n : undefined;
        say(chat, from, at, pick(SMALL_TALK), replyTo === undefined ? {} : { replyTo });
      }
    }
  }
  return chats;
}

// ── Reading the gateway's stores ────────────────────────────────────────────

export interface JournalItem {
  id: string;
  at: string;
  change: "added" | "edited" | "removed";
  author: { personId: string | null; isSelf: boolean; name?: string; kind: string } | null;
  flags: string[];
  parent?: { itemId: string; docId?: string; authorIsSelf?: boolean };
  fingerprint: string;
  hasText: boolean;
}

export interface ItemEvent {
  seq: number;
  occurredAt: string;
  docId: string;
  sourceId: string;
  title: string;
  item: JournalItem;
}

export interface DocEvent {
  seq: number;
  op: "created" | "updated";
  docId: string;
  sourceId: string;
  title: string;
}

function readOnly<T>(path: string, read: (db: Database.Database) => T): T {
  const db = new Database(path, { readonly: true, fileMustExist: true, timeout: 10_000 });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function journalRows(
  watchDbPath: string,
  kind: string,
): { seq: number; occurred_at: string; payload: string }[] {
  return readOnly(watchDbPath, (db) =>
    db
      .prepare<[string], { seq: number; occurred_at: string; payload: string }>(
        "SELECT seq, occurred_at, payload FROM watch_events WHERE kind = ? ORDER BY seq ASC",
      )
      .all(kind),
  );
}

/** Every `doc.item` event the journal holds, in order, optionally for one source. */
export function itemEvents(watchDbPath: string, sourceId?: string): ItemEvent[] {
  return journalRows(watchDbPath, "doc.item")
    .map((row) => {
      const payload = JSON.parse(row.payload) as Omit<ItemEvent, "seq" | "occurredAt">;
      return { ...payload, seq: row.seq, occurredAt: row.occurred_at };
    })
    .filter((event) => sourceId === undefined || event.sourceId === sourceId);
}

/** Every `doc.event` the journal holds, in order, optionally for one source. */
export function docEvents(watchDbPath: string, sourceId?: string): DocEvent[] {
  return journalRows(watchDbPath, "doc.event")
    .map((row) => ({ ...(JSON.parse(row.payload) as Omit<DocEvent, "seq">), seq: row.seq }))
    .filter((event) => sourceId === undefined || event.sourceId === sourceId);
}

/** `change:itemId` for each event, the form assertions compare. */
export function changes(events: readonly ItemEvent[]): string[] {
  return events.map((event) => `${event.item.change}:${event.item.id}`);
}

/** The gateway's id for a stored document, or null when it holds none. */
export function documentId(
  dbPath: string,
  sourceId: string,
  externalId: string,
  streamId?: string,
): string | null {
  return readOnly(dbPath, (db) => {
    const rows = db
      .prepare<[string, string], { id: string; stream_id: string }>(
        "SELECT id, stream_id FROM documents WHERE source_id = ? AND external_id = ?",
      )
      .all(sourceId, externalId)
      .filter((row) => streamId === undefined || row.stream_id === streamId);
    return rows[0]?.id ?? null;
  });
}

/** How many documents a source holds, optionally only those whose external id starts with a prefix. */
export function documentCount(dbPath: string, sourceId: string, externalIdPrefix = ""): number {
  return readOnly(
    dbPath,
    (db) =>
      db
        .prepare<[string], { external_id: string }>(
          "SELECT external_id FROM documents WHERE source_id = ?",
        )
        .all(sourceId)
        .filter((row) => row.external_id.startsWith(externalIdPrefix)).length,
  );
}

/**
 * Whether the journal has read every stored document of a source as it stands:
 * the item declaration the ledger last read for each is the one stored now.
 * True is the proof that nothing about those documents is still to be
 * journaled, which an assertion that something was NOT journaled needs.
 */
export function ledgerCaughtUp(dbPath: string, watchDbPath: string, sourceId: string): boolean {
  const stored = readOnly(dbPath, (db) =>
    db
      .prepare<[string], { id: string; items_hash: string | null }>(
        `SELECT d.id AS id, l.items_hash AS items_hash
           FROM documents d LEFT JOIN document_item_layouts l ON l.document_id = d.id
          WHERE d.source_id = ?`,
      )
      .all(sourceId),
  );
  const known = readOnly(watchDbPath, (db) => {
    const exists = db
      .prepare<[], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'item_ledger_documents'",
      )
      .get();
    if (!exists) return new Map<string, string>();
    return new Map(
      db
        .prepare<[], { doc_id: string; items_hash: string }>(
          "SELECT doc_id, items_hash FROM item_ledger_documents",
        )
        .all()
        .map((row) => [row.doc_id, row.items_hash]),
    );
  });
  return stored.every((row) => (known.get(row.id) ?? "") === (row.items_hash ?? ""));
}

/** How many items the ledger holds for a source, optionally only those whose id starts with a prefix. */
export function ledgerSize(watchDbPath: string, sourceId: string, itemIdPrefix = ""): number {
  return readOnly(
    watchDbPath,
    (db) =>
      db
        .prepare<[string], { item_id: string }>(
          "SELECT item_id FROM item_ledger WHERE source_id = ?",
        )
        .all(sourceId)
        .filter((row) => row.item_id.startsWith(itemIdPrefix)).length,
  );
}

/** The documents the ledger places a source's items in, for ids starting with a prefix. */
export function ledgerDocuments(
  watchDbPath: string,
  sourceId: string,
  itemIdPrefix: string,
): string[] {
  return readOnly(watchDbPath, (db) => [
    ...new Set(
      db
        .prepare<[string], { item_id: string; doc_id: string }>(
          "SELECT item_id, doc_id FROM item_ledger WHERE source_id = ?",
        )
        .all(sourceId)
        .filter((row) => row.item_id.startsWith(itemIdPrefix))
        .map((row) => row.doc_id),
    ),
  ]);
}

// ── Waiting ─────────────────────────────────────────────────────────────────

function pollPause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 400));
}

/** Poll `probe` until `done` accepts its value; throws naming `what` and the last value. */
export async function until<T>(
  what: string,
  probe: () => T | Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 90_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await probe();
  while (!done(last)) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out after ${timeoutMs}ms waiting for ${what}; last read: ${JSON.stringify(last)?.slice(0, 2_000)}`,
      );
    }
    await pollPause();
    last = await probe();
  }
  return last;
}

/**
 * Report a sync phase for a source the way a collector's engine does, and wait
 * until the gateway knows it. `bootstrap` is a source replaying its history.
 */
export async function reportSyncPhase(
  json: GatewayJson,
  collector: PairedCollector,
  sourceId: string,
  phase: "bootstrap" | "incremental",
): Promise<void> {
  collector.ws.emitEvent("sync.status", {
    sourceId,
    deviceId: collector.deviceId,
    state: phase === "bootstrap" ? "syncing" : "completed",
    progress: { phase, processed: 0 },
  });
  await until(
    `the gateway to know ${sourceId} is in its ${phase} phase`,
    async () =>
      JSON.stringify(
        await json(`/admin/sync/status/${encodeURIComponent(sourceId)}`).catch(() => null),
      ),
    (status) =>
      phase === "bootstrap"
        ? status.includes('"phase":"bootstrap"')
        : status !== "null" && !status.includes('"phase":"bootstrap"'),
    20_000,
  );
}

// ── Watches ─────────────────────────────────────────────────────────────────

/** An admin JSON request to the gateway under test. */
export type GatewayJson = <T = unknown>(path: string, init?: RequestInit) => Promise<T>;

export interface FiringItemView {
  id: string;
  docId: string;
  at: string;
  author?: string | null;
  excerpt?: string;
}

export interface FiringView {
  seq: number;
  firedAt: string;
  payload: Record<string, unknown>;
  documents: { id: string; title?: string }[];
  items?: FiringItemView[];
}

export async function ontologyFingerprint(json: GatewayJson): Promise<string> {
  return (await json<{ fingerprint: string }>("/admin/watch/ontology")).fingerprint;
}

/**
 * Install a hand-written watch. `fromSeq: 0` makes it read the whole journal,
 * so anything the history before it announced would fire it.
 */
export async function addWatch(
  json: GatewayJson,
  watch: Record<string, unknown>,
  fromSeq?: number,
): Promise<string> {
  const dsl = {
    watch: {
      firing_policy: "stays_active",
      ontology_fingerprint: await ontologyFingerprint(json),
      ...watch,
    },
  };
  try {
    const created = await json<{ watch: { id: string } }>("/admin/watch/watches", {
      method: "POST",
      body: JSON.stringify(fromSeq === undefined ? { dsl } : { dsl, fromSeq }),
    });
    return created.watch.id;
  } catch (error) {
    const body = (error as { body?: unknown }).body;
    throw new Error(
      `watch ${String(watch["name"])} was refused: ${JSON.stringify(body ?? String(error)).slice(0, 3_000)}`,
      { cause: error },
    );
  }
}

/** The answer to adding a watch the gateway should refuse: its diagnostic codes. */
export async function refusalCodes(
  json: GatewayJson,
  watch: Record<string, unknown>,
): Promise<string[]> {
  const dsl = {
    watch: {
      firing_policy: "stays_active",
      ontology_fingerprint: await ontologyFingerprint(json),
      ...watch,
    },
  };
  try {
    await json("/admin/watch/watches", { method: "POST", body: JSON.stringify({ dsl }) });
  } catch (error) {
    // One harness attaches the response body as text, the other parsed.
    const raw = (error as { body?: unknown }).body;
    const body = (typeof raw === "string" ? safeParse(raw) : raw) as {
      diagnostics?: { code: string }[];
    } | null;
    return (body?.diagnostics ?? []).map((diagnostic) => diagnostic.code);
  }
  return [];
}

export async function firingsOf(json: GatewayJson, watchId: string): Promise<FiringView[]> {
  const { firings } = await json<{ firings: FiringView[] }>(
    `/admin/watch/watches/${watchId}/firings?limit=1000`,
  );
  return firings;
}

/** The ids of the items a watch has fired on, one entry per firing item, sorted. */
export async function firedItemIds(json: GatewayJson, watchId: string): Promise<string[]> {
  return (await firingsOf(json, watchId))
    .flatMap((firing) => (firing.items ?? []).map((item) => item.id))
    .sort();
}

export async function watchStatus(json: GatewayJson, watchId: string): Promise<string> {
  return (await json<{ watch: { status: string } }>(`/admin/watch/watches/${watchId}`)).watch
    .status;
}

/**
 * Wait until a watch has fired on exactly the expected items. A watch that
 * fires on more never satisfies this, and the failure lists what it fired on.
 */
export async function awaitFiredItems(
  json: GatewayJson,
  watchId: string,
  expected: readonly string[],
  what: string,
  timeoutMs = 120_000,
): Promise<void> {
  const want = [...expected].sort();
  try {
    await until(
      `${what} to have fired on exactly ${want.length} item(s)`,
      () => firedItemIds(json, watchId),
      (fired) => JSON.stringify(fired) === JSON.stringify(want),
      timeoutMs,
    );
  } catch (error) {
    // The watch's own account of what it was shown and why it stayed silent.
    const account = await Promise.all(
      ["", "/trace?limit=20"].map((view) =>
        json(`/admin/watch/watches/${watchId}${view}`).catch((failure: unknown) => String(failure)),
      ),
    );
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; wanted ${JSON.stringify(want)}; the watch says ${JSON.stringify(account).slice(0, 6_000)}`,
      { cause: error },
    );
  }
}

/**
 * Wait until a watch has evaluated every event the journal holds at the moment
 * of the call. What it has fired on by then is everything those events will
 * ever make it fire on, which is what an assertion that it did NOT fire needs.
 * The caller first makes sure the journal holds the events it means.
 */
export async function awaitEvaluated(
  json: GatewayJson,
  watchId: string,
  timeoutMs = 120_000,
): Promise<void> {
  interface Listing {
    watches: { id: string; live: { cursorSeq: number | null } }[];
    journalHead: number;
  }
  const listing = (): Promise<Listing> => json<Listing>("/admin/watch/watches");
  const head = (await listing()).journalHead;
  await until(
    `watch ${watchId} to have evaluated the journal through seq ${head}`,
    async () =>
      (await listing()).watches.find((watch) => watch.id === watchId)?.live.cursorSeq ?? null,
    (cursor) => cursor !== null && cursor >= head,
    timeoutMs,
  );
}

/** An item node on one source. */
export function itemNode(
  source: string,
  filter: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: "message",
    type: "source.document_item",
    filter: { source, ...filter },
    output_map: { item: "$e.item.id", doc: "$e.docId" },
    ...extra,
  };
}

/** A watch that is one item node and a sink reporting the item it fired on. */
export function itemWatch(
  name: string,
  source: string,
  filter: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    nodes: [itemNode(source, filter, extra)],
    sink: { input: "message", output_map: { item: "$n.message.item", doc: "$n.message.doc" } },
  };
}

/** A watch on whole documents of one source whose body holds a literal term. */
export function documentWatch(
  name: string,
  source: string,
  term: string,
  filter: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    nodes: [
      {
        id: "document",
        type: "source.document_event",
        filter: { source, event: ["created", "updated"], ...filter },
        recall: { lexical: { terms: [term], match: "token", exact: true } },
        output_map: { doc: "$e.docId" },
      },
    ],
    sink: { input: "document", output_map: { doc: "$n.document.doc" } },
  };
}

// ── A scripted judge ────────────────────────────────────────────────────────

const EVIDENCE_BEGIN = "--- BEGIN UNTRUSTED EVIDENCE ---";
const EVIDENCE_END = "--- END UNTRUSTED EVIDENCE ---";

/** One item the judge was asked about, as its prompt showed it. */
export interface JudgedItem {
  proposition: string;
  /** The words the proposition was to be decided about. */
  text: string;
  writtenBy: string;
  /** The words of the items shown as context only. */
  context: string[];
  matched: boolean;
}

export interface ScriptedJudge extends OpenAiServerHandle {
  /** Every item prompt answered, in order. */
  readonly asked: JudgedItem[];
}

function fenced(prompt: string): string[] {
  const sections: string[] = [];
  let from = 0;
  for (;;) {
    const begin = prompt.indexOf(EVIDENCE_BEGIN, from);
    if (begin < 0) return sections;
    const end = prompt.indexOf(EVIDENCE_END, begin);
    if (end < 0) return sections;
    sections.push(prompt.slice(begin + EVIDENCE_BEGIN.length, end).trim());
    from = end + EVIDENCE_END.length;
  }
}

/**
 * A `watch-judge` model that decides each item prompt by applying `decide` to
 * the judged item's own words, and nothing else: what the prompt marks as
 * context is recorded and never consulted. A prompt that is not about one
 * item is declined.
 */
export async function startScriptedJudge(
  decide: (text: string, proposition: string) => boolean,
): Promise<ScriptedJudge> {
  const asked: JudgedItem[] = [];
  const server = await startOpenAiServer({
    modelId: "scripted-watch-judge",
    respond: (messages) => {
      const prompt = messages
        .map((message) => (typeof message.content === "string" ? message.content : ""))
        .join("\n");
      const proposition = /^Proposition: (.*)$/m.exec(prompt)?.[1] ?? "";
      const [judgedJson, contextJson] = fenced(prompt);
      const judged = safeParse(judgedJson) as {
        item?: { text?: unknown; writtenBy?: unknown };
      } | null;
      const text = judged?.item?.text;
      if (typeof text !== "string") {
        return {
          kind: "text",
          text: JSON.stringify({ decision: "not_matched", because: "not an item prompt" }),
        };
      }
      const context = (safeParse(contextJson) as { text?: unknown }[] | null) ?? [];
      const matched = decide(text, proposition);
      asked.push({
        proposition,
        text,
        writtenBy: String(judged?.item?.writtenBy ?? ""),
        context: Array.isArray(context)
          ? context.map((entry) => (typeof entry.text === "string" ? entry.text : ""))
          : [],
        matched,
      });
      return {
        kind: "text",
        text: JSON.stringify({
          decision: matched ? "matched" : "not_matched",
          because: matched ? "the item says so" : "the item does not say so",
        }),
      };
    },
  });
  return Object.assign(server, { asked });
}
