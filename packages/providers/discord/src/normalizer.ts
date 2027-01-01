// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One document per channel per UTC day, the shape WhatsApp uses: a day of a
 * channel reads as one conversation, and a busy server does not become a
 * million one-line documents.
 */

import {
  cleanPersonName,
  computeContentHash,
  describeChatPicture,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { renderItemizedParts } from "@omnesis/types";
import {
  channelDayExternalId,
  isWellFormedMessage,
  RENDERED_MESSAGE_TYPES,
  utcDay,
} from "./types.js";
import type {
  ProviderId,
  SourceId,
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemizedPart,
  ItemWriter,
  PersonMention,
} from "@omnesis/types";
import type { ChannelRef, DiscordAttachment, DiscordMessage, DiscordUser } from "./types.js";

export interface NormalizeContext {
  providerId: ProviderId;
  sourceId: SourceId;
  /** The operator's own Discord user id, so their messages resolve to the self person. */
  selfUserId?: string;
}

/** Platform handle, namespaced so it cannot fuse with another platform's ids. */
export function discordLid(userId: string): string {
  return `discord:${userId}`;
}

/** The display name when it survives cleaning, else the username (non-empty, never an address). */
function displayName(user: DiscordUser): string {
  return cleanPersonName(user.global_name ?? undefined) ?? user.username;
}

/** A bot user, or a webhook post whose "author" is the webhook itself. */
function isAutomated(user: DiscordUser, msg?: DiscordMessage): boolean {
  return user.bot === true || msg?.webhook_id !== undefined;
}

/**
 * The longest body one document of a day carries. A day past it continues in
 * further documents; no message is cut or left out.
 */
export const MAX_CONTENT_CHARS = 200_000;

/** The longest author name an item may declare. */
const MAX_ITEM_NAME_CHARS = 256;

/** The longest label an embed's description supplies when it has no title or link. */
const EMBED_LABEL_CHARS = 80;

/**
 * The start of an embed's description, as its label. A label never ends on
 * half a character: a cut between the two halves of one drops both.
 */
function descriptionLabel(description: string | undefined): string | undefined {
  const line = description?.split("\n")[0];
  if (line === undefined || line.length <= EMBED_LABEL_CHARS) return line;
  const last = line.charCodeAt(EMBED_LABEL_CHARS - 1);
  const cutsPair = last >= 0xd800 && last <= 0xdbff;
  return line.slice(0, cutsPair ? EMBED_LABEL_CHARS - 1 : EMBED_LABEL_CHARS);
}

/**
 * The message a reply answers, when Discord attached one whose author and
 * text can be read. A deleted one comes as `null`, and one missing those
 * fields is treated the same way.
 */
function answered(msg: DiscordMessage): DiscordMessage | undefined {
  const ref: unknown = msg.referenced_message;
  if (typeof ref !== "object" || ref === null) return undefined;
  const { id, content, author } = ref as Partial<DiscordMessage>;
  if (typeof id !== "string" || id === "" || typeof content !== "string") return undefined;
  if (typeof author !== "object" || author === null) return undefined;
  if (typeof author.id !== "string" || typeof author.username !== "string") return undefined;
  return ref as DiscordMessage;
}

/** Opens the exact message in the Discord web or desktop app. */
function messageUrl(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

/** `Server #channel`, or `Server #parent › thread` for a thread or forum post. */
function channelLabel(channel: ChannelRef): string {
  return channel.parentName
    ? `${channel.guildName} #${channel.parentName} › ${channel.name}`
    : `${channel.guildName} #${channel.name}`;
}

/** Discord stamps `+00:00` offsets; the corpus carries canonical `Z` instants. */
function toIso(ts: string): string {
  return new Date(ts).toISOString();
}

function formatTime(ts: string): string {
  return toIso(ts).slice(11, 16);
}

/**
 * Replace Discord's mention markup with readable text: `<@id>` becomes the
 * mentioned user's name, custom emoji shrink to `:name:`. Channel and role
 * mentions keep their ids — the message carries no names for them.
 */
export function renderMentions(content: string, mentions: DiscordUser[] | undefined): string {
  const byId = new Map((mentions ?? []).map((u) => [u.id, displayName(u)]));
  return content
    .replace(/<@!?(\d+)>/g, (m, id: string) => {
      const name = byId.get(id);
      return name ? `@${name}` : m;
    })
    .replace(/<a?:(\w+):\d+>/g, ":$1:");
}

/** What stands in the body for an attachment's file. */
function attachmentPlaceholder(a: DiscordAttachment): string {
  const note = a.heard?.placeholder
    ? ` — ${transcriptionPlaceholderNote(a.heard.placeholder)}`
    : "";
  return `[Attachment: ${a.filename}${note}]`;
}

/** The line a picture, video or PDF without text is found by. */
export function describeDiscordPicture(
  channel: ChannelRef,
  msg: DiscordMessage,
  mimeType: string,
  selfUserId: string | undefined,
): string {
  return describeChatPicture({
    mimeType,
    chat: channelLabel(channel),
    isGroup: true,
    ...(msg.author.id === selfUserId ? {} : { sender: displayName(msg.author) }),
    date: utcDay(msg.timestamp),
    time: formatTime(msg.timestamp),
  });
}

/**
 * Write one message the way a day shows it: the first line of the message it
 * answers, the time and author, the text, a placeholder per attachment and
 * embed, and an edit marker. What a recording says follows its placeholder.
 * Only the sender's own words go through `text`; a message without text whose
 * first attachment is a transcribed recording has that transcript as its
 * words. Writes nothing for a message with no text, attachment or embed.
 */
function writeMessage(msg: DiscordMessage, w: ItemWriter): void {
  const text = renderMentions(msg.content, msg.mentions).trim();
  const placeholders: Array<{ shown: string; spoken?: string }> = [];
  for (const a of msg.attachments ?? []) {
    placeholders.push({ shown: attachmentPlaceholder(a), spoken: a.heard?.transcript });
  }
  for (const e of msg.embeds ?? []) {
    const label = e.title?.trim() || e.url || descriptionLabel(e.description);
    if (label) placeholders.push({ shown: `[Embed: ${label}]` });
  }
  if (!text && placeholders.length === 0) return;

  const ref = answered(msg);
  if (ref) {
    const quoted = renderMentions(ref.content, ref.mentions).split("\n")[0].trim();
    w.append(`> _${displayName(ref.author)}: ${quoted || "…"}_\n`);
  }
  w.append(`**${formatTime(msg.timestamp)}** ${displayName(msg.author)}: `);
  w.text(text);
  placeholders.forEach(({ shown, spoken }, index) => {
    w.append(text || index > 0 ? ` ${shown}` : shown);
    if (!spoken) return;
    w.append(" ");
    if (!text && index === 0) w.transcript(spoken);
    else w.append(spoken);
  });
  if (msg.edited_timestamp) w.append(" _(edited)_");
}

/** The line or two a day shows for one message; empty when it shows nothing. */
export function renderMessage(msg: DiscordMessage): string {
  const pieces: string[] = [];
  const add = (text: string): ItemWriter => {
    pieces.push(text);
    return collect;
  };
  const collect: ItemWriter = { append: add, text: add, transcript: add };
  writeMessage(msg, collect);
  return pieces.join("");
}

/** Whether the platform says the message addresses this user. */
function mentions(msg: DiscordMessage, userId: string): boolean {
  return (
    (msg.mentions ?? []).some((user) => user.id === userId) ||
    msg.content.includes(`<@${userId}>`) ||
    msg.content.includes(`<@!${userId}>`)
  );
}

/** Whether a message is one a day shows, and so one a day declares as an item. */
function isShown(msg: DiscordMessage): boolean {
  return RENDERED_MESSAGE_TYPES.has(msg.type) && renderMessage(msg) !== "";
}

/**
 * Who an item says wrote a message. A bot or a webhook is not a person and
 * is not resolved to one. The name is left out when an item could not carry it.
 */
function itemAuthor(msg: DiscordMessage, self: string | undefined): DocumentItemAuthor {
  const shown = displayName(msg.author);
  const name = shown.length > 0 && shown.length <= MAX_ITEM_NAME_CHARS ? { name: shown } : {};
  if (isAutomated(msg.author, msg)) return { ...name, kind: "agent" };
  return {
    ...name,
    identifiers: [{ kind: "lid", value: discordLid(msg.author.id) }],
    ...(self === msg.author.id ? { isSelf: true } : {}),
  };
}

/**
 * Render one channel's messages of one UTC day, each as one item. `messages`
 * must be that day's, oldest first. Returns one document, or several when
 * the day is longer than {@link MAX_CONTENT_CHARS}: every later one is a
 * continuation of the first, and each document's metadata describes the
 * messages in that document. Returns nothing when nothing renders — a day
 * that only saw system notices produces no document.
 */
export function normalizeChannelDay(
  channel: ChannelRef,
  day: string,
  messages: DiscordMessage[],
  ctx: NormalizeContext,
): DocumentInput[] {
  const rendered = messages.filter(isShown);
  if (rendered.length === 0) return [];
  const byId = new Map(rendered.map((m) => [m.id, m]));
  const base = channelDayExternalId(channel.id, day);
  const self = ctx.selfUserId;

  /**
   * `home` names the document each of the day's messages was placed in, once
   * that is known; until then an answered message of this day counts as
   * being in the same document as its answer.
   */
  const blocks = (home?: Map<string, string>): ItemizedBlock[] =>
    [...byId.values()].map((m) => {
      const author = m.author;
      const flags: DocumentItemFlag[] = [];
      if (self !== undefined && author.id === self) flags.push("fromSelf");
      if (self !== undefined && mentions(m, self)) flags.push("mentionsSelf");
      if (isAutomated(author, m)) flags.push("automated");
      if (m.edited_timestamp) flags.push("edited");
      const facts: DocumentItemFacts = {
        id: m.id,
        at: toIso(m.timestamp),
        author: itemAuthor(m, self),
        flags,
        // Taken over what the author typed and said, so a mentioned person's new
        // name is not an edit.
        fingerprintOf: [
          m.content,
          ...(m.attachments ?? []).flatMap((a) => a.heard?.transcript ?? []),
        ].join("\n"),
      };
      const ref = answered(m);
      if (ref && ref.id !== m.id) {
        if (self !== undefined && ref.author.id === self) flags.push("repliesToSelf");
        if (byId.has(ref.id)) {
          const ownHome = home?.get(m.id);
          const parentHome = home?.get(ref.id);
          facts.parent = {
            id: ref.id,
            ...(parentHome && parentHome !== ownHome ? { externalId: parentHome } : {}),
          };
        } else if (isWellFormedMessage(ref) && isShown(ref)) {
          // An answered message of another day, or of another channel, is an
          // item of that day's document; which of a long day's documents is
          // not known here. One this day should hold and does not is no item.
          const parentHome = channelDayExternalId(
            typeof ref.channel_id === "string" ? ref.channel_id : channel.id,
            utcDay(ref.timestamp),
          );
          if (parentHome !== base) facts.parent = { id: ref.id, externalId: parentHome };
        }
      }
      return { facts, write: (w) => writeMessage(m, w) };
    });

  const title = `${channelLabel(channel)} — ${day}`;
  const partTitle = (part: number, parts: number): string =>
    part === 1 ? title : `${title} (part ${part} of ${parts})`;
  const render = (home?: Map<string, string>): ItemizedPart[] =>
    renderItemizedParts({
      externalId: base,
      maxChars: MAX_CONTENT_CHARS,
      separator: "\n",
      header: (part, parts) => `# ${partTitle(part, parts)}\n\n`,
      blocks: blocks(home),
    });
  let parts = render();
  if (parts.length > 1) {
    // Where each message landed decides which answered messages sit in
    // another document. Naming them changes no body, so the split is the same.
    const home = new Map<string, string>();
    for (const part of parts) {
      for (const item of part.items.items) home.set(item.id, part.externalId);
    }
    parts = render(home);
  }

  return parts.map((part, index) => {
    const mine = part.items.items.map((item) => byId.get(item.id)!);
    const people: PersonMention[] = [];
    const participants = new Map<string, string>();
    for (const msg of mine) {
      const author = msg.author;
      if (isAutomated(author, msg) || participants.has(author.id)) continue;
      const name = displayName(author);
      participants.set(author.id, name);
      people.push({
        role: "participant",
        name,
        lids: [discordLid(author.id)],
        ...(self === author.id ? { isSelf: true } : {}),
      });
    }
    const mentioned = new Set<string>();
    for (const msg of mine) {
      for (const user of msg.mentions ?? []) {
        if (isAutomated(user) || participants.has(user.id) || mentioned.has(user.id)) continue;
        mentioned.add(user.id);
        people.push({
          role: "mentioned",
          name: displayName(user),
          lids: [discordLid(user.id)],
          ...(self === user.id ? { isSelf: true } : {}),
        });
      }
    }

    const first = mine[0];
    let updatedAt = toIso(mine[mine.length - 1].timestamp);
    for (const msg of mine) {
      if (!msg.edited_timestamp) continue;
      const edited = toIso(msg.edited_timestamp);
      if (edited > updatedAt) updatedAt = edited;
    }

    return {
      providerId: ctx.providerId,
      sourceId: ctx.sourceId,
      externalId: part.externalId,
      title: partTitle(index + 1, parts.length),
      content: part.content,
      contentHash: computeContentHash(part.content),
      items: part.items,
      ...(part.continuation ? { continuation: part.continuation } : {}),
      metadata: {
        sourceUrl: messageUrl(channel.guildId, channel.id, first.id),
        documentType: "conversation",
        people,
        extra: {
          guildId: channel.guildId,
          guildName: channel.guildName,
          ...channelField(channel),
          channelName: channel.name,
          channelKind: channel.kind,
          ...(channel.parentName ? { parentChannelName: channel.parentName } : {}),
          participants: [...participants.values()],
          messageCount: mine.length,
          date: day,
        },
      },
      sourceCreatedAt: toIso(first.timestamp),
      sourceUpdatedAt: updatedAt,
    };
  });
}

/**
 * The channel a day is filed under for a filter: the channel itself, or for a
 * thread or forum post the channel it was opened in, which is what the
 * published list holds. A thread whose channel is not known carries none.
 */
function channelField(channel: ChannelRef): { channelId?: string } {
  if (channel.kind === "thread" || channel.kind === "forum-post") {
    return channel.parentId ? { channelId: channel.parentId } : {};
  }
  return { channelId: channel.id };
}
