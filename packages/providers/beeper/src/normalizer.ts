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
 *
 * Every rendered message is declared as an item of its document. A day too
 * long for one document continues in further ones ("parts"): nothing is cut
 * and nothing is left out.
 */

import { createHash } from "node:crypto";
import {
  cleanPersonName,
  computeContentHash,
  describeChatPicture,
  formatLid,
  htmlToMarkdown,
  isNonIdentifyingEmail,
  normalizePhone,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { DOCUMENT_ITEM_LIMITS, personIdentifiers, renderItemizedParts } from "@omnesis/types";
import { chatDayExternalId, utcDay } from "./types.js";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemizedPart,
  ItemWriter,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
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

/**
 * Longest body one document holds. A day past it continues in further
 * documents; a single message longer than this gets a document to itself.
 */
export const MAX_PART_CHARS = 200_000;

/**
 * The id of a message's item: Beeper's message id, scoped by its chat since
 * nothing says a bridge's ids are unique across chats. An id too long to
 * declare is replaced by a digest of itself, which is as stable.
 */
export function beeperItemId(chatId: string, messageId: string): string {
  const id = `${chatId}:${messageId}`;
  if (id.length <= DOCUMENT_ITEM_LIMITS.idChars) return id;
  return `sha256:${createHash("sha256").update(id).digest("hex")}`;
}

/** The platform half of the lid a Beeper user id is filed under. */
export const BEEPER_LID_PLATFORM = "beeper";

/** Message types that are not something a person said in the chat. */
const NON_CONTENT_TYPES = new Set(["NOTICE", "REACTION"]);

/**
 * The notice a bridge posts in place of a picture or video sent to be seen once,
 * which the network gives to its own app alone.
 */
const SEEN_ONCE_NOTICE =
  /^This ([a-z][a-z ]{0,30}) can only be (?:viewed|replayed) once\. Use the (\S.{0,40}?) app to view\.?$/i;

/** `[photo that can only be viewed on Instagram]`, for a notice that stands for one. */
function seenOncePlaceholder(message: BeeperMessage): string | undefined {
  if (message.type !== "NOTICE") return undefined;
  const match = SEEN_ONCE_NOTICE.exec(message.text?.trim() ?? "");
  if (!match) return undefined;
  const kind = match[1].toLowerCase();
  return `[${kind === "image" ? "photo" : kind} that can only be viewed on ${match[2]}]`;
}

/** `linkedin`, `facebook-messenger`: the network as a tag a search can filter on. */
export function networkTag(network: string | undefined): string | undefined {
  const tag = (network ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return tag || undefined;
}

/**
 * Names a network shows for someone it will not name: a LinkedIn member
 * outside the owner's network, a deleted account. They would merge strangers
 * into one person, so they are treated as no name at all.
 */
const PLACEHOLDER_NAMES = new Set(["linkedin member", "linkedin user", "unknown", "unknown user"]);

function personName(raw: string | null | undefined): string | undefined {
  const name = cleanPersonName(raw ?? undefined);
  return name && !PLACEHOLDER_NAMES.has(name.toLowerCase()) ? name : undefined;
}

function bareHandle(raw: string | null | undefined): string | undefined {
  const handle = raw?.trim().replace(/^@/, "").toLowerCase();
  return handle || undefined;
}

/**
 * A user's display name, unless it is only their handle: a network that has no
 * real name for someone (Instagram often has none) shows the handle in its place,
 * and a handle is not a name.
 */
function displayName(user: BeeperUser): string | undefined {
  const name = personName(user.fullName);
  if (!name) return undefined;
  const handle = bareHandle(user.username);
  return handle && bareHandle(name) === handle ? undefined : name;
}

/**
 * The lid platform a network's handles are filed under: `beeper-instagram` for
 * Beeper's `instagramgo` bridge. A handle is unique only within its network, so
 * it is never filed bare; the `go` suffix Beeper gives its newer bridges is
 * dropped so the handle keeps its key when a network moves to one.
 */
export function handlePlatform(bridgeType: string | undefined): string | undefined {
  const key = (bridgeType ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!key || key === "matrix") return undefined;
  const stem = key.endsWith("go") && key.length > 2 ? key.slice(0, -2) : key;
  return `${BEEPER_LID_PLATFORM}-${stem}`;
}

/** Slack's built-in bot, which Beeper does not mark as a bot. */
const SLACKBOT_ID = /uslackbot(?::|$)/i;

function isBot(user: { id: string; isNetworkBot?: boolean | null }, bridgeType?: string): boolean {
  if (user.isNetworkBot === true) return true;
  return (bridgeType ?? "").toLowerCase().startsWith("slack") && SLACKBOT_ID.test(user.id);
}

function mentionFor(
  user: BeeperUser,
  phoneRegion: string | undefined,
  handles: string | undefined,
): PersonMention {
  const name = displayName(user);
  const email = user.email?.trim().toLowerCase();
  const phone = user.phoneNumber
    ? normalizePhone(user.phoneNumber, phoneRegion as Parameters<typeof normalizePhone>[1])
    : null;
  // Built field by field: a spread would let a misnamed key through unchecked.
  const mention: PersonMention = {
    role: "participant",
    lids: [formatLid(BEEPER_LID_PLATFORM, user.id)],
  };
  const handle = bareHandle(user.username);
  if (handles && handle) mention.lids?.push(formatLid(handles, handle));
  if (name) mention.name = name;
  if (email && email.includes("@") && !isNonIdentifyingEmail(email)) mention.emails = [email];
  if (phone) mention.phones = [phone];
  return mention;
}

interface Roster {
  /** A mention for every other person in the chat, by Beeper user id. */
  mentions: Map<string, PersonMention>;
  /** Display names of the other people in the chat. */
  others: string[];
  /** Beeper user ids of the other people in the chat. */
  otherIds: string[];
  /** Whether the owner is a listed participant. */
  selfPresent: boolean;
  selfName?: string;
  /** Display name by Beeper user id, for a message that names no sender. */
  names: Map<string, string>;
  /** Senders whose messages are rendered but who are not people: bots. */
  bots: Set<string>;
}

/**
 * Who is in the chat. The owner is marked `isSelf`: one Beeper inbox spans
 * several networks, each with its own identity for the owner, so no single
 * account id could name them. Everyone else is a participant keyed by their
 * Beeper user id, with the handle, phone number or email Beeper exposes for them.
 */
function roster(chat: BeeperChat, messages: BeeperMessage[], ctx: NormalizeContext): Roster {
  const selfId = ctx.account?.user?.id;
  const bridgeType = ctx.account?.bridge?.type?.trim();
  const handles = handlePlatform(bridgeType);
  const isSelf = (user: BeeperUser): boolean =>
    user.isSelf === true || (selfId !== undefined && user.id === selfId);

  const mentions = new Map<string, PersonMention>();
  const others: string[] = [];
  const otherIds: string[] = [];
  const names = new Map<string, string>();
  const bots = new Set<string>();
  const seen = new Set<string>();
  let selfName = personName(ctx.account?.user?.fullName);
  let selfPresent = false;

  for (const user of chat.participants) {
    if (seen.has(user.id)) continue;
    seen.add(user.id);
    const name = displayName(user);
    if (name) names.set(user.id, name);
    if (isSelf(user)) {
      selfPresent = true;
      selfName ??= name;
      continue;
    }
    if (isBot(user, bridgeType)) {
      bots.add(user.id);
      continue;
    }
    if (name) others.push(name);
    otherIds.push(user.id);
    mentions.set(user.id, mentionFor(user, ctx.phoneRegion, handles));
  }

  // A sender Beeper did not list as a participant (a large group returns a
  // subset) is still someone in the conversation.
  for (const message of messages) {
    if (message.isSender || !message.senderID || seen.has(message.senderID)) continue;
    seen.add(message.senderID);
    if (isBot({ id: message.senderID }, bridgeType)) {
      bots.add(message.senderID);
      continue;
    }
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
    mentions.set(message.senderID, mention);
  }

  return { mentions, others, otherIds, selfPresent, selfName, names, bots };
}

/**
 * The people one day of a chat links to. A one-to-one chat links its
 * counterpart every day. A group links only who wrote that day: a group's
 * roster can run to hundreds, and linking every member to every day would make
 * each of them a correspondent of everyone else in it. The owner is linked
 * when they wrote that day, or, in a one-to-one chat, when they are in it.
 */
function peopleOfDay(chat: BeeperChat, messages: BeeperMessage[], roster: Roster): PersonMention[] {
  const wroteToday = messages.some((m) => m.isSender);
  const people: PersonMention[] = [];
  if (chat.isGroup) {
    const added = new Set<string>();
    for (const message of messages) {
      if (message.isSender || !message.senderID || added.has(message.senderID)) continue;
      added.add(message.senderID);
      const mention = roster.mentions.get(message.senderID);
      if (mention) people.push(mention);
    }
  } else {
    people.push(...roster.mentions.values());
  }
  if (wroteToday || (!chat.isGroup && roster.selfPresent)) {
    const self: PersonMention = { role: "participant", isSelf: true };
    if (roster.selfName) self.name = roster.selfName;
    people.unshift(self);
  }
  return people;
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

/** `[image: plan.png]`: what stands in the body for an attachment's file. */
function attachmentPlaceholder(a: BeeperAttachment): string {
  const parts = [attachmentKind(a)];
  if (typeof a.duration === "number" && a.duration > 0) parts.push(formatDuration(a.duration));
  const label = a.fileName?.trim() ? `${parts.join(" ")}: ${a.fileName.trim()}` : parts.join(" ");
  const note = a.placeholder ? ` — ${transcriptionPlaceholderNote(a.placeholder)}` : "";
  return `[${label}${note}]`;
}

/** What a voice note says, transcribed by Beeper or by Omnesis. */
function spokenText(a: BeeperAttachment): string {
  return a.transcription?.transcription.trim() ?? "";
}

/** A tag, or a character entity: what marks a message body as HTML rather than plain text. */
const MARKUP = /<\/?[a-z][^>]*>|&(?:[a-z]{2,8}|#\d{1,6}|#x[0-9a-f]{1,5});/i;

/** Beeper returns rich text; markup and entities are converted, plain text passes through. */
function messageText(message: BeeperMessage): string {
  const raw = (message.text ?? "").trim();
  const text = MARKUP.test(raw) ? htmlToMarkdown(raw).trim() : raw;
  const title = message.fullTitle?.trim();
  return title && !text.includes(title) ? [title, text].filter(Boolean).join("\n") : text;
}

function reactionSummary(reactions: string[]): string {
  if (reactions.length === 0) return "";
  const counts = new Map<string, number>();
  for (const key of reactions) counts.set(key, (counts.get(key) ?? 0) + 1);
  const parts = [...counts].map(([key, count]) => (count > 1 ? `${key}×${count}` : key));
  return ` _(reactions: ${parts.join(" ")})_`;
}

/**
 * Whether a message is something a person sent that is still there to read, or
 * the notice standing for a picture or video only the network's own app shows.
 */
export function isContent(message: BeeperMessage): boolean {
  if (message.isDeleted || message.isHidden) return false;
  return !NON_CONTENT_TYPES.has(message.type ?? "") || seenOncePlaceholder(message) !== undefined;
}

function compareMessages(a: BeeperMessage, b: BeeperMessage): number {
  if (a.time !== b.time) return a.time - b.time;
  const left = a.sortKey ?? a.id;
  const right = b.sortKey ?? b.id;
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The UTC days from `fromDay` on (inclusive) on which Beeper lists a message
 * marked deleted and on which no message renders a line: days whose documents,
 * if any were written, hold only messages that are gone. A day Beeper lists
 * nothing for is not one of them; that is an absence, not a deletion.
 */
export function emptiedDays(rawMessages: readonly BeeperMessage[], fromDay?: string): string[] {
  const unique = new Map<string, BeeperMessage>();
  for (const message of rawMessages) unique.set(message.id, message);
  const deleted = new Set<string>();
  const rendered = new Set<string>();
  for (const message of unique.values()) {
    const day = utcDay(message.time);
    if (fromDay && day < fromDay) continue;
    if (message.isDeleted) deleted.add(day);
    else if (isContent(message) && (messageText(message) || message.attachments.length > 0)) {
      rendered.add(day);
    }
  }
  return [...deleted].filter((day) => !rendered.has(day)).sort();
}

/** A message that renders a line, with what the line is made of. */
interface RenderedMessage {
  message: BeeperMessage;
  itemId: string;
  /** The name the line shows. */
  who: string;
  text: string;
  /** What stands for a picture or video Beeper was not given. */
  seenOnce?: string;
}

function renderedMessage(
  chat: BeeperChat,
  message: BeeperMessage,
  people: Roster,
): RenderedMessage | null {
  const seenOnce = seenOncePlaceholder(message);
  // The notice's wording is the bridge's, not the sender's.
  const text = seenOnce ? "" : messageText(message);
  if (!text && !seenOnce && message.attachments.length === 0) return null;
  const who = message.isSender
    ? (people.selfName ?? "You")
    : (personName(message.senderName) ??
      (message.senderID ? people.names.get(message.senderID) : undefined) ??
      "Unknown");
  return {
    message,
    itemId: beeperItemId(chat.id, message.id),
    who,
    text,
    ...(seenOnce ? { seenOnce } : {}),
  };
}

/**
 * Write one message's line through `w`: time, name, attachment placeholders
 * and the edit and reaction markers with `append`, the sender's own words
 * with `text`. The words are the message's text; a message without text whose
 * first attachment is a transcribed voice note has that transcript as its
 * words. Any further transcript is shown after its placeholder.
 */
function writeMessage(w: ItemWriter, r: RenderedMessage): void {
  const { message, text } = r;
  w.append(`**${formatTime(message.time)}** ${r.who}: `);
  w.text(text);
  if (r.seenOnce) w.append(r.seenOnce);
  message.attachments.forEach((attachment, index) => {
    const lead = text || index > 0 ? " " : "";
    w.append(`${lead}${attachmentPlaceholder(attachment)}`);
    const spoken = spokenText(attachment);
    if (!spoken) return;
    w.append(" ");
    if (!text && index === 0) w.transcript(spoken);
    else w.append(spoken);
  });
  if (message.edited) w.append(" _(edited)_");
  w.append(reactionSummary(message.reactions));
}

/** Everything a message says: its text and every voice note's transcript. */
function wordsOf(r: RenderedMessage): string[] {
  return [r.text, ...r.message.attachments.map(spokenText)].filter((piece) => piece.length > 0);
}

/** The line a picture, video or PDF without text is found by; `parent` is its day's document. */
export function describeBeeperPicture(
  chat: BeeperChat,
  parent: DocumentInput,
  message: BeeperMessage,
  mimeType: string,
): string {
  const named = String(parent.metadata.extra?.chatName ?? "");
  const listed = chat.participants.find((user) => user.id === message.senderID);
  const sender =
    personName(message.senderName) ?? (listed ? displayName(listed) : undefined) ?? "someone";
  return describeChatPicture({
    mimeType,
    chat: named,
    isGroup: chat.isGroup,
    ...(message.isSender ? {} : { sender }),
    date: utcDay(message.time),
    time: formatTime(message.time),
  });
}

/** A name short enough to declare, unless it is a stand-in for no name. */
function declaredName(name: string | undefined): string | undefined {
  return name && name.length <= DOCUMENT_ITEM_LIMITS.nameChars ? name : undefined;
}

/**
 * Who wrote a message, identified the way the day's `people` identify them:
 * the owner by `isSelf`, anyone else by the identifiers of their mention. A
 * bot is software and carries a name only.
 */
function authorOf(r: RenderedMessage, people: Roster): DocumentItemAuthor | undefined {
  const { message } = r;
  if (message.isSender) {
    const name = declaredName(people.selfName);
    return { ...(name ? { name } : {}), isSelf: true };
  }
  const name = declaredName(r.who === "Unknown" ? undefined : r.who);
  if (message.senderID && people.bots.has(message.senderID)) {
    return { ...(name ? { name } : {}), kind: "agent" };
  }
  const mention = message.senderID ? people.mentions.get(message.senderID) : undefined;
  const identifiers = mention
    ? personIdentifiers(mention)
        .filter((identifier) => identifier.value.length <= DOCUMENT_ITEM_LIMITS.identifierChars)
        .slice(0, DOCUMENT_ITEM_LIMITS.identifiers)
    : [];
  if (!name && identifiers.length === 0) return undefined;
  return { ...(name ? { name } : {}), ...(identifiers.length > 0 ? { identifiers } : {}) };
}

/**
 * Render every UTC day of a chat from `fromDay` on (inclusive), each as one
 * document or, past {@link MAX_PART_CHARS}, as several. Days that render no
 * message produce no document.
 *
 * `rawMessages` may reach back before `fromDay`: a reply to one of those
 * names its parent in that earlier day's document.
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

  const people = roster(chat, messages, ctx);
  const byDay = new Map<string, RenderedMessage[]>();
  /** Every message that has a line, on any day, by Beeper message id. */
  const lines = new Map<string, RenderedMessage>();
  for (const message of messages) {
    const rendered = renderedMessage(chat, message, people);
    if (!rendered) continue;
    lines.set(message.id, rendered);
    const day = utcDay(message.time);
    if (fromDay && day < fromDay) continue;
    const bucket = byDay.get(day);
    if (bucket) bucket.push(rendered);
    else byDay.set(day, [rendered]);
  }
  if (byDay.size === 0) return [];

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

  const factsOf = (r: RenderedMessage): DocumentItemFacts => {
    const facts: DocumentItemFacts = { id: r.itemId, at: r.message.time };
    const author = authorOf(r, people);
    if (author) facts.author = author;
    const flags: DocumentItemFlag[] = [];
    if (author?.isSelf) flags.push("fromSelf");
    if (author?.kind === "agent") flags.push("automated");
    const linked = r.message.linkedMessageID;
    const parent = linked && linked !== r.message.id ? lines.get(linked) : undefined;
    if (parent) {
      // Which document holds the parent is settled once every day is split.
      facts.parent = { id: parent.itemId };
      if (parent.message.isSender) flags.push("repliesToSelf");
    }
    if (r.message.edited) flags.push("edited");
    if (flags.length > 0) facts.flags = flags;
    // Taken over every word the message shows, since a transcript can sit
    // outside the text range.
    facts.fingerprintOf = wordsOf(r).join("\n");
    return facts;
  };

  const days = [...byDay].map(([day, dayMessages]) => ({
    day,
    title: dayTitle(chat, day, shared),
    parts: [] as ItemizedPart[],
    messages: dayMessages,
  }));
  /** The document each item of a rendered day is in. */
  const holder = new Map<string, string>();
  for (const entry of days) {
    entry.parts = renderItemizedParts({
      externalId: chatDayExternalId(chat.id, entry.day),
      maxChars: MAX_PART_CHARS,
      separator: "\n",
      header: (part) => `# ${partTitle(entry.title, part)}\n\n`,
      blocks: entry.messages.map((r): ItemizedBlock => ({
        facts: factsOf(r),
        write: (w) => writeMessage(w, r),
      })),
    });
    for (const part of entry.parts) {
      for (const item of part.items.items) holder.set(item.id, part.externalId);
    }
  }

  const byItemId = new Map([...lines.values()].map((r) => [r.itemId, r]));
  const docs: DocumentInput[] = [];
  for (const entry of days) {
    for (const part of entry.parts) {
      for (const item of part.items.items) {
        if (!item.parent) continue;
        // A parent on a day this call does not render is named by that day's
        // first document: how such a day is split is not known from here.
        const parent = byItemId.get(item.parent.id)!;
        const at =
          holder.get(item.parent.id) ?? chatDayExternalId(chat.id, utcDay(parent.message.time));
        if (at !== part.externalId) item.parent.externalId = at;
      }
      docs.push(partDocument(chat, entry.day, entry.title, part, byItemId, shared));
    }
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

function dayTitle(chat: BeeperChat, day: string, shared: Shared): string {
  const label = shared.network ? `${shared.network} ` : "";
  return chat.isGroup
    ? `${label}group chat ${shared.chatName} — ${day}`
    : `${label}chat with ${shared.chatName} — ${day}`;
}

/** A day's title on its first document; later documents say which part they are. */
function partTitle(title: string, part: number): string {
  return part <= 1 ? title : `${title} (part ${part})`;
}

/** One document of a day. Its counts and times describe the messages it holds. */
function partDocument(
  chat: BeeperChat,
  day: string,
  dayTitleText: string,
  part: ItemizedPart,
  byItemId: ReadonlyMap<string, RenderedMessage>,
  shared: Shared,
): DocumentInput {
  const messages = part.items.items.map((item) => byItemId.get(item.id)!.message);
  const selfMessages = messages.filter((message) => message.isSender);
  const first = messages[0];
  const last = messages[messages.length - 1];
  const lastSelf = selfMessages[selfMessages.length - 1];
  const bridgeType = shared.ctx.account?.bridge?.type?.trim();

  return {
    providerId: shared.ctx.providerId,
    sourceId: shared.ctx.sourceId,
    externalId: part.externalId,
    title: partTitle(dayTitleText, part.continuation?.part ?? 1),
    content: part.content,
    contentHash: computeContentHash(part.content),
    items: part.items,
    ...(part.continuation ? { continuation: part.continuation } : {}),
    metadata: {
      // Beeper documents no link that opens one chat, so none is invented.
      documentType: "conversation",
      tags: shared.tags,
      people: peopleOfDay(chat, messages, shared.people),
      extra: {
        chatId: chat.id,
        conversationId: chat.id,
        chatName: shared.chatName,
        ...(shared.network ? { network: shared.network } : {}),
        ...(bridgeType ? { bridgeType } : {}),
        accountId: chat.accountID,
        isGroup: chat.isGroup,
        messageCount: messages.length,
        attachmentCount: messages.reduce((sum, message) => sum + message.attachments.length, 0),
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
    sourceCreatedAt: new Date(first.time).toISOString(),
    sourceUpdatedAt: new Date(last.time).toISOString(),
  };
}
