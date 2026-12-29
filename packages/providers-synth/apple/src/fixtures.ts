// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  sha256Hex,
  personMention,
  getPerson,
  resolvePerson,
  loadActiveUniverse,
  loadSourceFixtureJson,
} from "@omnesis/providers-synth-common";
import {
  buildMediaAttachmentDocument,
  deriveAttachmentStableId,
  formatAttachmentMarkers,
  type AttachmentInfo,
} from "@omnesis/core";
import { DOCUMENT_ITEM_LIMITS, ItemizedText, parseSourceId } from "@omnesis/types";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemWriter,
  PersonIdentifier,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";

/** The identifiers a cast member's participant entry carries, as an item's author names them. */
function castIdentifiers(ref: string): PersonIdentifier[] {
  const person = personMention(ref, "participant");
  return [
    ...person.emails.map((value) => ({ kind: "email" as const, value })),
    ...person.phones.map((value) => ({ kind: "phone" as const, value })),
  ].slice(0, DOCUMENT_ITEM_LIMITS.identifiers);
}

/** A cast member as the author of an item, under the name the body shows. */
function castAuthor(ref: string, name: string | undefined, isSelf: boolean): DocumentItemAuthor {
  const identifiers = castIdentifiers(ref);
  return {
    ...(name ? { name } : {}),
    ...(identifiers.length > 0 ? { identifiers } : {}),
    ...(isSelf ? { isSelf: true } : {}),
  };
}

/** A writer for text that belongs to the body and to no item. */
function outsideItems(out: ItemizedText): ItemWriter {
  const writer: ItemWriter = {
    append: (text) => {
      out.append(text);
      return writer;
    },
    text: (text) => {
      out.append(text);
      return writer;
    },
  };
  return writer;
}

// ── Notes ──────────────────────────────────────────────────────────

interface NoteEntry {
  externalId: string;
  title: string;
  body: string;
  folder: string;
  createdAt: string;
  modifiedAt: string;
}
let notesCache: NoteEntry[] | null = null;
export function loadNotes(): NoteEntry[] {
  if (notesCache) return notesCache;
  notesCache = loadSourceFixtureJson<NoteEntry[]>(
    loadActiveUniverse(),
    "apple-notes",
    "notes.json",
  );
  return notesCache;
}
export function mapNote(
  e: NoteEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: e.title,
    content: e.body,
    contentHash: sha256Hex(`${e.externalId}:${e.body}:${e.modifiedAt}`),
    metadata: {
      documentType: "note",
      people: [personMention("self", "author")],
      extra: { folder: e.folder },
    },
    sourceCreatedAt: e.createdAt,
    sourceUpdatedAt: e.modifiedAt,
  };
}

// ── Reminders ───────────────────────────────────────────────────────

interface ReminderEntry {
  externalId: string;
  title: string;
  list: string;
  dueAt: string | null;
  completed: boolean;
  createdAt: string;
}
let remindersCache: ReminderEntry[] | null = null;
export function loadReminders(): ReminderEntry[] {
  if (remindersCache) return remindersCache;
  remindersCache = loadSourceFixtureJson<ReminderEntry[]>(
    loadActiveUniverse(),
    "apple-reminders",
    "reminders.json",
  );
  return remindersCache;
}
export function mapReminder(
  e: ReminderEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  const content = `${e.title}\n\nList: ${e.list}` + (e.dueAt ? `\nDue: ${e.dueAt}` : "");
  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: e.title,
    content,
    contentHash: sha256Hex(`${e.externalId}:${e.title}:${e.dueAt}:${e.completed}`),
    metadata: {
      documentType: "reminder",
      dueAt: e.dueAt ?? undefined,
      status: e.completed ? "completed" : "open",
      people: [personMention("self", "author")],
      extra: {
        list: e.list,
        completed: e.completed,
        dueAt: e.dueAt,
      },
    },
    sourceCreatedAt: e.createdAt,
    sourceUpdatedAt: e.createdAt,
  };
}

// ── iMessage ────────────────────────────────────────────────────────

interface ChatAttachment {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /**
   * A universe-relative JPEG standing in for the thumbnail the real source
   * makes of this file; offered as the child document's preview.
   */
  previewAssetPath?: string;
}
interface ChatMessage {
  from: string;
  /**
   * The message's guid: its attachments link to it and its item is named by
   * it. A message without one is named from its sender and time.
   */
  guid?: string;
  at: string;
  text: string;
  attachments?: ChatAttachment[];
  /** The guid of the message this one answers, on this day or another day of the chat. */
  replyTo?: string;
  /** When the sender rewrote the message; `text` is what it says since. */
  editedAt?: string;
  /** The sender unsent the message: it keeps its line and loses its text. */
  retracted?: boolean;
  /** Reactions to the message, shown on the line after it. */
  tapbacks?: Array<{ from: string; reaction: string }>;
  /** A voice clip sent with the message, already transcribed. */
  audio?: { transcript: string; durationSeconds?: number };
  /** A line Messages wrote itself, such as a renamed conversation. */
  system?: boolean;
}

/** A child document's preview, as a fixture declares it. */
export interface ChatPreviewAsset {
  externalId: string;
  filename: string;
  assetPath: string;
  capturedAt: string;
}

/** The deep link the real source gives a message (see its normalizer). */
function messageUrl(guid: string | undefined): string | undefined {
  return guid ? `messages://open?message-guid=${encodeURIComponent(guid)}` : undefined;
}
export interface DailyChatEntry {
  externalId: string;
  chatId: string;
  chatTitle: string;
  date: string;
  counterparty: string;
  /** Cast references of every participant, including self when present. */
  participants?: string[];
  messages: ChatMessage[];
}
let chatsCache: DailyChatEntry[] | null = null;
export function loadChats(): DailyChatEntry[] {
  if (chatsCache) return chatsCache;
  chatsCache = loadSourceFixtureJson<DailyChatEntry[]>(
    loadActiveUniverse(),
    "apple-imessage",
    "messages.json",
  );
  return chatsCache;
}
/** The guid a chat message's item is named by: its own, or one made from its sender and time. */
function chatMessageGuids(e: DailyChatEntry): string[] {
  const seen = new Map<string, number>();
  return e.messages.map((message) => {
    if (message.guid) return message.guid;
    const key = `${e.externalId}:${message.at}:${message.from}`;
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    return `synth-${sha256Hex(`${key}:${nth}`).slice(0, 24)}`;
  });
}

/**
 * The message a reply answers: in the day itself, or in another day of the
 * same chat in the active universe. `undefined` when no fixture holds it.
 */
function findReplyTarget(
  e: DailyChatEntry,
  guid: string,
): { externalId?: string; fromSelf: boolean } | undefined {
  const here = e.messages.find((message) => message.guid === guid);
  if (here) return { fromSelf: here.from === "self" };
  for (const other of loadChats()) {
    if (other.chatId !== e.chatId || other.externalId === e.externalId) continue;
    const target = other.messages.find((message) => message.guid === guid);
    if (target) return { externalId: other.externalId, fromSelf: target.from === "self" };
  }
  return undefined;
}

function formatClipDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function mapChat(
  e: DailyChatEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput[] {
  const speakerOf = (from: string): string =>
    from === "self" ? "You" : e.participants ? getPerson(from).name : e.chatTitle;
  const guids = chatMessageGuids(e);
  const out = new ItemizedText();
  const outside = outsideItems(out);
  const declared = new Set<string>();
  out.append(`# ${e.chatTitle} — ${e.date}\n\n`);
  e.messages.forEach((m, index) => {
    if (index > 0) out.append("\n");
    const time = m.at.slice(11, 16);
    const text = m.retracted ? "" : m.text;
    const write = (writer: ItemWriter): void => {
      if (m.system) {
        writer.append(`[${time}] _${text}_`);
      } else {
        writer.append(`[${time}] ${speakerOf(m.from)}: `);
        if (text) writer.text(text);
        if (m.audio) {
          const label =
            m.audio.durationSeconds === undefined
              ? "Audio"
              : `Audio, ${formatClipDuration(m.audio.durationSeconds)}`;
          writer.append(`${text ? "\n" : ""}[${label}]: `);
          // A clip sent without text has its transcript for words.
          if (text) writer.append(m.audio.transcript);
          else writer.text(m.audio.transcript);
        }
      }
      if (m.tapbacks?.length) {
        const reactions = m.tapbacks.map((t) => `${speakerOf(t.from)} ${t.reaction}`);
        writer.append(`\n  → ${reactions.join(", ")}`);
      }
    };
    const id = `${e.chatId}:${guids[index]}`;
    if (declared.has(id) || id.length > DOCUMENT_ITEM_LIMITS.idChars) {
      write(outside);
      return;
    }
    declared.add(id);
    const facts: DocumentItemFacts = { id, at: m.at };
    if (m.system) {
      out.item({ ...facts, flags: ["system"] }, write);
      return;
    }
    const fromSelf = m.from === "self";
    const reply = m.replyTo && m.replyTo !== m.guid ? findReplyTarget(e, m.replyTo) : undefined;
    const flags: DocumentItemFlag[] = [];
    if (fromSelf) flags.push("fromSelf");
    if (m.editedAt) flags.push("edited");
    if (reply?.fromSelf) flags.push("repliesToSelf");
    out.item(
      {
        ...facts,
        author: castAuthor(m.from, speakerOf(m.from), fromSelf),
        flags,
        ...(reply && m.replyTo
          ? {
              parent: {
                id: `${e.chatId}:${m.replyTo}`,
                ...(reply.externalId ? { externalId: reply.externalId } : {}),
              },
            }
          : {}),
      },
      write,
    );
  });
  const { content, items } = out.finish();
  const participantRefs = e.participants
    ? ["self", ...e.participants, ...e.messages.map((message) => message.from)]
    : ["self", e.counterparty];
  const seenPeople = new Set<string>();
  const people: PersonMention[] = participantRefs.flatMap((ref) => {
    const person = getPerson(ref);
    if (seenPeople.has(person.id)) return [];
    seenPeople.add(person.id);
    return [personMention(ref, "participant")];
  });
  const firstAt = e.messages[0]?.at ?? `${e.date}T00:00:00Z`;
  const lastAt = e.messages[e.messages.length - 1]?.at ?? firstAt;
  const dayDocument: DocumentInput = {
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
        chatIdentifier: e.chatId,
        date: e.date,
        messageCount: e.messages.length,
      },
    },
    sourceCreatedAt: firstAt,
    sourceUpdatedAt: lastAt,
  };
  // As the real source does for a file it has no text for: a child of its
  // own whose content says what it is, who sent it and when, linked to the
  // message that carried it, and a marker on the day naming the child.
  const infos: AttachmentInfo[] = [];
  const attachmentDocuments = e.messages.flatMap((message) =>
    (message.attachments ?? []).map((attachment): DocumentInput => {
      const sender = message.from === "self" ? "you" : getPerson(message.from).name;
      const noun =
        attachment.mimeType === "application/pdf"
          ? "PDF"
          : attachment.mimeType.startsWith("video/")
            ? "Video"
            : attachment.mimeType.startsWith("image/")
              ? "Photo"
              : "Attachment";
      infos.push({
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        size: attachment.sizeBytes,
        extracted: false,
        // The real source reads no text from a photo or video; it is not on
        // the extraction allow-list.
        reason: "type-excluded",
        attachmentId: deriveAttachmentStableId(
          attachment.filename,
          attachment.sizeBytes,
          attachment.mimeType,
          0,
        ),
      });
      const sourceUrl = messageUrl(message.guid);
      return buildMediaAttachmentDocument(dayDocument, attachment.filename, {
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        occurredAt: message.at,
        ...(sourceUrl ? { sourceUrl } : {}),
        description: `${noun} sent by ${sender} on ${message.at.slice(0, 10)} at ${message.at.slice(11, 16)}`,
        keepRoles: true,
      });
    }),
  );
  if (infos.length > 0) {
    dayDocument.content += formatAttachmentMarkers(infos);
    dayDocument.contentHash = sha256Hex(`${e.externalId}:${dayDocument.content}`);
    dayDocument.metadata.extra = { ...dayDocument.metadata.extra, attachments: infos };
  }
  return [dayDocument, ...attachmentDocuments];
}

/** The preview each attachment of a chat day declares, keyed by its child's externalId. */
export function chatPreviewAssets(e: DailyChatEntry): ChatPreviewAsset[] {
  return e.messages.flatMap((message) =>
    (message.attachments ?? []).flatMap((attachment) =>
      attachment.previewAssetPath
        ? [
            {
              externalId: `${e.externalId}/att/${deriveAttachmentStableId(
                attachment.filename,
                attachment.sizeBytes,
                attachment.mimeType,
                0,
              )}`,
              filename: attachment.filename,
              assetPath: attachment.previewAssetPath,
              capturedAt: message.at,
            },
          ]
        : [],
    ),
  );
}

// ── Contacts ────────────────────────────────────────────────────────

interface ContactEntry {
  externalId: string;
  personRef: string;
  givenName: string;
  familyName: string | null;
  company: string | null;
  title: string | null;
  createdAt: string;
  modifiedAt: string;
}
let contactsCache: ContactEntry[] | null = null;
export function loadContacts(): ContactEntry[] {
  if (contactsCache) return contactsCache;
  contactsCache = loadSourceFixtureJson<ContactEntry[]>(
    loadActiveUniverse(),
    "apple-contacts",
    "contacts.json",
  );
  return contactsCache;
}
export function mapContact(
  e: ContactEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  const person = getPerson(e.personRef);
  const resolved = resolvePerson(e.personRef);
  const fullName = [e.givenName, e.familyName].filter(Boolean).join(" ");
  const lines = [
    `# ${fullName}`,
    e.company ? `Company: ${e.company}` : null,
    e.title ? `Title: ${e.title}` : null,
    resolved.emails.length ? `Email: ${resolved.emails.join(", ")}` : null,
    resolved.phones.length ? `Phone: ${resolved.phones.join(", ")}` : null,
  ].filter(Boolean);
  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: fullName,
    content: lines.join("\n"),
    contentHash: sha256Hex(`${e.externalId}:${fullName}:${e.modifiedAt}`),
    metadata: {
      documentType: "contact",
      people: [{ ...personMention(e.personRef, "contact") }],
      extra: {
        company: e.company,
        title: e.title,
        canonicalName: person.name,
      },
    },
    sourceCreatedAt: e.createdAt,
    sourceUpdatedAt: e.modifiedAt,
  };
}

// ── Calendar ────────────────────────────────────────────────────────

export interface CalendarEventEntry {
  externalId: string;
  title: string;
  description: string;
  location: string;
  calendarName: string;
  allDay?: boolean;
  startTime: string;
  endTime: string;
  attendees: string[];
  attendeeEmails: string[];
  createdAt: string;
  updatedAt: string;
  calendarId?: string;
  iCalUID?: string;
  recurring?: boolean;
  temporalProjectionEligible?: boolean;
  organizerEmail?: string;
  status?: string;
}
let calendarEventsCache: CalendarEventEntry[] | null = null;
export function loadCalendarEvents(): CalendarEventEntry[] {
  if (calendarEventsCache) return calendarEventsCache;
  calendarEventsCache = loadSourceFixtureJson<CalendarEventEntry[]>(
    loadActiveUniverse(),
    "apple-calendar",
    "events.json",
  );
  return calendarEventsCache;
}
// ── Call Log ────────────────────────────────────────────────────────

interface CallEntry {
  id?: string;
  time: string;
  direction: "incoming" | "outgoing";
  medium: "phone" | "facetime";
  durationSeconds: number;
  connected: boolean;
  /** Cast personRef for the peer (resolved via `getPerson`/`resolvePerson`), or null if unidentifiable. */
  counterparty: string | null;
}
interface DailyCallLogEntry {
  externalId: string;
  date: string;
  calls: CallEntry[];
}
let callLogCache: DailyCallLogEntry[] | null = null;
export function loadCallLog(): DailyCallLogEntry[] {
  if (callLogCache) return callLogCache;
  callLogCache = loadSourceFixtureJson<DailyCallLogEntry[]>(
    loadActiveUniverse(),
    "apple-call-log",
    "calls.json",
  );
  return callLogCache;
}

function formatCallDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

/** A call's id: the fixture's own, or one made from what the fixture says of the call. */
function callId(entry: DailyCallLogEntry, call: CallEntry): string {
  return (
    call.id ??
    sha256Hex(
      `${entry.externalId}:${call.time}:${call.direction}:${call.medium}:${call.durationSeconds}:${call.counterparty ?? "unknown"}`,
    ).slice(0, 32)
  );
}

/** Match production identity semantics: self is this source's account only. */
function appleSelfParticipant(sourceId: SourceId): PersonMention[] {
  const { accountId } = parseSourceId(sourceId);
  return accountId.includes("@") ? [{ role: "participant", emails: [accountId] }] : [];
}

export function mapCallLog(
  e: DailyCallLogEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  let totalDuration = 0;
  const people = appleSelfParticipant(ctx.sourceId);
  const selfEmail = people[0]?.emails?.[0];
  const selfAuthor: DocumentItemAuthor = {
    isSelf: true,
    ...(selfEmail ? { identifiers: [{ kind: "email", value: selfEmail }] } : {}),
  };
  const seenPeers = new Set<string>();
  const calls: Record<string, unknown>[] = [];

  // The total is written above the calls, so every call is worked out before
  // any of the body is.
  const entries = e.calls.map((call) => {
    const time = call.time.slice(11, 16);
    const outgoing = call.direction === "outgoing";
    const medium = call.medium === "facetime" ? "FaceTime" : "Phone";
    const label = call.counterparty ? getPerson(call.counterparty).name : "Unknown";
    const arrow = outgoing ? "→" : "←";
    const direction = outgoing ? "Outgoing" : "Incoming";
    let qualifier: string;
    if (call.connected) {
      qualifier = `, ${formatCallDuration(call.durationSeconds)}`;
      totalDuration += call.durationSeconds;
    } else {
      qualifier = outgoing ? " (no answer)" : ", missed";
    }

    if (call.counterparty && !seenPeers.has(call.counterparty)) {
      seenPeers.add(call.counterparty);
      people.push(personMention(call.counterparty, "participant"));
    }

    calls.push({
      time: call.time,
      direction: call.direction,
      medium: call.medium,
      durationSeconds: call.durationSeconds,
      connected: call.connected,
      peer: call.counterparty ? (resolvePerson(call.counterparty).phones[0] ?? null) : null,
    });

    const author = outgoing
      ? selfAuthor
      : call.counterparty
        ? castAuthor(call.counterparty, label, false)
        : undefined;
    const facts: DocumentItemFacts = {
      id: callId(e, call),
      at: call.time,
      ...(author ? { author } : {}),
      ...(outgoing ? { flags: ["fromSelf"] as const } : {}),
      // A call has no words: it changes when its direction, length or
      // outcome does.
      fingerprintOf: [call.direction, call.durationSeconds, call.connected].join("|"),
    };
    return { facts, line: `- ${time} ${direction} ${medium} ${arrow} ${label}${qualifier}` };
  });

  const out = new ItemizedText();
  out.append(
    `# Calls — ${e.date}\n\n**Total:** ${e.calls.length} call${e.calls.length === 1 ? "" : "s"}, ${formatCallDuration(totalDuration)}\n`,
  );
  const declared = new Set<string>();
  for (const { facts, line } of entries) {
    out.append("\n");
    // Two calls of a day that a fixture leaves indistinguishable share an
    // id; the second is written without being declared.
    if (declared.has(facts.id)) {
      out.append(line);
      continue;
    }
    declared.add(facts.id);
    out.item(facts, (writer) => writer.append(line));
  }
  const { content, items } = out.finish();

  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: `Calls — ${e.date}`,
    content,
    contentHash: sha256Hex(`${e.externalId}:${content}`),
    items,
    metadata: {
      documentType: "call-log",
      rollingAggregate: true,
      people,
      extra: {
        date: e.date,
        callCount: e.calls.length,
        totalDurationSeconds: totalDuration,
        calls,
      },
    },
    sourceCreatedAt: `${e.date}T00:00:00.000Z`,
    sourceUpdatedAt: `${e.date}T23:59:59.999Z`,
  };
}

/** Structured twin of the synthetic day documents: one row per raw call. */
export function mapCallLogRecords(entries: DailyCallLogEntry[]): Record<string, unknown>[] {
  return entries.flatMap((entry) =>
    entry.calls.map((call) => {
      const peer = call.counterparty ? resolvePerson(call.counterparty) : null;
      return {
        id: callId(entry, call),
        date: entry.date,
        time: call.time,
        direction: call.direction,
        medium: call.medium,
        duration_seconds: call.durationSeconds,
        connected: call.connected,
        counterparty: peer?.phones[0] ?? peer?.emails[0] ?? "unknown",
        counterparty_name: call.counterparty ? getPerson(call.counterparty).name : null,
      };
    }),
  );
}

// ── Voicemail ────────────────────────────────────────────────

interface VoicemailEntry {
  id: string;
  time: string;
  durationSeconds: number;
  transcript: string;
  /** Cast personRef for the caller, or null when Apple could not identify one. */
  caller: string | null;
}

interface DailyVoicemailEntry {
  externalId: string;
  date: string;
  voicemails: VoicemailEntry[];
}

let voicemailCache: DailyVoicemailEntry[] | null = null;
export function loadVoicemails(): DailyVoicemailEntry[] {
  if (voicemailCache) return voicemailCache;
  voicemailCache = loadSourceFixtureJson<DailyVoicemailEntry[]>(
    loadActiveUniverse(),
    "apple-voicemail",
    "voicemails.json",
  );
  return voicemailCache;
}

function formatVoicemailDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const remaining = total % 60;
  return remaining > 0 ? `${minutes}m ${remaining}s` : `${minutes}m`;
}

export function mapVoicemail(
  entry: DailyVoicemailEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  const people = appleSelfParticipant(ctx.sourceId);
  const seenCallers = new Set<string>();
  const voicemailMetadata: Record<string, unknown>[] = [];
  let totalDurationSeconds = 0;

  const out = new ItemizedText();
  const outside = outsideItems(out);
  const declared = new Set<string>();
  out.append(`# Voicemail — ${entry.date}`);
  // A voicemail is its heading, a blank line and its transcript, and a blank
  // line parts it from the next; one without a transcript leaves its two
  // lines empty. The body ends at its last word.
  let gap = "\n\n";
  entry.voicemails.forEach((voicemail, index) => {
    const callerPhone = voicemail.caller
      ? (resolvePerson(voicemail.caller).phones[0] ?? null)
      : null;
    totalDurationSeconds += voicemail.durationSeconds;
    const last = index === entry.voicemails.length - 1;
    const transcript = last ? voicemail.transcript.trimEnd() : voicemail.transcript;
    const heading = `## ${voicemail.time.slice(11, 16)} — ${callerPhone ?? "Unknown caller"} (${formatVoicemailDuration(voicemail.durationSeconds)})`;
    out.append(gap);
    gap = transcript ? "\n\n" : "\n\n\n\n";
    const write = (writer: ItemWriter): void => {
      writer.append(heading);
      if (transcript) writer.append("\n\n").text(transcript);
    };
    if (declared.has(voicemail.id)) {
      write(outside);
    } else {
      declared.add(voicemail.id);
      out.item(
        {
          id: voicemail.id,
          at: voicemail.time,
          ...(callerPhone
            ? { author: { identifiers: [{ kind: "phone" as const, value: callerPhone }] } }
            : {}),
        },
        write,
      );
    }

    if (callerPhone && !seenCallers.has(callerPhone)) {
      seenCallers.add(callerPhone);
      people.push({ role: "participant", phones: [callerPhone] });
    }

    voicemailMetadata.push({
      id: voicemail.id,
      time: voicemail.time,
      durationSeconds: voicemail.durationSeconds,
      caller: callerPhone,
      hasTranscript: voicemail.transcript.length > 0,
    });
  });

  const { content, items } = out.finish();
  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: entry.externalId,
    title: `Voicemail — ${entry.date}`,
    content,
    contentHash: sha256Hex(`${entry.externalId}:${content}`),
    items,
    metadata: {
      documentType: "voicemail",
      rollingAggregate: true,
      people,
      tags: [],
      extra: {
        date: entry.date,
        voicemailCount: entry.voicemails.length,
        totalDurationSeconds,
        transcriptCount: entry.voicemails.filter((voicemail) => voicemail.transcript.length > 0)
          .length,
        voicemails: voicemailMetadata,
      },
    },
    sourceCreatedAt: entry.voicemails[0]?.time ?? `${entry.date}T00:00:00.000Z`,
    sourceUpdatedAt:
      entry.voicemails[entry.voicemails.length - 1]?.time ?? `${entry.date}T23:59:59.999Z`,
  };
}

export function mapCalendarEvent(
  e: CalendarEventEntry,
  ctx: { sourceId: SourceId; providerId: ProviderId },
): DocumentInput {
  const people: PersonMention[] = e.attendees.map((ref, i) => ({
    ...personMention(ref, "attendee"),
    emails: [e.attendeeEmails[i]],
  }));
  const when = e.allDay
    ? `${e.startTime.slice(0, 10)} → ${e.endTime.slice(0, 10)}`
    : `${e.startTime} → ${e.endTime}`;
  const content = `# ${e.title}\n\n**Calendar:** ${e.calendarName}\n**When:** ${when}\n**Location:** ${e.location}\n\n${e.description}`;
  return {
    sourceId: ctx.sourceId,
    providerId: ctx.providerId,
    externalId: e.externalId,
    title: e.title,
    content,
    contentHash: sha256Hex(`${e.externalId}:${e.title}:${e.startTime}:${e.endTime}`),
    metadata: {
      documentType: "event",
      people,
      extra: {
        calendarName: e.calendarName,
        location: e.location,
        start: e.allDay ? e.startTime.slice(0, 10) : e.startTime,
        end: e.allDay ? e.endTime.slice(0, 10) : e.endTime,
        allDay: !!e.allDay,
      },
    },
    sourceCreatedAt: e.createdAt,
    sourceUpdatedAt: e.updatedAt,
  };
}

/**
 * Structured twin of {@link mapCalendarEvent}. Universe fixtures enumerate
 * concrete event instances rather than recurrence masters, so they are safe
 * to materialize as deterministic temporal projections by default.
 */
export function mapCalendarEventRecord(e: CalendarEventEntry): Record<string, unknown> {
  const allDay = e.allDay ?? false;
  const startMs = Date.parse(e.startTime);
  const endMs = Date.parse(e.endTime);
  const durationMinutes =
    !allDay && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
      ? (endMs - startMs) / 60_000
      : null;
  const attendeeEmails = new Set(
    e.attendeeEmails.map((email) => email.trim().toLowerCase()).filter(Boolean),
  );

  return {
    id: e.externalId,
    calendar_id: e.calendarId ?? `synth-${e.calendarName.toLowerCase().replaceAll(" ", "-")}`,
    calendar_name: e.calendarName,
    ical_uid: e.iCalUID ?? `${e.externalId}@calendar.example`,
    title: e.title,
    start_time: e.startTime,
    end_time: e.endTime,
    duration_minutes: durationMinutes,
    all_day: allDay,
    recurring: e.recurring ?? false,
    temporal_projection_eligible: e.temporalProjectionEligible ?? true,
    organizer_email: e.organizerEmail ?? e.attendeeEmails[0] ?? null,
    attendee_count: attendeeEmails.size || null,
    response_status: null,
    location: e.location || null,
    status: e.status ?? "confirmed",
  };
}
