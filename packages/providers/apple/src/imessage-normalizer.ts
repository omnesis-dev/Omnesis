// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { boundedSelfAuthoredText } from "@omnesis/types";

import {
  computeContentHash,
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
} from "@omnesis/types";
import type { ParsedIMessage, IMessageChatInfo, IMessageAttachmentInfo } from "./imessage-types.js";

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
 * Normalize a set of messages for one chat on one day into a DocumentInput.
 */
export function normalizeDayChat(
  date: string,
  messages: ParsedIMessage[],
  chat: IMessageChatInfo,
  providerId: ProviderId,
  sourceId: SourceId,
  transcriptionVocabularyEnabled = false,
): DocumentInput {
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

  // Render message lines
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push("");

  if (chat.isGroup && chat.displayName) {
    lines.push(`**Group:** ${chat.displayName}`);
    lines.push("");
  }

  // Build a guid→message map for tapback references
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

  for (const msg of regularMessages) {
    const time = formatTime(msg.date);
    let line: string;

    if (msg.isSystemMessage) {
      line = `**${time}** _${msg.text}_`;
    } else {
      const parts: string[] = [];

      if (msg.text) {
        parts.push(msg.text);
      }

      for (const att of msg.attachments) {
        parts.push(renderAttachment(att));
      }

      const content = parts.join("\n");
      line = `**${time}** ${speakerLabel(msg)}: ${content}`;
    }

    lines.push(line);

    // Append tapback reactions inline
    const reactions = tapbackMap.get(msg.guid);
    if (reactions) {
      lines.push(`  → ${reactions.join(", ")}`);
    }
  }

  const content = lines.join("\n");

  // Collect unique participants
  const participants = new Set<string>();
  for (const handle of chat.participantHandles ?? []) {
    participants.add(handle);
  }
  for (const msg of messages) {
    participants.add(msg.sender);
  }

  const messageCount = regularMessages.length;

  // Build people mentions from participants
  const people: PersonMention[] = [];
  const seenIds = new Set<string>();

  // Always add self as participant
  const { accountId } = parseSourceKey(String(sourceId));
  const me: PersonMention = { role: "participant", name: "You", isSelf: true };
  if (accountId.includes("@")) {
    me.emails = [normalizeEmail(accountId)];
  } else if (accountId) {
    const phone = normalizePhone(accountId);
    if (phone) me.phones = [phone];
  }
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

  // Extract mentioned emails/phones from content text. Drop any mention
  // whose identifier already appears on a participant entry — the
  // participant is canonical, and emitting both produces duplicate UI
  // rows (and duplicate `document_people` rows) for the same person.
  const mentionedEmails = extractEmailsFromText(content);
  const mentionedPhones = extractPhonesFromText(content);

  const participantEmails = new Set(people.flatMap((p) => p.emails ?? []));
  for (const email of mentionedEmails) {
    if (participantEmails.has(email)) continue;
    people.push({ role: "mentioned", emails: [email] });
    participantEmails.add(email);
  }

  const participantPhones = new Set(people.flatMap((p) => p.phones ?? []));
  for (const phone of mentionedPhones) {
    if (participantPhones.has(phone)) continue;
    people.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
    participantPhones.add(phone);
  }

  return {
    providerId,
    sourceId: sourceId,
    externalId: `${chat.chatIdentifier}:${date}`,
    title,
    content,
    contentHash: computeContentHash(content),
    metadata: {
      ...(transcriptionVocabularyEnabled
        ? {
            selfAuthoredText: boundedSelfAuthoredText(
              regularMessages.flatMap((msg) => {
                if (!msg.isFromMe || msg.isSystemMessage) return [];
                // Attachment ASR remains searchable, but only original written body
                // can provide independent vocabulary evidence.
                return msg.text
                  ? [
                      {
                        text: msg.text,
                        recordedAt: msg.date.toISOString(),
                        origin: "written" as const,
                      },
                    ]
                  : [];
              }),
            ),
          }
        : {}),
      sourceUrl: buildIMessageSourceUrl(regularMessages[0]?.guid),
      documentType: "conversation",
      tags: [chat.service],
      people: people.length > 0 ? people : undefined,
      extra: {
        chatIdentifier: chat.chatIdentifier,
        conversationId: chat.chatIdentifier,
        chatName: chat.displayName ?? undefined,
        isGroup: chat.isGroup,
        messageCount,
        service: chat.service,
        participants: Array.from(participants),
        participantHandles: chat.participantHandles ?? undefined,
        date,
        ...conversationStateExtra(chat, regularMessages),
      },
    },
    sourceCreatedAt: new Date(`${date}T00:00:00.000Z`).toISOString(),
    sourceUpdatedAt:
      regularMessages.length > 0
        ? regularMessages[regularMessages.length - 1].date.toISOString()
        : new Date(`${date}T00:00:00.000Z`).toISOString(),
  };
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
 * Render one attachment as an inline conversation marker.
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
function renderAttachment(att: IMessageAttachmentInfo): string {
  const isAudio = att.mimeType?.startsWith("audio/") ?? false;
  if (isAudio && att.transcript) {
    return `[${audioLabel(att)}]: ${att.transcript}`;
  }
  if (isAudio && att.transcription) {
    const head = att.transcript === "" ? audioLabel(att) : `Audio: ${att.filename}`;
    return `[${head} — ${transcriptionPlaceholderNote(att.transcription)}]`;
  }
  const label = getAttachmentLabel(att.mimeType);
  return `[${label}: ${att.filename}]`;
}

function audioLabel(att: IMessageAttachmentInfo): string {
  return att.durationSec !== undefined ? `Audio, ${formatDuration(att.durationSec)}` : "Audio";
}
