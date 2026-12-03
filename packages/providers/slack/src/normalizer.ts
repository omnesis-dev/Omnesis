// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { cleanPersonName, computeContentHash } from "@omnesis/core";
import { conversationKind, mentionedUserIds, permalink, tsMs } from "./types.js";
import type { DocumentInput, PersonMention, ProviderId, SourceId } from "@omnesis/types";
import type { Conversation, Identity, Message, SlackUser } from "./types.js";

export const MAX_CONTENT_CHARS = 200_000;

export function slackLid(workspace: string, user: string): string {
  return `slack:${workspace}-${user}`;
}
const MENTION = /<@([A-Z0-9]+)>/g;
/** Every user id a day's rendering names: authors, mentions and a DM's other person. */
export function referencedUsers(conversation: Conversation, messages: Message[]): string[] {
  const ids = new Set<string>(conversation.is_im && conversation.user ? [conversation.user] : []);
  for (const m of messages) {
    if (m.user) ids.add(m.user);
    for (const match of m.text.matchAll(MENTION)) ids.add(match[1]);
  }
  return [...ids];
}
export function normalizeDay(
  conversation: Conversation,
  day: string,
  messages: Message[],
  users: SlackUser[],
  identity: Identity,
  ids: { providerId: ProviderId; sourceId: SourceId; session?: boolean },
): DocumentInput | null {
  if (!messages.length) return null;
  const byId = new Map(users.map((u) => [u.id, u]));
  const known = (id: string): string | undefined =>
    cleanPersonName(byId.get(id)?.profile?.display_name) ??
    cleanPersonName(byId.get(id)?.profile?.real_name) ??
    cleanPersonName(byId.get(id)?.name);
  // Rendered text needs a label; a person mention leaves an unknown name out instead.
  const name = (id: string): string => known(id) ?? "Slack participant";
  const people: PersonMention[] = [];
  const added = new Set<string>();
  // One entry per person and role: someone who posted and was also mentioned carries both.
  const add = (id: string, role: "participant" | "mentioned"): void => {
    const key = `${role}:${id}`;
    if (added.has(key) || byId.get(id)?.is_bot) return;
    added.add(key);
    const label = known(id);
    people.push({
      ...(label ? { name: label } : {}),
      role,
      lids: [slackLid(identity.team_id, id)],
      ...(byId.get(id)?.profile?.email
        ? { emails: [byId.get(id)!.profile!.email!.trim().toLowerCase()] }
        : {}),
      ...(id === identity.user_id ? { isSelf: true } : {}),
    });
  };
  for (const m of messages) if (m.user) add(m.user, "participant");
  for (const m of messages) for (const id of mentionedUserIds(m.text)) add(id, "mentioned");
  const sorted = [...messages].sort((a, b) => a.ts.localeCompare(b.ts));
  // Replies follow their root, even when they were posted on a later UTC day.
  const roots = sorted.filter((m) => !m.thread_ts || m.thread_ts === m.ts);
  const lines: string[] = [];
  const render = (m: Message): string =>
    `**${new Date(tsMs(m.ts)).toISOString()}** ${m.user ? name(m.user) : "Slack"}: ${m.text.replace(MENTION, (_, id: string) => "@" + name(id))}${(m.files ?? []).map((f) => ` [File: ${f.name ?? "file"}${f.permalink ? " — " + f.permalink : ""}]`).join("")}${m.edited ? " _(edited)_" : ""}`;
  for (const root of roots) {
    lines.push(render(root));
    for (const reply of sorted.filter((m) => m.thread_ts === root.ts && m.ts !== root.ts))
      lines.push("  ↳ " + render(reply));
  }
  const fromSelf = (m: Message): boolean => m.user === identity.user_id;
  const threadOrder: string[] = [];
  const lastInThread = new Map<string, Message>();
  for (const m of sorted) {
    const key = m.thread_ts ?? m.ts;
    if (!lastInThread.has(key)) threadOrder.push(key);
    lastInThread.set(key, m);
  }
  const selfMessages = sorted.filter(fromSelf);
  const lastMessage = sorted[sorted.length - 1];
  // A DM has no name of its own: it is named after the other person, by id only when unknown.
  const conversationLabel =
    conversation.name ??
    (conversation.user ? (known(conversation.user) ?? conversation.user) : conversation.id);
  const title = `${identity.team} · ${conversationLabel} — ${day}`;
  const fullContent = `# ${title}\n\n${lines.join("\n\n")}`;
  const notice = "\n\n_Conversation preview truncated; full messages remain in analytics._";
  const content =
    fullContent.length > MAX_CONTENT_CHARS
      ? fullContent.slice(0, MAX_CONTENT_CHARS - notice.length) + notice
      : fullContent;
  return {
    providerId: ids.providerId,
    sourceId: ids.sourceId,
    externalId: `${conversation.id}:${day}`,
    title,
    content,
    contentHash: computeContentHash(content),
    metadata: {
      documentType: "conversation",
      sourceUrl: permalink(identity, conversation.id, roots[0]?.ts ?? sorted[0].ts),
      people,
      extra: {
        workspaceName: identity.team,
        connectionMode: ids.session ? "session" : "official",
        conversationName: conversationLabel,
        conversationKind: conversationKind(conversation),
        messageCount: messages.length,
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
        unansweredThreadTs: threadOrder.filter((key) => !fromSelf(lastInThread.get(key)!)),
        latestTs: lastMessage.ts,
      },
    },
    sourceCreatedAt: new Date(tsMs(sorted[0].ts)).toISOString(),
    sourceUpdatedAt: new Date(
      messages.reduce((latest, m) => Math.max(latest, tsMs(m.edited?.ts ?? m.ts)), 0),
    ).toISOString(),
  };
}
