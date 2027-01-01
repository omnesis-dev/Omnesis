// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { basename } from "node:path";
import {
  cleanPersonName,
  computeContentHash,
  countryNameToISO2,
  createLogger,
  describeChatPicture,
  normalizePhone,
  resolveEffectiveMimeType,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { chatFileBudget } from "@omnesis/source-sdk";
import { DOCUMENT_ITEM_LIMITS, renderItemizedParts } from "@omnesis/types";
import { historyCoverage } from "./coverage.js";
import {
  cutoffMs,
  fingerprint,
  groupRows,
  planPage,
  settlePage,
  storeUnavailablePage,
  utcDay,
  utcTime,
  type OmatelCursor,
} from "./group-sync.js";
import { fileKey, omatelDayFiles } from "./media.js";
import { OMATEL_MESSAGES_TABLE } from "./schemas.js";
import { MESSAGES_STORE, openStore } from "./store.js";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  ItemizedBlock,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import type {
  ChatDayFiles,
  ChatFileBudget,
  HeardVoice,
  StructuredSyncResult,
  SyncOptions,
} from "@omnesis/source-sdk";
import type { OmatelMedia, SentPart } from "./media.js";

const log = createLogger("source:omatel-messages");

/**
 * Bump when what a conversation-day document carries changes: its rendering,
 * or what it declares beside the body.
 */
export const MESSAGES_RENDER_VERSION = 3;

/**
 * The most text one conversation-day document carries, in characters. A
 * longer day continues in further documents.
 */
export const MAX_DAY_PART_CHARS = 2_000_000;

const PAGE_GROUPS = 100;

/** Recordings, and other files, read in one page. */
const FILES_PER_PAGE = 10;
/** Files read in one cycle; the rest wait for the next. */
const FILES_PER_CYCLE = 200;

/** One message joined with its conversation. Times are epoch milliseconds. */
export interface MessageRow {
  id: number;
  conversation_id: number;
  address: string;
  title: string;
  direction: string;
  transport: string;
  sender: string;
  body: string;
  at: number;
  state: string;
}

export interface PartRow {
  message_id: number;
  mime: string;
  /** Relative to the data folder. */
  file: string;
  /** In bytes; 0 when omatel did not record it. */
  size: number;
}

export interface MessagesSnapshot {
  messages: MessageRow[];
  /** Each conversation's member numbers, by conversation id. */
  participants: Map<number, string[]>;
  /** Each message's attachments, by message id. */
  parts: Map<number, PartRow[]>;
}

export interface MessagesSyncOptions {
  dataDir: string;
  sourceId: SourceId;
  providerId: ProviderId;
  dataCutoff?: string;
  /** ISO 3166 region for numbers omatel could not normalize to E.164. */
  phoneRegion?: string;
  /** The most text one document carries; {@link MAX_DAY_PART_CHARS} when unset. */
  maxPartChars?: number;
  /** Reads the attachments; without it a message only names them. */
  media?: OmatelMedia;
  /** {@link FILES_PER_PAGE} when unset. */
  filesPerPage?: number;
  /** {@link FILES_PER_CYCLE} when unset. */
  filesPerCycle?: number;
}

export function readMessages(dataDir: string, dataCutoff?: string): MessagesSnapshot | null {
  const db = openStore(dataDir, MESSAGES_STORE);
  if (!db) return null;
  try {
    // One read transaction, so messages, members and parts are one snapshot
    // even while the agent stores an incoming text.
    return db.transaction(() => {
      const messages = db
        .prepare(
          `SELECT m.id, m.conversation_id, c.address, c.title, m.direction, m.transport,
                  m.sender, m.body, m.at, m.state
           FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE m.at >= ?
           ORDER BY c.address, m.at, m.id`,
        )
        .all(cutoffMs(dataCutoff)) as MessageRow[];
      const participants = new Map<number, string[]>();
      for (const p of db
        .prepare("SELECT conversation_id, number FROM participants ORDER BY conversation_id, id")
        .all() as { conversation_id: number; number: string }[]) {
        const list = participants.get(p.conversation_id);
        if (list) list.push(p.number);
        else participants.set(p.conversation_id, [p.number]);
      }
      const parts = new Map<number, PartRow[]>();
      for (const part of db
        .prepare("SELECT message_id, mime, file, size FROM parts ORDER BY message_id, id")
        .all() as PartRow[]) {
        const list = parts.get(part.message_id);
        if (list) list.push(part);
        else parts.set(part.message_id, [part]);
      }
      return { messages, participants, parts };
    })();
  } finally {
    db.close();
  }
}

function phoneOf(raw: string, region?: string): string | undefined {
  if (!raw) return undefined;
  return normalizePhone(raw, countryNameToISO2(region)) ?? undefined;
}

/** A conversation title worth using as a name: set, and not just a number. */
function displayName(title: string): string | undefined {
  const t = cleanPersonName(title.trim());
  if (!t || /^[+\d\s().-]+$/.test(t)) return undefined;
  return t;
}

function attachmentLabel(mime: string): string {
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("video/")) return "Video";
  if (mime.startsWith("audio/")) return "Audio";
  if (mime === "text/vcard" || mime === "text/x-vcard") return "Contact";
  return "Attachment";
}

/** The notes that follow an outgoing message that has not simply been sent. */
const OUTGOING_STATE_NOTES: Record<string, string> = {
  sending: " _(sending)_",
  failed: " _(not sent)_",
};

/**
 * The id a message's item carries. omatel numbers messages in one sequence
 * for the whole store and gives the number of a deleted last message to the
 * next one stored, so the conversation and the message's instant are part of
 * the id: a number that comes back for another message is another item. A
 * conversation address too long for an id stands in it as its hash.
 */
export function messageItemId(row: Pick<MessageRow, "address" | "id" | "at">): string {
  const id = `${row.address}:${row.id}:${row.at}`;
  return id.length <= DOCUMENT_ITEM_LIMITS.idChars
    ? id
    : `sms:${computeContentHash(row.address).slice(0, 32)}:${row.id}:${row.at}`;
}

/** Members of a conversation: its participants, or its address when none are listed. */
function membersOf(first: MessageRow, snapshot: MessagesSnapshot): string[] {
  const listed = snapshot.participants.get(first.conversation_id);
  return listed && listed.length > 0 ? listed : [first.address];
}

/**
 * Who wrote an incoming message: the number their participant entry carries,
 * and the conversation's name when it is theirs. A group's title names the
 * group, so a group member is known by number alone.
 */
function incomingAuthor(
  row: MessageRow,
  first: MessageRow,
  isGroup: boolean,
  name: string | undefined,
  opts: Pick<MessagesSyncOptions, "phoneRegion">,
): DocumentItemAuthor | undefined {
  const phone = phoneOf(row.sender || (isGroup ? "" : first.address), opts.phoneRegion);
  const author: DocumentItemAuthor = {};
  if (!isGroup && name && name.length <= DOCUMENT_ITEM_LIMITS.nameChars) author.name = name;
  if (phone) author.identifiers = [{ kind: "phone", value: phone }];
  return author.name || author.identifiers ? author : undefined;
}

/** How a conversation is named, and whether it has several other members. */
function conversationOf(
  first: MessageRow,
  snapshot: MessagesSnapshot,
): { members: string[]; isGroup: boolean; name: string | undefined; label: string } {
  const members = membersOf(first, snapshot);
  const isGroup = members.length > 1;
  const name = displayName(first.title);
  return { members, isGroup, name, label: name ?? (isGroup ? members.join(", ") : first.address) };
}

/** The attachments of one conversation's day. */
function dayFiles(
  day: string,
  rows: readonly MessageRow[],
  snapshot: MessagesSnapshot,
  opts: Pick<MessagesSyncOptions, "dataDir" | "phoneRegion">,
): ChatDayFiles {
  const first = rows[0]!;
  const { isGroup, name, label } = conversationOf(first, snapshot);
  const sent = rows.flatMap((row): SentPart[] => {
    const outgoing = row.direction === "out";
    const author = outgoing ? undefined : incomingAuthor(row, first, isGroup, name, opts);
    const speaker = outgoing
      ? { isSelf: true }
      : author?.identifiers
        ? { identifiers: author.identifiers }
        : undefined;
    return (snapshot.parts.get(row.id) ?? []).map((part) => ({
      messageId: messageItemId(row),
      part,
      sentAt: row.at,
      ...(speaker ? { speaker } : {}),
      describe: (mimeType) =>
        describeChatPicture({
          mimeType,
          chat: label,
          isGroup,
          ...(outgoing ? {} : { sender: isGroup ? row.sender || "Unknown" : label }),
          date: day,
          time: utcTime(row.at),
        }),
    }));
  });
  return omatelDayFiles(opts.dataDir, first.address, day, sent);
}

/** An attachment's marker; a recording without words says why it has none. */
function marker(part: PartRow, heard: HeardVoice | undefined): string {
  const filename = basename(part.file);
  const label = attachmentLabel(resolveEffectiveMimeType(filename, part.mime));
  const note = heard?.placeholder ? ` — ${transcriptionPlaceholderNote(heard.placeholder)}` : "";
  return `[${label}: ${filename}${note}]`;
}

/**
 * The documents of one conversation's day: one, or several parts when the
 * day's text or message count is more than one document carries. `heard` is
 * what the day's recordings say, by {@link fileKey}.
 */
export function buildConversationDay(
  day: string,
  rows: readonly MessageRow[],
  snapshot: MessagesSnapshot,
  opts: Pick<MessagesSyncOptions, "sourceId" | "providerId" | "phoneRegion"> & {
    maxPartChars?: number;
  },
  heard: ReadonlyMap<string, HeardVoice> = new Map(),
): DocumentInput[] {
  const first = rows[0]!;
  const { members, isGroup, name, label } = conversationOf(first, snapshot);

  const people: PersonMention[] = [{ role: "participant", name: "You", isSelf: true }];
  const seen = new Set<string>();
  const addPerson = (raw: string, personName?: string) => {
    const phone = phoneOf(raw, opts.phoneRegion);
    if (!phone || seen.has(phone)) return;
    seen.add(phone);
    people.push({
      role: "participant",
      phones: [phone],
      ...(personName ? { name: personName } : {}),
    });
  };
  // A 1:1 conversation's title is its one member's name; a group's names the group.
  for (const member of members) addPerson(member, isGroup ? undefined : name);
  for (const row of rows) if (row.direction === "in" && row.sender) addPerson(row.sender);

  const selfAuthor: DocumentItemAuthor = { name: "You", isSelf: true };
  const declared = new Set<string>();
  const blocks = rows.map((row): ItemizedBlock => {
    const outgoing = row.direction === "out";
    const sender = outgoing
      ? "You"
      : isGroup
        ? row.sender || "Unknown"
        : (name ?? phoneOf(first.address, opts.phoneRegion) ?? first.address);
    const id = messageItemId(row);
    const parts = (snapshot.parts.get(row.id) ?? []).map((part) => {
      const voice = heard.get(fileKey(id, part));
      return { marker: marker(part, voice), transcript: voice?.transcript };
    });
    const note = outgoing ? (OUTGOING_STATE_NOTES[row.state] ?? "") : "";
    const heading = `**${utcTime(row.at)}** ${sender}: `;
    const write: ItemizedBlock["write"] = (writer) => {
      writer.append(heading).text(row.body);
      parts.forEach(({ marker, transcript }, index) => {
        writer.append(`${row.body.length > 0 || index > 0 ? "\n" : ""}${marker}`);
        if (!transcript) return;
        writer.append(" ");
        // A recording sent on its own is what its sender said.
        if (row.body.length === 0 && index === 0) writer.transcript(transcript);
        else writer.append(transcript);
      });
      writer.append(note);
    };
    // The store's key makes a repeated row impossible; one handed in twice is
    // written again as plain text, since an id is declared once.
    if (declared.has(id)) return { write };
    declared.add(id);
    const author = outgoing ? selfAuthor : incomingAuthor(row, first, isGroup, name, opts);
    const transcripts = parts.flatMap(({ transcript }) => transcript ?? []);
    const facts: DocumentItemFacts = {
      id,
      at: row.at,
      // What was typed and what was said.
      ...(transcripts.length > 0 ? { fingerprintOf: [row.body, ...transcripts].join("\n") } : {}),
      ...(author ? { author } : {}),
      ...(outgoing ? { flags: ["fromSelf"] as const } : {}),
    };
    return { facts, write };
  });
  const last = rows[rows.length - 1]!;
  return renderItemizedParts({
    externalId: `sms:${first.address}:${day}`,
    maxChars: opts.maxPartChars ?? MAX_DAY_PART_CHARS,
    separator: "\n",
    header: () => "",
    blocks,
  }).map(({ externalId, content, items, continuation }) => ({
    providerId: opts.providerId,
    sourceId: opts.sourceId,
    externalId,
    title: `SMS with ${label} — ${day}${
      continuation.parts > 1 ? ` (part ${continuation.part} of ${continuation.parts})` : ""
    }`,
    content,
    contentHash: computeContentHash(content),
    items,
    continuation,
    metadata: {
      documentType: "conversation",
      tags: ["SMS"],
      people,
      extra: {
        conversationId: first.address,
        chatName: name,
        isGroup,
        // The whole day's count, on every part of it.
        messageCount: rows.length,
        service: "SMS",
        participants: members,
        date: day,
      },
    },
    sourceCreatedAt: `${day}T00:00:00.000Z`,
    sourceUpdatedAt: new Date(last.at).toISOString(),
  }));
}

export function messageToRecord(
  row: MessageRow,
  snapshot: MessagesSnapshot,
  region?: string,
): Record<string, unknown> {
  const peer = row.direction === "in" && row.sender ? row.sender : row.address;
  return {
    id: String(row.id),
    date: utcDay(row.at),
    time: new Date(row.at).toISOString(),
    conversation: row.address,
    direction: row.direction === "out" ? "outgoing" : "incoming",
    transport: row.transport,
    state: row.state,
    counterparty: phoneOf(peer, region) ?? peer,
    characters: [...row.body].length,
    attachments: snapshot.parts.get(row.id)?.length ?? 0,
  };
}

/** A group's conversation address and UTC day, from its key. */
function splitKey(key: string): { address: string; day: string } {
  const at = key.lastIndexOf(":");
  return { address: key.slice(0, at), day: key.slice(at + 1) };
}

/**
 * One page of SMS and MMS: one `conversation` document per conversation and
 * UTC day, rebuilt only when that day's messages changed (a delivery report, a
 * retry, a deletion), and one `omatel_messages` row per message without its
 * text.
 *
 * The attachments of a first import are read once every conversation is
 * written, newest first, a few a page. The cursor names the days a page is
 * about to read files for, so a page that never reached the gateway is
 * rendered again though its files are read already.
 */
export async function syncMessages(
  cursor: OmatelCursor | null,
  opts: MessagesSyncOptions,
  run: Pick<SyncOptions, "signal" | "run"> = {},
): Promise<StructuredSyncResult<OmatelCursor>> {
  const snapshot = readMessages(opts.dataDir, opts.dataCutoff);
  if (snapshot === null) {
    return storeUnavailablePage(
      cursor,
      MESSAGES_RENDER_VERSION,
      MESSAGES_STORE.file,
      opts.dataCutoff,
    );
  }
  const media = opts.media?.reader.active ? opts.media : undefined;
  if (cursor) await media?.store.open();
  // A resync reads the files again too.
  else await media?.store.readAgain();

  const groups = groupRows(snapshot.messages, (row) => `${row.address}:${utcDay(row.at)}`);
  const current = new Map<string, string>();
  for (const [key, rows] of groups) {
    const first = rows[0]!;
    current.set(
      key,
      fingerprint([
        opts.phoneRegion ?? null,
        first.title,
        membersOf(first, snapshot),
        rows.map((row) => [row, snapshot.parts.get(row.id) ?? []]),
      ]),
    );
  }
  const plan = planPage(cursor, current, MESSAGES_RENDER_VERSION, PAGE_GROUPS);
  const firstImport = cursor?.render !== MESSAGES_RENDER_VERSION;
  const filesBefore = firstImport ? 0 : (cursor.files?.read ?? 0);
  const perPage = opts.filesPerPage ?? FILES_PER_PAGE;
  const perCycle = opts.filesPerCycle ?? FILES_PER_CYCLE;
  const deadline = run.run?.deadline;
  const budget = chatFileBudget(
    firstImport || plan.hasMore ? 0 : Math.min(perPage, Math.max(0, perCycle - filesBefore)),
    deadline,
  );

  const readingNow = media && !firstImport ? (cursor.files?.reading ?? []) : [];
  const reading = readingNow.filter((key) => groups.has(key) && !plan.render.includes(key));
  const renderedParts = new Map<string, number>();
  const documents: DocumentInput[] = [];
  const retired: string[] = [];
  for (const key of [...plan.render, ...reading]) {
    const rows = groups.get(key)!;
    const day = await renderDay(utcDay(rows[0]!.at), rows, snapshot, opts, media, budget, run);
    renderedParts.set(key, day.parts);
    documents.push(...day.documents);
    retired.push(...day.retired);
  }
  for (const key of media ? plan.removed : []) await forgetDay(media!, splitKey(key));

  const settled = settlePage(plan, renderedParts, (key) => `sms:${key}`);
  const records = plan.render.flatMap((key) =>
    groups.get(key)!.map((row) => messageToRecord(row, snapshot, opts.phoneRegion)),
  );

  // A page that read for named days counts for one file at least, so a cycle
  // always ends.
  const filesRead =
    filesBefore + Math.max(budget.attempted, readingNow.length > 0 && !plan.hasMore ? 1 : 0);
  const next =
    media && !plan.hasMore && !budget.halted && filesRead < perCycle
      ? await daysToRead(media, perPage, current, deadline)
      : [];
  const hasMore = plan.hasMore || next.length > 0;
  // Days named before and not reached by a page of changed conversations stay named.
  const named = plan.hasMore ? readingNow.filter((key) => !renderedParts.has(key)) : next;
  const nextCursor: OmatelCursor =
    hasMore && (named.length > 0 || filesRead > 0)
      ? { ...settled.cursor, files: { reading: named, read: filesRead } }
      : settled.cursor;

  if (plan.render.length > 0 || plan.removed.length > 0 || budget.attempted > 0) {
    log.info(
      `Messages page: ${plan.render.length} conversation days rendered, ${plan.removed.length} removed, ${records.length} messages, ${budget.attempted} files read (hasMore: ${hasMore})`,
    );
  }
  return {
    analytics: {
      tableName: OMATEL_MESSAGES_TABLE,
      records,
      // The last page of every cycle names every message still in the store,
      // so one the owner deleted leaves the table once enough snapshots agree.
      ...(hasMore ? {} : { presentKeys: snapshot.messages.map((row) => ({ id: String(row.id) })) }),
    },
    documents,
    deletedExternalIds: [...settled.deletedExternalIds, ...retired],
    cursor: nextCursor,
    hasMore,
    // A complete read clears a withheld snapshot an unavailable store left.
    issues: hasMore ? undefined : (media?.reader.issues() ?? []),
    progress: {
      phase: cursor === null ? "bootstrap" : "incremental",
      processed: Object.keys(plan.next.groups).length,
      total: current.size,
      percentComplete:
        current.size > 0
          ? Math.round((Object.keys(plan.next.groups).length / current.size) * 100)
          : 100,
      ...historyCoverage(opts.dataCutoff),
    },
  };
}

/** One conversation's day with its attachments, reading those due while `budget` lasts. */
async function renderDay(
  day: string,
  rows: readonly MessageRow[],
  snapshot: MessagesSnapshot,
  opts: MessagesSyncOptions,
  media: OmatelMedia | undefined,
  budget: ChatFileBudget,
  { signal }: Pick<SyncOptions, "signal">,
): Promise<{ documents: DocumentInput[]; parts: number; retired: string[] }> {
  if (!media) {
    const documents = buildConversationDay(day, rows, snapshot, opts);
    return { documents, parts: documents.length, retired: [] };
  }
  const files = dayFiles(day, rows, snapshot, opts);
  const heard = await media.reader.transcribe(files, budget, signal);
  const documents = buildConversationDay(day, rows, snapshot, opts, heard);
  // The day's first document is the parent of all its files.
  const attached = await media.reader.attachments(files, documents[0]!, budget, signal);
  await media.reader.settle(files, true, budget);
  return {
    documents: [...documents, ...attached.documents],
    parts: documents.length,
    retired: attached.retired,
  };
}

/** Drop what is kept of the files of a day that has no messages any more. */
function forgetDay(
  media: OmatelMedia,
  { address, day }: { address: string; day: string },
): Promise<void> {
  return media.reader.forget({ chatId: address, day, files: [], knows: () => true });
}

/** The keys of the days whose files the next page reads; none when nothing is due. */
async function daysToRead(
  media: OmatelMedia,
  limit: number,
  current: ReadonlyMap<string, string>,
  deadline: number | undefined,
): Promise<string[]> {
  if (deadline !== undefined && media.reader.endsSoon(deadline)) return [];
  for (;;) {
    const due = media.store.nextDue(media.now(), limit);
    if (!due) return [];
    const days = due.days.map((day) => ({ address: due.chatId, day }));
    const held = days.filter(({ address, day }) => current.has(`${address}:${day}`));
    if (held.length > 0) return held.map(({ address, day }) => `${address}:${day}`);
    // Files of days the store no longer holds, as after a narrower data cutoff.
    for (const day of days) await forgetDay(media, day);
  }
}
