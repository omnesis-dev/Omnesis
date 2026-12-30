// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  sha256Hex,
  getPerson,
  personMention,
  resolvePerson,
  loadActiveUniverse,
  loadSourceFixtureJson,
} from "@omnesis/providers-synth-common";
import {
  buildAttachmentDocuments,
  formatAttachmentMarkers,
  type AttachmentInfo,
} from "@omnesis/core";
import {
  DOCUMENT_ITEM_LIMITS,
  ItemizedText,
  type DocumentInput,
  type DocumentItemAuthor,
  type DocumentItemFacts,
  type DocumentItemFlag,
  type PersonIdentifier,
  type PersonMention,
  type ProviderId,
  type SourceId,
} from "@omnesis/types";

interface ChatMessage {
  from: string;
  at: string;
  /** The sender's words: the text, a media caption, or a voice note's transcript. */
  text: string;
  /**
   * The message's id within its chat. A message without one takes an id from
   * its day entry and its position there, so it cannot be the target of a
   * `replyTo`.
   */
  id?: string;
  /** The `id` of the message this one answers, in the same chat on any day. */
  replyTo?: string;
  /** The words were changed after the message was sent. */
  edited?: boolean;
  /** The text addresses the account's owner by a platform mention. */
  mentionsSelf?: boolean;
  /** Deleted for everyone: the day does not render it and a reply to it names no parent. */
  deleted?: boolean;
  /**
   * A line the platform wrote (someone joined, a call was missed); `text` is
   * that line and `from` is not read.
   */
  system?: boolean;
  /** What the message carries besides words. */
  media?:
    | { kind: "image"; filename: string }
    | { kind: "voice"; seconds: number }
    | { kind: "document"; filename: string };
}

interface ChatAttachment {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  extractedText: string;
}

interface DailyChatEntry {
  externalId: string;
  chatId: string;
  chatTitle: string;
  date: string;
  counterparty: string;
  /** Cast references of every participant, including self when present. */
  participants?: string[];
  messages: ChatMessage[];
  attachments?: ChatAttachment[];
}

let cached: DailyChatEntry[] | null = null;

export function loadChats(): DailyChatEntry[] {
  if (cached) return cached;
  cached = loadSourceFixtureJson<DailyChatEntry[]>(
    loadActiveUniverse(),
    "whatsapp-messages",
    "messages.json",
  );
  return cached;
}

/** The id a message's item carries: fixture ids are unique within one chat only. */
function itemId(e: DailyChatEntry, m: ChatMessage, index: number): string {
  return `${e.chatId}:${m.id ?? `${e.externalId}#${index + 1}`}`;
}

interface LocatedMessage {
  entry: DailyChatEntry;
  message: ChatMessage;
}

const chatIndexes = new WeakMap<readonly DailyChatEntry[], Map<string, LocatedMessage>>();

/** Every message that declares an `id`, by its item id, with the day entry that holds it. */
function chatIndex(entries: readonly DailyChatEntry[]): Map<string, LocatedMessage> {
  let index = chatIndexes.get(entries);
  if (!index) {
    index = new Map();
    for (const entry of entries) {
      for (const message of entry.messages) {
        if (message.id !== undefined)
          index.set(`${entry.chatId}:${message.id}`, { entry, message });
      }
    }
    chatIndexes.set(entries, index);
  }
  return index;
}

/** The name a day's body shows for a message's sender. */
function speakerIn(entry: DailyChatEntry, m: ChatMessage): string {
  return m.from === "self" ? "You" : entry.participants ? getPerson(m.from).name : entry.chatTitle;
}

/** The media placeholder the body shows before a message's words. */
function mediaPrefix(media: NonNullable<ChatMessage["media"]>): string {
  if (media.kind === "image") return `[Image: ${media.filename}]`;
  if (media.kind === "document") return `[Document: ${media.filename}]`;
  const clock = `${Math.floor(media.seconds / 60)}:${String(media.seconds % 60).padStart(2, "0")}`;
  return `[Voice note, ${clock}]:`;
}

/**
 * Map one day of one chat to its documents. `entries` is the whole fixture the
 * day belongs to: a reply looks its parent up there, since the parent may sit
 * in another day.
 */
export function mapChat(
  e: DailyChatEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
  entries: readonly DailyChatEntry[] = [e],
): DocumentInput | DocumentInput[] {
  const speakerOf = (m: ChatMessage): string => speakerIn(e, m);
  // The identifiers the day's `people` entry for the sender carries. Without a
  // declared roster the chat is one-to-one and every incoming message is the
  // counterparty's.
  const authorOf = (m: ChatMessage): DocumentItemAuthor => {
    const person = resolvePerson(m.from === "self" || e.participants ? m.from : e.counterparty);
    const identifiers: PersonIdentifier[] = [
      ...person.emails.map((value) => ({ kind: "email" as const, value })),
      ...person.phones.map((value) => ({ kind: "phone" as const, value })),
      ...person.lids.map((value) => ({ kind: "lid" as const, value })),
    ].slice(0, DOCUMENT_ITEM_LIMITS.identifiers);
    return {
      name: speakerOf(m),
      ...(identifiers.length > 0 ? { identifiers } : {}),
      ...(m.from === "self" ? { isSelf: true } : {}),
    };
  };
  const located = chatIndex(entries);
  const shown = e.messages.flatMap((m, index) => (m.deleted ? [] : [{ m, index }]));

  const out = new ItemizedText();
  out.append(`# ${e.chatTitle} — ${e.date}\n`);
  for (const { m, index } of shown) {
    out.append("\n");
    const time = `[${m.at.slice(11, 16)}]`;
    const facts: DocumentItemFacts = { id: itemId(e, m, index), at: m.at };
    if (m.system) {
      out.item({ ...facts, flags: ["system"], fingerprintOf: m.text }, (w) =>
        w.append(`${time} _${m.text}_`),
      );
      continue;
    }
    const flags: DocumentItemFlag[] = [];
    if (m.from === "self") flags.push("fromSelf");
    if (m.mentionsSelf) flags.push("mentionsSelf");
    let quoteLine = "";
    if (m.replyTo !== undefined) {
      const parentId = `${e.chatId}:${m.replyTo}`;
      const parent = located.get(parentId);
      if (!parent) {
        throw new Error(`${e.externalId}: message replies to unknown id ${m.replyTo}`);
      }
      if (parent.message === m) {
        throw new Error(`${e.externalId}: message ${m.replyTo} replies to itself`);
      }
      const parentSpeaker = speakerIn(parent.entry, parent.message);
      quoteLine = `> _${parentSpeaker}: ${parent.message.text.split("\n")[0]}_\n`;
      if (!parent.message.deleted) {
        facts.parent =
          parent.entry === e
            ? { id: parentId }
            : { id: parentId, externalId: parent.entry.externalId };
      }
      if (parent.message.from === "self") flags.push("repliesToSelf");
    }
    if (m.edited) flags.push("edited");
    out.item({ ...facts, author: authorOf(m), ...(flags.length > 0 ? { flags } : {}) }, (w) => {
      w.append(`${quoteLine}${time} ${speakerOf(m)}: `);
      if (m.media) w.append(mediaPrefix(m.media));
      if (m.media && m.text) w.append(" ");
      if (m.media?.kind === "voice") w.transcript(m.text);
      else w.text(m.text);
    });
  }
  const participantRefs = e.participants
    ? ["self", ...e.participants, ...shown.flatMap(({ m }) => (m.system ? [] : [m.from]))]
    : ["self", e.counterparty];
  const seenPeople = new Set<string>();
  const people: PersonMention[] = participantRefs.flatMap((ref) => {
    const person = getPerson(ref);
    if (seenPeople.has(person.id)) return [];
    seenPeople.add(person.id);
    return [personMention(ref, "participant")];
  });
  const firstAt = shown[0]?.m.at ?? `${e.date}T00:00:00Z`;
  const lastAt = shown[shown.length - 1]?.m.at ?? firstAt;

  const attachments = e.attachments ?? [];
  const attachmentInfos: AttachmentInfo[] = attachments.map((a) => ({
    filename: a.filename,
    mimeType: a.mimeType,
    size: a.sizeBytes,
    extracted: true,
  }));
  if (attachmentInfos.length > 0) {
    out.append(formatAttachmentMarkers(attachmentInfos));
  }
  const { content, items } = out.finish();

  const parentDoc: DocumentInput = {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: `${e.chatTitle} — ${e.date}`,
    content,
    contentHash: sha256Hex(`${e.externalId}:${content}`),
    items,
    metadata: {
      documentType: "conversation",
      people,
      extra: {
        chatId: e.chatId,
        // The path the real source declares for the chat a day belongs to.
        chatJid: e.chatId,
        date: e.date,
        messageCount: shown.length,
        ...(attachmentInfos.length > 0 ? { attachments: attachmentInfos } : {}),
      },
    },
    sourceCreatedAt: firstAt,
    sourceUpdatedAt: lastAt,
  };

  if (attachments.length === 0) return parentDoc;

  const attachmentDocs = attachments.flatMap((att) =>
    buildAttachmentDocuments(
      parentDoc,
      att.filename,
      { text: att.extractedText, truncated: false },
      {
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
      },
    ),
  );
  return [parentDoc, ...attachmentDocs];
}
