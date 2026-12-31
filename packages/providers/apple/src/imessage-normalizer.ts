// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  boundedSelfAuthoredText,
  DOCUMENT_ITEM_LIMITS,
  documentItemsProblem,
  renderItemizedParts,
} from "@omnesis/types";

import {
  computeContentHash,
  createLogger,
  normalizeEmail,
  normalizePhone,
  looksLikePhone,
  extractEmailsFromText,
  extractPhonesFromText,
  parseSourceKey,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import type {
  DocumentInput,
  SourceId,
  ProviderId,
  PersonMention,
  PersonIdentifier,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemWriter,
} from "@omnesis/types";
import type { ParsedIMessage, IMessageChatInfo, IMessageAttachmentInfo } from "./imessage-types.js";

const log = createLogger("source:apple-imessage").child("normalizer");

/**
 * The most characters one document of a day holds. A day past it, or with
 * more messages than one document may declare, continues in further
 * documents; no message is cut or left out.
 */
export const MAX_DAY_PART_CHARS = 2_000_000;

/** The same handle normalization used for document and transcription identities. */
export function imessagePersonIdentifiers(handle: string): PersonIdentifier[] {
  if (handle.includes("@")) return [{ kind: "email", value: normalizeEmail(handle) }];
  const phone = normalizePhone(handle);
  return phone ? [{ kind: "phone", value: phone }] : [];
}

/**
 * Tapback type codes to human-readable labels.
 * 2000-2005 = add reaction, 3000-3005 = remove reaction.
 * 2006/3006 are custom emoji add/remove; the emoji payload carries the label.
 */
const TAPBACK_LABELS: Record<number, string> = {
  2000: "Loved",
  2001: "Liked",
  2002: "Disliked",
  2003: "Laughed at",
  2004: "Emphasized",
  2005: "Questioned",
};

// iMessage timestamp helpers (auto-detect seconds vs nanoseconds) live in
// `./epoch.ts` next to the Core Data conversions so the 2001-01-01 epoch
// offset is defined exactly once.
export { imessageDateToDate, isoToImessageNs } from "./epoch.js";

/**
 * Format a Date to HH:MM string.
 * See #406 — planned: write clock times with a zone.
 */
function formatTime(date: Date): string {
  return date.toISOString().slice(11, 16);
}

/**
 * Format a Date to YYYY-MM-DD string.
 */
export function formatDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Get a tapback label from an associated_message_type code.
 * Removal codes (3000+) map back to their corresponding add labels.
 */
export function getTapbackLabel(type: number, emoji?: string | null): string | undefined {
  if (emoji) return emoji;
  const addType = type >= 3000 && type <= 3005 ? type - 1000 : type;
  return TAPBACK_LABELS[addType];
}

/**
 * Check if a message type is a tapback reaction (add, not remove).
 */
export function isTapback(type: number): boolean {
  return (type >= 2000 && type <= 2005) || type === 2006;
}

/**
 * Check if a message type is a tapback removal.
 */
export function isTapbackRemoval(type: number): boolean {
  return (type >= 3000 && type <= 3005) || type === 3006;
}

/**
 * A handle as a conversation shows it: `+14155550123 (Maya Reeves)` when the
 * Mac's Contacts name it, the bare handle otherwise.
 */
export function formatHandle(handle: string, name: string | undefined): string {
  return name ? `${handle} (${name})` : handle;
}

/** A message's speaker: "You", or its handle with any contact name. */
function speakerLabel(msg: ParsedIMessage): string {
  return msg.isFromMe ? msg.sender : formatHandle(msg.sender, msg.senderName);
}

/**
 * Build a display name for a chat.
 * For 1-to-1: uses the contact identifier, with its contact name when known.
 * For groups: uses the display name or "Group Chat".
 */
export function buildChatTitle(chat: IMessageChatInfo): string {
  if (chat.isGroup) {
    return chat.displayName || "Group Chat";
  }
  return formatHandle(chat.chatIdentifier, chat.handleNames?.[chat.chatIdentifier]);
}

/**
 * Build the Messages deep link (`metadata.sourceUrl`) for one day of a chat.
 *
 * `messages://open?message-guid=<guid>` opens the existing conversation,
 * scrolled to that message, on macOS and iOS — for 1:1 chats, groups and
 * alphanumeric senders alike. Address-based links (`imessage://<handles>`)
 * only ever start a new message, so the link anchors on a message instead:
 * the day's first message, which stays stable as later messages arrive.
 */
export function buildIMessageSourceUrl(messageGuid: string | undefined): string | undefined {
  if (!messageGuid) return undefined;
  return `messages://open?message-guid=${encodeURIComponent(messageGuid)}`;
}

/** The newest messages whose identifiers and state a day document lists. */
const MESSAGE_METADATA_LIMIT = 25;

const toIso = (d: Date): string => d.toISOString();

/**
 * Who spoke last, what the owner has and hasn't read, and the identifiers a
 * write-only connector needs to reply, for one day of a chat. Counts cover
 * every message of the day; the per-message list holds the newest
 * {@link MESSAGE_METADATA_LIMIT} so a busy day cannot grow the metadata
 * without bound. `handleId` is the other party's handle string, not chat.db's
 * local row number, so two Macs holding the same conversation emit the same
 * document. Read, delivery, edit and unsend keys appear only when the
 * database reported them.
 */
function conversationStateExtra(
  chat: IMessageChatInfo,
  messages: ParsedIMessage[],
): Record<string, unknown> {
  const spoken = messages.filter((m) => !m.isSystemMessage);
  const selfMessages = spoken.filter((m) => m.isFromMe);
  const incoming = spoken.filter((m) => !m.isFromMe);
  const last = spoken[spoken.length - 1];
  const lastSelf = selfMessages[selfMessages.length - 1];
  const lastIncoming = incoming[incoming.length - 1];
  const readKnown = incoming.some((m) => m.isRead !== undefined);
  const lastRead = incoming.reduce<Date | undefined>(
    (acc, m) => (m.dateRead && (!acc || m.dateRead > acc) ? m.dateRead : acc),
    undefined,
  );
  const edited = spoken.filter((m) => m.dateEdited);
  const retracted = spoken.filter((m) => m.dateRetracted);
  const recent = spoken.slice(-MESSAGE_METADATA_LIMIT);
  return {
    ...(chat.chatGuid ? { chatGuid: chat.chatGuid } : {}),
    direction: selfMessages.length === 0 ? "received" : "sent",
    selfMessageCount: selfMessages.length,
    ...(last ? { lastMessageFromSelf: last.isFromMe } : {}),
    ...(lastSelf ? { lastSelfMessageAt: toIso(lastSelf.date) } : {}),
    ...(lastSelf?.isDelivered !== undefined
      ? { lastSelfMessageDelivered: lastSelf.isDelivered }
      : {}),
    ...(lastSelf?.isRead !== undefined ? { lastSelfMessageRead: lastSelf.isRead } : {}),
    ...(readKnown ? { unreadCount: incoming.filter((m) => m.isRead === false).length } : {}),
    ...(lastRead ? { lastReadAt: toIso(lastRead) } : {}),
    editedMessageCount: edited.length,
    retractedMessageCount: retracted.length,
    ...(last ? { lastMessageGuid: last.guid } : {}),
    ...(lastIncoming ? { lastIncomingMessageGuid: lastIncoming.guid } : {}),
    messageGuids: recent.map((m) => m.guid),
    messages: recent.map((m) => ({
      guid: m.guid,
      fromSelf: m.isFromMe,
      direction: m.isFromMe ? "sent" : "received",
      ...(!m.isFromMe && m.contactId ? { handleId: m.contactId } : {}),
      ...(m.replyToGuid ? { replyToGuid: m.replyToGuid } : {}),
      ...(m.threadOriginatorGuid ? { threadOriginatorGuid: m.threadOriginatorGuid } : {}),
      ...(m.isRead !== undefined ? { isRead: m.isRead } : {}),
      ...(m.isDelivered !== undefined ? { isDelivered: m.isDelivered } : {}),
      ...(m.dateRead ? { dateRead: toIso(m.dateRead) } : {}),
      ...(m.dateEdited ? { dateEdited: toIso(m.dateEdited) } : {}),
      ...(m.dateRetracted ? { dateRetracted: toIso(m.dateRetracted) } : {}),
    })),
  };
}

/**
 * What a photo, video or PDF is called in its attachment document's
 * description; `undefined` for the files that do not become one without text.
 */
export function mediaAttachmentNoun(mimeType: string): string | undefined {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base.startsWith("image/")) return "Photo";
  if (base.startsWith("video/")) return "Video";
  if (base === "application/pdf") return "PDF";
  return undefined;
}

/**
 * The content of an attachment document with no extracted text: one line
 * saying what the file is, who sent it, where and when — "Photo sent by
 * +14155550123 (Maya Reeves) on 2026-03-04 at 08:12". A file the user sent
 * names the conversation it went to, and a file sent to a group names the
 * group, so the line still places the file once it is found on its own.
 *
 * The link to the message is the document's `sourceUrl`, never part of this
 * text: a URL in content becomes a link edge of its own.
 */
export function describeMediaAttachment(
  msg: ParsedIMessage,
  mimeType: string,
  chat: IMessageChatInfo,
): string {
  const noun = mediaAttachmentNoun(mimeType) ?? "Attachment";
  const when = `on ${formatDateKey(msg.date)} at ${formatTime(msg.date)}`;
  if (msg.isFromMe) return `${noun} sent by you to ${buildChatTitle(chat)} ${when}`;
  const sender = formatHandle(msg.sender, msg.senderName);
  return chat.isGroup
    ? `${noun} sent by ${sender} in ${buildChatTitle(chat)} ${when}`
    : `${noun} sent by ${sender} ${when}`;
}

/**
 * The id a day document declares for one of its messages: Messages' guid for
 * it, which every Mac holding the conversation agrees on, behind the chat's
 * identifier. chat.db can link one message to two conversations, each of
 * which renders it, so the guid alone would name two items.
 */
export function imessageItemId(chatIdentifier: string, guid: string): string {
  return `${chatIdentifier}:${guid}`;
}

/** A message someone replied to, for a reply written on another day. */
export interface IMessageReplyTarget {
  date: Date;
  isFromMe: boolean;
}

/**
 * The guid of the message `msg` answers. `thread_originator_guid` is set only
 * on an inline reply and names the message replied to. `reply_to_guid` is not
 * read: Messages fills it on ordinary messages with the message before them.
 */
export function replyTargetGuid(msg: ParsedIMessage): string | undefined {
  const guid = msg.threadOriginatorGuid;
  return guid && guid !== msg.guid ? guid : undefined;
}

/**
 * Where the message `msg` answers lives and who wrote it: on this day, or on
 * another day of the chat that `others` knows. `undefined` for a message that
 * answers nothing, or whose target is not known.
 */
function replyTarget(
  msg: ParsedIMessage,
  date: string,
  chat: IMessageChatInfo,
  sameDay: ReadonlyMap<string, ParsedIMessage>,
  others: ReadonlyMap<string, IMessageReplyTarget> | undefined,
): { id: string; externalId?: string; fromSelf: boolean } | undefined {
  const guid = replyTargetGuid(msg);
  if (!guid) return undefined;
  const id = imessageItemId(chat.chatIdentifier, guid);
  if (id.length > DOCUMENT_ITEM_LIMITS.idChars) return undefined;
  const here = sameDay.get(guid);
  if (here) return { id, fromSelf: here.isFromMe };
  const other = others?.get(guid);
  if (!other) return undefined;
  const day = formatDateKey(other.date);
  // A target dated this day that the day does not render has no item.
  if (day === date) return undefined;
  // A day split into parts is named by its first document: how another day
  // is split is not known from here.
  return { id, externalId: `${chat.chatIdentifier}:${day}`, fromSelf: other.isFromMe };
}

/** Whether a string can stand as a person's name: not a placeholder, a phone number or an address. */
function isDisplayName(value: string | undefined): value is string {
  return (
    !!value &&
    value !== "Unknown" &&
    value.length <= DOCUMENT_ITEM_LIMITS.nameChars &&
    !looksLikePhone(value) &&
    !value.includes("@")
  );
}

/**
 * The other party who wrote a message: the identifiers their participant
 * entry carries, and their contact name. A sender known only by a string
 * that is neither a phone number nor an address is named by it.
 */
function handleAuthor(msg: ParsedIMessage): DocumentItemAuthor | undefined {
  const handle = msg.contactId || msg.sender;
  const identifiers = handle && handle !== "Unknown" ? imessagePersonIdentifiers(handle) : [];
  const author: DocumentItemAuthor = {};
  if (isDisplayName(msg.senderName)) author.name = msg.senderName;
  else if (identifiers.length === 0 && isDisplayName(handle)) author.name = handle;
  if (identifiers.length > 0) author.identifiers = identifiers;
  return author.name || author.identifiers ? author : undefined;
}

/** What a day document declares about one of its messages. */
function messageItemFacts(
  id: string,
  msg: ParsedIMessage,
  selfAuthor: DocumentItemAuthor,
  reply: { id: string; externalId?: string; fromSelf: boolean } | undefined,
): DocumentItemFacts {
  const facts: DocumentItemFacts = { id, at: msg.date.toISOString() };
  if (msg.isSystemMessage) return { ...facts, flags: ["system"] };
  const flags: DocumentItemFlag[] = [];
  if (msg.isFromMe) flags.push("fromSelf");
  if (msg.dateEdited) flags.push("edited");
  if (reply?.fromSelf) flags.push("repliesToSelf");
  const author = msg.isFromMe ? selfAuthor : handleAuthor(msg);
  return {
    ...facts,
    ...(author ? { author } : {}),
    flags,
    ...(reply
      ? {
          parent: { id: reply.id, ...(reply.externalId ? { externalId: reply.externalId } : {}) },
        }
      : {}),
  };
}

/** Messages puts one of these in a message's text where each attachment sits. */
const ATTACHMENT_PLACEHOLDERS = /\uFFFC/g;

/**
 * The text someone wrote in a message. One sent as attachments alone still
 * carries a placeholder per attachment for text, which is nobody's words.
 */
function writtenText(msg: ParsedIMessage): string {
  if (msg.attachments.length === 0) return msg.text;
  return msg.text.replace(ATTACHMENT_PLACEHOLDERS, "").trim() ? msg.text : "";
}

/**
 * Write what a message says after its speaker: its text, then one line per
 * attachment. The message's words are its text; a voice clip sent without
 * text has its first transcript for words. Everything else — file markers, a
 * transcript beside written text — is part of the message, not of its words.
 */
function writeMessageWords(writer: ItemWriter, msg: ParsedIMessage): void {
  const text = writtenText(msg);
  let wordsWritten = text.length > 0;
  let first = true;
  if (text) {
    writer.text(text);
    first = false;
  }
  for (const att of msg.attachments) {
    if (!first) writer.append("\n");
    first = false;
    const { marker, transcript } = renderAttachment(att);
    writer.append(marker);
    if (transcript === undefined) continue;
    if (wordsWritten) writer.append(transcript);
    else writer.transcript(transcript);
    wordsWritten = true;
  }
}

/** A day's title on its first document; later documents say which part they are. */
function partTitle(title: string, part: number): string {
  return part <= 1 ? title : `${title} (part ${part})`;
}

/**
 * Normalize a set of messages for one chat on one day into a DocumentInput.
 * Throws for a day that needs more than one document; a caller that can meet
 * one uses {@link normalizeDayChatParts}.
 */
export function normalizeDayChat(...args: Parameters<typeof normalizeDayChatParts>): DocumentInput {
  const parts = normalizeDayChatParts(...args);
  if (parts.length !== 1) {
    throw new Error(
      `${args[2].chatIdentifier}:${args[0]} renders as ${parts.length} documents, not one`,
    );
  }
  return parts[0];
}

/**
 * Normalize a set of messages for one chat on one day into its documents:
 * one, or several parts for a day past {@link MAX_DAY_PART_CHARS} or with more
 * messages than one document may declare. `replyTargets` holds the messages
 * of other days that this day's replies answer, by guid. Every part carries
 * the day's participants; its counts, state and mentions describe the
 * messages it holds.
 */
export function normalizeDayChatParts(
  date: string,
  messages: ParsedIMessage[],
  chat: IMessageChatInfo,
  providerId: ProviderId,
  sourceId: SourceId,
  transcriptionVocabularyEnabled = false,
  replyTargets?: ReadonlyMap<string, IMessageReplyTarget>,
  maxPartChars: number = MAX_DAY_PART_CHARS,
): DocumentInput[] {
  const chatTitle = buildChatTitle(chat);
  const title = `${chatTitle} — ${date}`;

  // Separate regular messages from tapbacks
  const regularMessages: ParsedIMessage[] = [];
  const tapbacks: ParsedIMessage[] = [];

  for (const msg of messages) {
    if (msg.tapback) {
      tapbacks.push(msg);
    } else {
      regularMessages.push(msg);
    }
  }

  // Sort by date
  regularMessages.sort((a, b) => a.date.getTime() - b.date.getTime());

  // Build a guid→message map for tapback and reply references
  const guidToMsg = new Map<string, ParsedIMessage>();
  for (const msg of regularMessages) {
    guidToMsg.set(msg.guid, msg);
  }

  // Build tapback map: targetGuid → final active reaction labels. iMessage
  // persists removals as their own rows, so apply add/remove records in
  // timestamp order instead of treating every add row as still active.
  const tapbackMap = new Map<string, string[]>();
  tapbacks.sort((a, b) => a.date.getTime() - b.date.getTime() || a.rowId - b.rowId);
  const activeTapbacks = new Map<string, Map<string, string>>();
  for (const tb of tapbacks) {
    if (!tb.tapback) continue;
    const targetGuid = tb.tapback.targetGuid;
    const label = tb.tapback.emoji || tb.tapback.type;
    const reactionKey = `${tb.sender}\u0000${label}`;
    let active = activeTapbacks.get(targetGuid);
    if (!active) {
      active = new Map<string, string>();
      activeTapbacks.set(targetGuid, active);
    }
    if (tb.tapback.action === "remove") {
      active.delete(reactionKey);
    } else {
      active.set(reactionKey, `${speakerLabel(tb)} ${label}`);
    }
  }
  for (const [targetGuid, active] of activeTapbacks) {
    const reactions = Array.from(active.values());
    if (reactions.length > 0) tapbackMap.set(targetGuid, reactions);
  }

  const { accountId } = parseSourceKey(String(sourceId));
  const me: PersonMention = { role: "participant", name: "You", isSelf: true };
  if (accountId.includes("@")) {
    me.emails = [normalizeEmail(accountId)];
  } else if (accountId) {
    const phone = normalizePhone(accountId);
    if (phone) me.phones = [phone];
  }
  const selfAuthor: DocumentItemAuthor = { name: "You", isSelf: true };
  const selfIdentifiers: PersonIdentifier[] = [
    ...(me.emails ?? []).map((value) => ({ kind: "email" as const, value })),
    ...(me.phones ?? []).map((value) => ({ kind: "phone" as const, value })),
  ];
  if (selfIdentifiers.length > 0) selfAuthor.identifiers = selfIdentifiers;

  // Render the body and declare each message as an item of it. `partOf`
  // records the part each message is written into: a block is written after
  // its part's header.
  let writingPart = 1;
  const partOf = new Map<ParsedIMessage, number>();
  const declared = new Set<string>();
  const blocks: ItemizedBlock[] = regularMessages.map((msg) => {
    const time = formatTime(msg.date);
    const reactions = tapbackMap.get(msg.guid);
    const write = (writer: ItemWriter): void => {
      partOf.set(msg, writingPart);
      if (msg.isSystemMessage) {
        writer.append(`**${time}** _${msg.text}_`);
      } else {
        writer.append(`**${time}** ${speakerLabel(msg)}: `);
        writeMessageWords(writer, msg);
      }
      // Reactions follow the message on a line of their own.
      if (reactions) writer.append(`\n  → ${reactions.join(", ")}`);
    };
    // Messages gives every message a guid of its own; one without, or one
    // already seen on this day, is rendered without being declared.
    const id = imessageItemId(chat.chatIdentifier, msg.guid);
    const declarable =
      msg.guid.length > 0 && id.length <= DOCUMENT_ITEM_LIMITS.idChars && !declared.has(id);
    if (!declarable) return { write };
    declared.add(id);
    return {
      facts: messageItemFacts(
        id,
        msg,
        selfAuthor,
        replyTarget(msg, date, chat, guidToMsg, replyTargets),
      ),
      write,
    };
  });
  const group = chat.isGroup && chat.displayName ? `\n**Group:** ${chat.displayName}\n` : "";
  const rendered = renderItemizedParts({
    externalId: `${chat.chatIdentifier}:${date}`,
    maxChars: maxPartChars,
    separator: "\n",
    header: (part) => {
      writingPart = part;
      return `# ${partTitle(title, part)}\n${group}${blocks.length > 0 ? "\n" : ""}`;
    },
    blocks,
  });
  // A reply to a message of the same day in another part names that part.
  if (rendered.length > 1) {
    const holder = new Map<string, string>();
    for (const part of rendered) {
      for (const item of part.items.items) holder.set(item.id, part.externalId);
    }
    for (const part of rendered) {
      for (const item of part.items.items) {
        if (!item.parent || item.parent.externalId !== undefined) continue;
        const at = holder.get(item.parent.id);
        if (at !== undefined && at !== part.externalId) item.parent.externalId = at;
      }
    }
  }

  // Collect unique participants
  const participants = new Set<string>();
  for (const handle of chat.participantHandles ?? []) {
    participants.add(handle);
  }
  for (const msg of messages) {
    participants.add(msg.sender);
  }

  // Build people mentions from participants
  const people: PersonMention[] = [];
  const seenIds = new Set<string>();

  // Always add self as participant
  people.push(me);
  seenIds.add("You");
  if (me.emails?.[0]) seenIds.add(me.emails[0]);
  if (me.phones?.[0]) seenIds.add(me.phones[0]);

  const addHandleParticipant = (id: string, name?: string): void => {
    if (!id || seenIds.has(id)) return;
    const person: PersonMention = {
      role: "participant",
      name:
        name && name !== id && name !== "Unknown" && !looksLikePhone(name) && !name.includes("@")
          ? name
          : undefined,
    };
    if (id.includes("@")) {
      const email = imessagePersonIdentifiers(id)[0].value;
      if (seenIds.has(email)) return;
      person.emails = [email];
      seenIds.add(email);
    } else {
      const normalized = imessagePersonIdentifiers(id)[0]?.value;
      if (normalized) {
        if (seenIds.has(normalized)) return;
        person.phones = [normalized];
        seenIds.add(normalized);
      } else if (!person.name && id !== "Unknown" && !looksLikePhone(id) && !id.includes("@")) {
        person.name = id;
      }
    }
    if (!person.name && !person.emails?.length && !person.phones?.length) return;
    seenIds.add(id);
    people.push(person);
  };

  // For 1:1 chats, always add the other party from the chat identifier
  if (!chat.isGroup && chat.chatIdentifier) {
    addHandleParticipant(
      chat.chatIdentifier,
      chat.handleNames?.[chat.chatIdentifier] ?? chat.displayName ?? undefined,
    );
  }

  // For groups, add the full roster from chat_handle_join, including people
  // who were silent on this particular day.
  if (chat.isGroup) {
    for (const id of chat.participantHandles ?? []) {
      addHandleParticipant(id, chat.handleNames?.[id]);
    }
  }

  // Add remaining participants from messages
  for (const msg of messages) {
    if (msg.isFromMe) continue;

    const id = msg.contactId || msg.sender;
    if (!id || seenIds.has(id)) continue;

    // sender === id when iMessage couldn't resolve the handle to a
    // contact name — `sender` is then just the phone (or email) string.
    // Storing that as `PersonMention.name` leaks phone-shaped strings
    // into `person_aliases` typed as `name`, which breaks cross-source
    // phone matching (closes apple-imessage-phone-stored-as-name-alias).
    let name: string | undefined;
    if (msg.senderName) {
      name = msg.senderName;
    } else if (msg.sender !== id) {
      name = msg.sender;
    } else if (
      msg.sender &&
      msg.sender !== "Unknown" &&
      !looksLikePhone(msg.sender) &&
      !msg.sender.includes("@")
    ) {
      name = msg.sender;
    }

    if (msg.contactId) {
      addHandleParticipant(msg.contactId, name);
    } else {
      addHandleParticipant(id, name);
    }
  }

  return rendered.map((part) => {
    const partNumber = part.continuation?.part ?? 1;
    const partMessages = regularMessages.filter((msg) => partOf.get(msg) === partNumber);
    const { content } = part;

    // Extract mentioned emails/phones from content text. Drop any mention
    // whose identifier already appears on a participant entry — the
    // participant is canonical, and emitting both produces duplicate UI
    // rows (and duplicate `document_people` rows) for the same person.
    const partPeople = [...people];
    const participantEmails = new Set(people.flatMap((p) => p.emails ?? []));
    for (const email of extractEmailsFromText(content)) {
      if (participantEmails.has(email)) continue;
      partPeople.push({ role: "mentioned", emails: [email] });
      participantEmails.add(email);
    }
    const participantPhones = new Set(people.flatMap((p) => p.phones ?? []));
    for (const phone of extractPhonesFromText(content)) {
      if (participantPhones.has(phone)) continue;
      partPeople.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
      participantPhones.add(phone);
    }

    // The gateway refuses a declaration with one unsound item whole, so a
    // part whose declaration does not check out goes without one, and says so.
    const problem = documentItemsProblem(content, part.items);
    if (problem) log.warn(`Not declaring the items of ${part.externalId}: ${problem}`);

    return {
      providerId,
      sourceId: sourceId,
      externalId: part.externalId,
      title: partTitle(title, partNumber),
      content,
      contentHash: computeContentHash(content),
      ...(problem ? {} : { items: part.items }),
      ...(part.continuation ? { continuation: part.continuation } : {}),
      metadata: {
        ...(transcriptionVocabularyEnabled
          ? {
              selfAuthoredText: boundedSelfAuthoredText(
                partMessages.flatMap((msg) => {
                  if (!msg.isFromMe || msg.isSystemMessage) return [];
                  // Attachment ASR remains searchable, but only original written body
                  // can provide independent vocabulary evidence.
                  const text = writtenText(msg);
                  return text
                    ? [
                        {
                          text,
                          recordedAt: msg.date.toISOString(),
                          origin: "written" as const,
                        },
                      ]
                    : [];
                }),
              ),
            }
          : {}),
        sourceUrl: buildIMessageSourceUrl(partMessages[0]?.guid),
        documentType: "conversation",
        tags: [chat.service],
        people: partPeople.length > 0 ? partPeople : undefined,
        extra: {
          chatIdentifier: chat.chatIdentifier,
          conversationId: chat.chatIdentifier,
          chatName: chat.displayName ?? undefined,
          isGroup: chat.isGroup,
          messageCount: partMessages.length,
          service: chat.service,
          participants: Array.from(participants),
          participantHandles: chat.participantHandles ?? undefined,
          date,
          ...conversationStateExtra(chat, partMessages),
        },
      },
      sourceCreatedAt: new Date(`${date}T00:00:00.000Z`).toISOString(),
      sourceUpdatedAt:
        partMessages.length > 0
          ? partMessages[partMessages.length - 1].date.toISOString()
          : new Date(`${date}T00:00:00.000Z`).toISOString(),
    };
  });
}

/**
 * Get a human-readable label for an attachment MIME type.
 */
function getAttachmentLabel(mimeType: string | null): string {
  if (!mimeType) return "Attachment";
  if (mimeType.startsWith("image/")) return "Image";
  if (mimeType.startsWith("video/")) return "Video";
  if (mimeType.startsWith("audio/")) return "Audio";
  if (mimeType === "application/pdf") return "PDF";
  return "Attachment";
}

/** Format a duration in seconds as `M:SS`. */
function formatDuration(durationSec: number): string {
  const total = Math.max(0, Math.round(durationSec));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Render one attachment as an inline conversation marker, with a voice
 * clip's spoken text apart from the marker that introduces it.
 *
 * Audio is special-cased so a transcribed voice clip weaves its spoken text
 * into the conversation, making it searchable. A transcript with a known
 * duration renders `[Audio, M:SS]: <transcript>`; without a duration,
 * `[Audio]: <transcript>`. A clip without spoken text says why in its
 * placeholder — `[Audio: filename — awaiting transcription]`, or
 * `[Audio, M:SS — no speech detected]` for one that was transcribed and
 * silent — when the source's transcription pass recorded a reason; with no
 * transcriber wired at all it keeps the plain `[Audio: filename]`. Non-audio
 * attachments render `[<Label>: filename]`.
 */
function renderAttachment(att: IMessageAttachmentInfo): {
  marker: string;
  transcript?: string;
} {
  const isAudio = att.mimeType?.startsWith("audio/") ?? false;
  if (isAudio && att.transcript) {
    return { marker: `[${audioLabel(att)}]: `, transcript: att.transcript };
  }
  if (isAudio && att.transcription) {
    const head = att.transcript === "" ? audioLabel(att) : `Audio: ${att.filename}`;
    return { marker: `[${head} — ${transcriptionPlaceholderNote(att.transcription)}]` };
  }
  const label = getAttachmentLabel(att.mimeType);
  return { marker: `[${label}: ${att.filename}]` };
}

function audioLabel(att: IMessageAttachmentInfo): string {
  return att.durationSec !== undefined ? `Audio, ${formatDuration(att.durationSec)}` : "Audio";
}
