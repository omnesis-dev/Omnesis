// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import {
  cleanPersonName,
  computeContentHash,
  describeChatPicture,
  transcriptionPlaceholderNote,
} from "@omnesis/core";
import { DOCUMENT_ITEM_LIMITS, personIdentifiers, renderItemizedParts } from "@omnesis/types";
import { conversationKind, mentionedUserIds, permalink, tsMs } from "./types.js";
import type {
  DocumentInput,
  DocumentItemAuthor,
  DocumentItemFacts,
  DocumentItemFlag,
  ItemizedBlock,
  ItemizedPart,
  PersonMention,
  ProviderId,
  SourceId,
} from "@omnesis/types";
import type { Conversation, Identity, Message, SlackFile, SlackUser } from "./types.js";

/**
 * The longest body one document of a day carries. A day past it continues in
 * further documents; no message is cut or left out.
 */
export const MAX_CONTENT_CHARS = 200_000;

/** The most characters of a thread's root quoted above a reply written on a later day. */
const QUOTE_CHARS = 200;

export function slackLid(workspace: string, user: string): string {
  return `slack:${workspace}-${user}`;
}

/** The UTC day a message was written on. */
export function messageDay(ts: string): string {
  return new Date(tsMs(ts)).toISOString().slice(0, 10);
}

/** The id of the document a conversation's day starts in. */
export function dayExternalId(conversationId: string, day: string): string {
  return `${conversationId}:${day}`;
}

/** The item id of a message: a `ts` is unique within its conversation only. */
export function messageItemId(conversationId: string, ts: string): string {
  return `${conversationId}:${ts}`;
}

const MENTION = /<@([A-Z0-9]+)>/g;
/**
 * Message subtypes whose text Slack wrote itself to record an event: a topic
 * set, a rename, a pin. Nobody typed those words.
 */
const SYSTEM_SUBTYPES: ReadonlySet<string> = new Set([
  "channel_topic",
  "channel_purpose",
  "channel_name",
  "channel_archive",
  "channel_unarchive",
  "channel_posting_permissions",
  "channel_convert_to_private",
  "channel_convert_to_public",
  "group_join",
  "group_leave",
  "group_topic",
  "group_purpose",
  "group_name",
  "group_archive",
  "group_unarchive",
  "pinned_item",
  "unpinned_item",
  "ekm_access_denied",
  "tombstone",
]);
const isSystem = (m: Message): boolean => m.subtype !== undefined && SYSTEM_SUBTYPES.has(m.subtype);
const isReply = (m: Message): boolean => !!m.thread_ts && m.thread_ts !== m.ts;
const byTs = (a: Message, b: Message): number => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0);

/** Every user id a day's rendering names: authors, mentions and a DM's other person. */
export function referencedUsers(conversation: Conversation, messages: Message[]): string[] {
  const ids = new Set<string>(conversation.is_im && conversation.user ? [conversation.user] : []);
  for (const m of messages) {
    if (m.user) ids.add(m.user);
    for (const match of m.text.matchAll(MENTION)) ids.add(match[1]);
  }
  return [...ids];
}

/** Looks up the name a person is shown by; undefined when none is known. */
function nameLookup(users: readonly SlackUser[]): (id: string) => string | undefined {
  const byId = new Map(users.map((u) => [u.id, u]));
  return (id) =>
    cleanPersonName(byId.get(id)?.profile?.display_name) ??
    cleanPersonName(byId.get(id)?.profile?.real_name) ??
    cleanPersonName(byId.get(id)?.name);
}

/** A DM has no name of its own: it is named after the other person, by id only when unknown. */
function labelOf(
  conversation: Conversation,
  knownName: (id: string) => string | undefined,
): string {
  return (
    conversation.name ??
    (conversation.user ? (knownName(conversation.user) ?? conversation.user) : conversation.id)
  );
}

/** What stands in the body for a shared file. */
function filePlaceholder(f: SlackFile): string {
  const note = f.heard?.placeholder
    ? ` — ${transcriptionPlaceholderNote(f.heard.placeholder)}`
    : "";
  return `[File: ${f.name ?? "file"}${f.permalink ? " — " + f.permalink : ""}${note}]`;
}

/** The line a picture, video or PDF without text is found by. */
export function describeSlackPicture(
  conversation: Conversation,
  message: Message,
  mimeType: string,
  users: readonly SlackUser[],
  identity: Identity,
): string {
  const knownName = nameLookup(users);
  const sender = message.user ? (knownName(message.user) ?? "Slack participant") : "Slack";
  return describeChatPicture({
    mimeType,
    chat: labelOf(conversation, knownName),
    isGroup: !conversation.is_im,
    ...(message.user === identity.user_id ? {} : { sender }),
    date: messageDay(message.ts),
    time: new Date(tsMs(message.ts)).toISOString().slice(11, 16),
  });
}

/**
 * Render the messages of one conversation written on one UTC day.
 *
 * `messages` holds every message known of the threads that touch the day.
 * Only those written on `day` are rendered, each as one item; the others are
 * context: the root of a thread answered on this day, or the replies a thread
 * started on this day received later. A reply is therefore filed under the
 * day it was written, with its root as its parent wherever that root lives.
 *
 * Returns one document, or several when the day is longer than
 * {@link MAX_CONTENT_CHARS}: every later one is a continuation of the first.
 * Each document's metadata describes the messages in that document. Returns
 * nothing when no message was written on the day.
 */
export function normalizeDay(
  conversation: Conversation,
  day: string,
  messages: Message[],
  users: SlackUser[],
  identity: Identity,
  ids: { providerId: ProviderId; sourceId: SourceId; session?: boolean },
): DocumentInput[] {
  const known = new Map<string, Message>();
  for (const m of messages) known.set(m.ts, m);
  const all = [...known.values()].sort(byTs);
  const written = all.filter((m) => messageDay(m.ts) === day);
  if (!written.length) return [];

  const byId = new Map(users.map((u) => [u.id, u]));
  const knownName = nameLookup(users);
  // Rendered text needs a label; a person mention leaves an unknown name out instead.
  const name = (id: string): string => knownName(id) ?? "Slack participant";
  const authorName = (m: Message): string => (m.user ? name(m.user) : "Slack");
  const rewritten = (text: string): string =>
    text.replace(MENTION, (_, id: string) => "@" + name(id));
  const person = (id: string, role: "participant" | "mentioned"): PersonMention => {
    const label = knownName(id);
    const email = byId.get(id)?.profile?.email?.trim().toLowerCase();
    return {
      ...(label ? { name: label } : {}),
      role,
      lids: [slackLid(identity.team_id, id)],
      // An address no item author may carry is no identifier at all.
      ...(email && email.length <= DOCUMENT_ITEM_LIMITS.identifierChars ? { emails: [email] } : {}),
      ...(id === identity.user_id ? { isSelf: true } : {}),
    };
  };
  const fromSelf = (m: Message): boolean => m.user === identity.user_id;
  const isBotUser = (id: string | undefined): boolean => !!id && byId.get(id)?.is_bot === true;
  const automated = (m: Message): boolean =>
    m.bot_id !== undefined || m.subtype === "bot_message" || isBotUser(m.user);
  const author = (m: Message): DocumentItemAuthor => {
    const shown = authorName(m);
    // A name longer than an item may declare is still rendered, only not declared.
    const named = shown.length <= DOCUMENT_ITEM_LIMITS.nameChars ? { name: shown } : {};
    // An app that posts without a user, or as a bot user, is not a person.
    if (!m.user || isBotUser(m.user)) return { ...named, kind: "agent" };
    return {
      ...named,
      identifiers: personIdentifiers(person(m.user, "participant")),
      ...(fromSelf(m) ? { isSelf: true } : {}),
    };
  };

  const threadKey = (m: Message): string => m.thread_ts ?? m.ts;
  const threadLast = new Map<string, Message>();
  for (const m of all) threadLast.set(threadKey(m), m);
  const base = dayExternalId(conversation.id, day);

  // A thread's messages of the day stay together, the root first; threads
  // follow each other in the order their first message of the day was written.
  const groups = new Map<string, Message[]>();
  for (const m of written) {
    const group = groups.get(threadKey(m));
    if (group) group.push(m);
    else groups.set(threadKey(m), [m]);
  }
  const ordered: Array<{ message: Message; quote?: Message }> = [];
  for (const [key, group] of groups) {
    const root = known.get(key);
    group.forEach((message, index) => {
      // The first reply of the day to a thread begun on an earlier day shows what it answers.
      const quote = index === 0 && isReply(message) && root ? root : undefined;
      ordered.push({ message, ...(quote ? { quote } : {}) });
    });
  }

  /**
   * `home` names the document each of the day's messages was placed in, once
   * that is known; until then a root written on this day counts as being in
   * the same document as its replies.
   */
  const blocks = (home?: Map<string, string>): ItemizedBlock[] =>
    ordered.map(({ message: m, quote }) => {
      const id = messageItemId(conversation.id, m.ts);
      const flags: DocumentItemFlag[] = [];
      const system = isSystem(m);
      if (fromSelf(m)) flags.push("fromSelf");
      // Read from what Slack sent, where a mention is `<@ID>` or `<@ID|label>`.
      // A system line names whoever acted; it addresses nobody.
      if (
        !system &&
        (m.text.includes(`<@${identity.user_id}>`) || m.text.includes(`<@${identity.user_id}|`))
      )
        flags.push("mentionsSelf");
      if (automated(m)) flags.push("automated");
      if (m.edited) flags.push("edited");
      if (system) flags.push("system");
      const facts: DocumentItemFacts = {
        id,
        at: tsMs(m.ts),
        author: author(m),
        flags,
        // Taken over what the author typed and said, so a mentioned person's
        // new name is not an edit.
        fingerprintOf: [m.text, ...(m.files ?? []).flatMap((f) => f.heard?.transcript ?? [])].join(
          "\n",
        ),
      };
      // A reply whose root is not known names no parent: nothing says that
      // root is an item of any document.
      const root = isReply(m) && m.thread_ts ? known.get(m.thread_ts) : undefined;
      if (root && m.thread_ts) {
        if (fromSelf(root)) flags.push("repliesToSelf");
        const parentId = messageItemId(conversation.id, m.thread_ts);
        const rootDay = messageDay(m.thread_ts);
        const parentHome =
          rootDay === day ? home?.get(parentId) : dayExternalId(conversation.id, rootDay);
        const ownHome = home?.get(id) ?? base;
        facts.parent = {
          id: parentId,
          ...(parentHome && parentHome !== ownHome ? { externalId: parentHome } : {}),
        };
      }
      return {
        facts,
        write: (w) => {
          if (quote) {
            const line = rewritten(quote.text).split("\n")[0].trim();
            const shown = [...line];
            const text =
              shown.length > QUOTE_CHARS ? shown.slice(0, QUOTE_CHARS).join("") + "…" : line;
            w.append(`> _${authorName(quote)}: ${text || "…"}_\n`);
          }
          if (isReply(m)) w.append("  ↳ ");
          w.append(`**${new Date(tsMs(m.ts)).toISOString()}** ${authorName(m)}: `);
          if (system) w.append(rewritten(m.text));
          else w.text(rewritten(m.text));
          (m.files ?? []).forEach((f, index) => {
            w.append(` ${filePlaceholder(f)}`);
            if (!f.heard?.transcript) return;
            w.append(" ");
            // A recording sent on its own is what its sender said.
            if (!m.text && index === 0) w.transcript(f.heard.transcript);
            else w.append(f.heard.transcript);
          });
          if (m.edited) w.append(" _(edited)_");
        },
      };
    });

  const conversationLabel = labelOf(conversation, knownName);
  const title = `${identity.team} · ${conversationLabel} — ${day}`;
  const partTitle = (part: number, parts: number): string =>
    part === 1 ? title : `${title} (part ${part} of ${parts})`;
  const render = (home?: Map<string, string>): ItemizedPart[] =>
    renderItemizedParts({
      externalId: base,
      maxChars: MAX_CONTENT_CHARS,
      separator: "\n\n",
      header: (part, parts) => `# ${partTitle(part, parts)}\n\n`,
      blocks: blocks(home),
    });
  let parts = render();
  if (parts.length > 1) {
    // Where each message landed decides which parents sit in another
    // document. Naming them changes no body, so the split is the same.
    const home = new Map<string, string>();
    for (const part of parts)
      for (const item of part.items.items) home.set(item.id, part.externalId);
    parts = render(home);
  }

  const messageOf = new Map(written.map((m) => [messageItemId(conversation.id, m.ts), m]));
  return parts.map((part, index) => {
    const mine = part.items.items.map((item) => messageOf.get(item.id)!).sort(byTs);
    const people: PersonMention[] = [];
    const added = new Set<string>();
    // One entry per person and role: someone who posted and was also mentioned carries both.
    const add = (id: string, role: "participant" | "mentioned"): void => {
      const key = `${role}:${id}`;
      if (added.has(key) || isBotUser(id)) return;
      added.add(key);
      people.push(person(id, role));
    };
    for (const m of mine) if (m.user) add(m.user, "participant");
    for (const m of mine) for (const id of mentionedUserIds(m.text)) add(id, "mentioned");
    const threadOrder: string[] = [];
    for (const m of mine) if (!threadOrder.includes(threadKey(m))) threadOrder.push(threadKey(m));
    const selfMessages = mine.filter(fromSelf);
    const lastMessage = mine[mine.length - 1];
    const opener = mine.find((m) => !isReply(m)) ?? mine[0];
    return {
      providerId: ids.providerId,
      sourceId: ids.sourceId,
      externalId: part.externalId,
      title: partTitle(index + 1, parts.length),
      content: part.content,
      contentHash: computeContentHash(part.content),
      items: part.items,
      ...(part.continuation ? { continuation: part.continuation } : {}),
      metadata: {
        documentType: "conversation",
        sourceUrl: permalink(identity, conversation.id, opener.ts, opener.thread_ts),
        people,
        extra: {
          workspaceName: identity.team,
          connectionMode: ids.session ? "session" : "official",
          conversationName: conversationLabel,
          conversationKind: conversationKind(conversation),
          messageCount: mine.length,
          isGroup: !conversation.is_im,
          participants: people.flatMap((p) => (p.role === "participant" && p.name ? [p.name] : [])),
          date: day,
          direction: selfMessages.length === 0 ? "received" : "sent",
          selfMessageCount: selfMessages.length,
          lastMessageFromSelf: fromSelf(lastMessage),
          ...(selfMessages.length
            ? {
                lastSelfMessageAt: new Date(
                  tsMs(selfMessages[selfMessages.length - 1].ts),
                ).toISOString(),
              }
            : {}),
          workspaceId: identity.team_id,
          channelId: conversation.id,
          threadTs: threadOrder,
          // Judged by the thread's newest known message, whichever day it was written on.
          unansweredThreadTs: threadOrder.filter((key) => !fromSelf(threadLast.get(key)!)),
          latestTs: lastMessage.ts,
        },
      },
      sourceCreatedAt: new Date(tsMs(mine[0].ts)).toISOString(),
      sourceUpdatedAt: new Date(
        mine.reduce((latest, m) => Math.max(latest, tsMs(m.edited?.ts ?? m.ts)), 0),
      ).toISOString(),
    };
  });
}
