// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

/**
 * One document per chat per UTC day, the shape iMessage, WhatsApp, Slack and
 * Discord use, so search, the people graph and message counting treat a
 * LinkedIn conversation like any other messaging source.
 *
 * Kondo's messages carry no ids and name their sender by display name only.
 * Two identities are derived from what a message is:
 *
 *  - {@link messageId}, from thread, instant, direction and text, removes a
 *    message Kondo's cache hands back twice.
 *  - {@link itemIds}, from thread, instant and direction without the text,
 *    names the item a message is declared as, so an edited message stays the
 *    same item with different words. See there for what it cannot tell apart.
 *
 * A day too long for one document continues in further ones ("parts"):
 * nothing is cut and nothing is left out.
 */

import { createHash } from "node:crypto";
import { cleanPersonName, computeContentHash, formatLid } from "@omnesis/core";
import { DOCUMENT_ITEM_LIMITS, personIdentifiers, renderItemizedParts } from "@omnesis/types";
import { chatDayExternalId, utcDay } from "./types.js";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  ItemizedBlock,
  ItemizedPart,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import type { KondoChat, KondoMessage, KondoParticipant } from "./types.js";

export interface NormalizeContext {
  providerId: ProviderId;
  sourceId: SourceId;
  /** The LinkedIn member this inbox belongs to, when known. */
  ownerUrn?: string;
  /** Label names by key, from `list_inboxes`. */
  labels: Readonly<Record<string, string>>;
  archived: boolean;
}

/**
 * Longest body one document holds, in UTF-16 code units. A day past it
 * continues in further documents; a single message longer than this gets a
 * document to itself.
 */
export const MAX_PART_CHARS = 200_001;

/** The platform half of the LinkedIn member lid, which `selfIdentity` names too. */
export const LINKEDIN_LID_PLATFORM = "linkedin";
const LINKEDIN_HANDLE_PLATFORM = "linkedin-in";

export function messageId(threadKey: string, message: KondoMessage): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        threadKey,
        new Date(message.time).toISOString(),
        message.self === true,
        message.text ?? "",
      ]),
    )
    .digest("hex")
    .slice(0, 24);
}

/**
 * The item id of every message, in the order given (oldest first, as read).
 *
 * An id is a digest of thread, instant and direction. Messages that share all
 * three are told apart by their position among themselves: the first keeps
 * the bare digest, the next carry `:2`, `:3`. What follows from that:
 *
 *  - An edit keeps the id; only the item's fingerprint changes.
 *  - A message Kondo re-dates is a different item.
 *  - When several messages share an instant and a direction, deleting one, or
 *    Kondo listing them in another order, moves the ids of the others.
 */
export function itemIds(threadKey: string, messages: readonly KondoMessage[]): string[] {
  const seen = new Map<string, number>();
  return messages.map((message) => {
    const digest = createHash("sha256")
      .update(
        JSON.stringify([threadKey, new Date(message.time).toISOString(), message.self === true]),
      )
      .digest("hex")
      .slice(0, 24);
    const occurrence = (seen.get(digest) ?? 0) + 1;
    seen.set(digest, occurrence);
    return occurrence === 1 ? digest : `${digest}:${occurrence}`;
  });
}

/** The public-profile handle of a `linkedin.com/in/<handle>` URL, lower-cased. */
export function linkedinHandle(profileUrl: string | null | undefined): string | undefined {
  if (!profileUrl) return undefined;
  try {
    const url = new URL(profileUrl);
    if (url.hostname !== "linkedin.com" && !url.hostname.endsWith(".linkedin.com"))
      return undefined;
    const match = /^\/in\/([^/?#]+)\/?$/.exec(url.pathname);
    return match ? decodeURIComponent(match[1]).toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * LinkedIn shows a member it will not name — a closed account, an
 * out-of-network sender — under a placeholder, which is not a person's name.
 */
const PLACEHOLDER_NAMES = new Set(["linkedin member", "linkedin user", "unknown"]);

function personName(raw: string | null | undefined): string | undefined {
  const name = cleanPersonName(raw ?? undefined);
  return name && !PLACEHOLDER_NAMES.has(name.toLowerCase()) ? name : undefined;
}

function participantLids(p: KondoParticipant): string[] {
  const lids: string[] = [];
  if (p.profileUrn) lids.push(formatLid(LINKEDIN_LID_PLATFORM, p.profileUrn));
  const handle = linkedinHandle(p.profileUrl);
  if (handle) lids.push(formatLid(LINKEDIN_HANDLE_PLATFORM, handle));
  return lids;
}

/** A link into Kondo's own web app, and nothing else. */
function chatUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    if (url.protocol !== "https:") return undefined;
    if (url.hostname !== "trykondo.com" && !url.hostname.endsWith(".trykondo.com"))
      return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function formatTime(iso: string): string {
  return new Date(iso).toISOString().slice(11, 16);
}

interface Roster {
  people: PersonMention[];
  /** Display names of the other people in the chat. */
  others: string[];
  /** LinkedIn member ids of the other people in the chat, where Kondo sent them. */
  otherProfileIds: string[];
  selfName?: string;
  /** The owner's own entry in `people`, when the chat shows the owner at all. */
  self?: PersonMention;
  /** The entries of `people` that are not the owner. */
  counterparts: PersonMention[];
}

/**
 * Who is in the chat. The owner is a normal mention carrying the inbox's own
 * member id, which `selfIdentity` resolves to the self person; everyone else
 * is a participant identified by their member id and public-profile handle.
 */
function roster(chat: KondoChat, messages: KondoMessage[], ownerUrn: string | undefined): Roster {
  const selfSenders = new Set(
    messages.filter((m) => m.self === true && m.sender).map((m) => m.sender!.trim()),
  );
  const isSelf = (p: KondoParticipant): boolean =>
    (ownerUrn !== undefined && p.profileUrn === ownerUrn) ||
    (!!p.fullName && selfSenders.has(p.fullName.trim()));

  const people: PersonMention[] = [];
  const others: string[] = [];
  const otherProfileIds: string[] = [];
  const seen = new Set<string>();
  let selfName: string | undefined;
  const selfLids = new Set<string>();
  if (ownerUrn) selfLids.add(formatLid(LINKEDIN_LID_PLATFORM, ownerUrn));

  for (const p of chat.participants) {
    if (isSelf(p)) {
      selfName ??= cleanPersonName(p.fullName ?? undefined);
      for (const lid of participantLids(p)) selfLids.add(lid);
      continue;
    }
    const name = personName(p.fullName);
    const lids = participantLids(p);
    const key = lids[0] ?? (name ? `name:${name}` : undefined);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (name) others.push(name);
    if (p.profileUrn && !otherProfileIds.includes(p.profileUrn)) otherProfileIds.push(p.profileUrn);
    people.push({
      role: "participant",
      ...(name ? { name } : {}),
      ...(lids.length ? { lids } : {}),
      ...(lids.length ? {} : { allowPersonCreation: false }),
    });
  }

  const known = new Set(others);
  for (const m of messages) {
    if (m.self === true) continue;
    const name = personName(m.sender);
    if (!name || known.has(name) || selfSenders.has(name)) continue;
    known.add(name);
    others.push(name);
    people.push({ role: "participant", name, allowPersonCreation: false });
  }

  const counterparts = [...people];
  let self: PersonMention | undefined;
  if (selfLids.size > 0 || selfName) {
    selfName ??= cleanPersonName([...selfSenders][0]);
    self = {
      role: "participant",
      ...(selfName ? { name: selfName } : {}),
      ...(selfLids.size ? { lids: [...selfLids] } : { isSelf: true }),
    };
  } else if (messages.some((m) => m.self === true)) {
    self = { role: "participant", isSelf: true };
  }
  if (self) people.unshift(self);
  return { people, others, otherProfileIds, selfName, ...(self ? { self } : {}), counterparts };
}

/** A message that renders a line, with what the line is made of. */
interface RenderedMessage {
  message: KondoMessage;
  itemId: string;
  /** The name the line shows. */
  who: string;
  text: string;
}

function declaredIdentifiers(mention: PersonMention | undefined): DocumentItemAuthor {
  const identifiers = mention
    ? personIdentifiers(mention)
        .filter((identifier) => identifier.value.length <= DOCUMENT_ITEM_LIMITS.identifierChars)
        .slice(0, DOCUMENT_ITEM_LIMITS.identifiers)
    : [];
  return identifiers.length > 0 ? { identifiers } : {};
}

/**
 * Who wrote a message. The owner is identified as the chat's `people`
 * identify them. Anyone else is known by display name alone, which names
 * nobody for certain, so they carry identifiers only when the chat has
 * exactly one other person, who must then be the sender; in a chat with
 * several, an author is a name.
 */
function authorOf(r: RenderedMessage, people: Roster): DocumentItemAuthor | undefined {
  const fits = (name: string | undefined): string | undefined =>
    name && name.length <= DOCUMENT_ITEM_LIMITS.nameChars ? name : undefined;
  if (r.message.self === true) {
    const name = fits(cleanPersonName(r.message.sender ?? undefined) ?? people.selfName);
    return { ...(name ? { name } : {}), ...declaredIdentifiers(people.self), isSelf: true };
  }
  const name = fits(personName(r.message.sender));
  const only = people.counterparts.length === 1 ? people.counterparts[0] : undefined;
  const author: DocumentItemAuthor = { ...(name ? { name } : {}), ...declaredIdentifiers(only) };
  return author.name || author.identifiers ? author : undefined;
}

/**
 * Render every UTC day of a chat from `fromDay` on (inclusive), each as one
 * document or, past {@link MAX_PART_CHARS}, as several. Days that render no
 * message produce no document.
 */
export function normalizeChat(
  chat: KondoChat,
  ctx: NormalizeContext,
  fromDay?: string,
): DocumentInput[] {
  const unique = new Map<string, KondoMessage>();
  for (const m of chat.messages) unique.set(messageId(chat.threadKey, m), m);
  const messages = [...unique.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const ids = itemIds(chat.threadKey, messages);
  const people = roster(chat, messages, ctx.ownerUrn);

  const byDay = new Map<string, RenderedMessage[]>();
  messages.forEach((m, index) => {
    const day = utcDay(Date.parse(m.time));
    if (fromDay && day < fromDay) return;
    const text = (m.text ?? "").trim();
    if (!text) return;
    const who =
      m.self === true
        ? (cleanPersonName(m.sender ?? undefined) ?? people.selfName ?? "You")
        : (cleanPersonName(m.sender ?? undefined) ?? "Unknown");
    const rendered: RenderedMessage = { message: m, itemId: ids[index]!, who, text };
    const bucket = byDay.get(day);
    if (bucket) bucket.push(rendered);
    else byDay.set(day, [rendered]);
  });
  if (byDay.size === 0) return [];

  const chatName = people.others.length > 0 ? people.others.join(", ") : "LinkedIn conversation";
  const labels = chat.labelKeys.map((k) => ctx.labels[k]).filter((n): n is string => !!n);
  const sourceUrl = chatUrl(chat.chatUrl);
  const docs: DocumentInput[] = [];
  for (const [day, dayMessages] of byDay) {
    docs.push(...renderDay(chat, day, dayMessages, { ctx, people, chatName, labels, sourceUrl }));
  }
  return docs;
}

interface Shared {
  ctx: NormalizeContext;
  people: Roster;
  chatName: string;
  labels: string[];
  sourceUrl?: string;
}

/** A day's title on its first document; later documents say which part they are. */
function partTitle(title: string, part: number): string {
  return part <= 1 ? title : `${title} (part ${part})`;
}

function renderDay(
  chat: KondoChat,
  day: string,
  rendered: RenderedMessage[],
  shared: Shared,
): DocumentInput[] {
  const title =
    shared.people.others.length > 0
      ? `LinkedIn chat with ${shared.chatName} — ${day}`
      : `LinkedIn chat — ${day}`;
  const byItemId = new Map(rendered.map((r) => [r.itemId, r.message]));
  const parts = renderItemizedParts({
    externalId: chatDayExternalId(chat.threadKey, day),
    maxChars: MAX_PART_CHARS,
    separator: "\n",
    header: (part) => `# ${partTitle(title, part)}\n\n`,
    blocks: rendered.map((r): ItemizedBlock => {
      const facts: DocumentItemFacts = { id: r.itemId, at: Date.parse(r.message.time) };
      const author = authorOf(r, shared.people);
      if (author) facts.author = author;
      if (r.message.self === true) facts.flags = ["fromSelf"];
      return {
        facts,
        write: (w) => {
          w.append(`**${formatTime(r.message.time)}** ${r.who}: `);
          w.text(r.text);
        },
      };
    }),
  });
  return parts.map((part) => partDocument(chat, day, title, part, byItemId, shared));
}

/** One document of a day. Its counts and times describe the messages it holds. */
function partDocument(
  chat: KondoChat,
  day: string,
  dayTitle: string,
  part: ItemizedPart,
  byItemId: ReadonlyMap<string, KondoMessage>,
  shared: Shared,
): DocumentInput {
  const messages = part.items.items.map((item) => byItemId.get(item.id)!);
  const selfMessages = messages.filter((m) => m.self === true);
  const first = messages[0];
  const last = messages[messages.length - 1];
  const lastSelf = selfMessages[selfMessages.length - 1];

  return {
    providerId: shared.ctx.providerId,
    sourceId: shared.ctx.sourceId,
    externalId: part.externalId,
    title: partTitle(dayTitle, part.continuation?.part ?? 1),
    content: part.content,
    contentHash: computeContentHash(part.content),
    items: part.items,
    ...(part.continuation ? { continuation: part.continuation } : {}),
    metadata: {
      ...(shared.sourceUrl ? { sourceUrl: shared.sourceUrl } : {}),
      documentType: "conversation",
      tags: shared.labels,
      people: shared.people.people,
      extra: {
        threadKey: chat.threadKey,
        conversationId: chat.threadKey,
        chatName: shared.chatName,
        isGroup: shared.people.others.length > 1,
        messageCount: messages.length,
        participants: shared.people.others,
        labels: shared.labels,
        archived: shared.ctx.archived,
        date: day,
        // The inbox is the LinkedIn member the chat was read as: the id a
        // connector names to act as the owner in this thread. Kondo's chat
        // always carries it; it is also the owner's own member id.
        inboxProfileId: chat.profileUrn,
        participantProfileIds: shared.people.otherProfileIds,
        direction: selfMessages.length === 0 ? "received" : "sent",
        selfMessageCount: selfMessages.length,
        lastMessageFromSelf: last.self === true,
        ...(lastSelf ? { lastSelfMessageAt: new Date(lastSelf.time).toISOString() } : {}),
      },
    },
    sourceCreatedAt: new Date(first.time).toISOString(),
    sourceUpdatedAt: new Date(last.time).toISOString(),
  };
}
