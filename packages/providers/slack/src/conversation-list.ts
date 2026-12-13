// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The conversations of a Slack account as a filter offers them.
 *
 * A day document carries its conversation's id in {@link SLACK_CONVERSATION_FIELD}.
 * The names live here: every channel, private channel, direct message and
 * group message the account is a member of, archived ones included, since
 * their days stay in the index.
 */

import { cleanPersonName } from "@omnesis/core";
import type { FilterListItem } from "@omnesis/types";
import type { Conversation, SlackUser } from "./types.js";

/** Profile path of the conversation a day document belongs to. */
export const SLACK_CONVERSATION_FIELD = "extra.channelId";

/**
 * One item per conversation. A channel is named as Slack names it; a direct
 * message has no name of its own and is named after the other person, as its
 * documents are, by id only when the people listing does not know them.
 */
export function slackConversationItems(
  conversations: readonly Conversation[],
  users: readonly SlackUser[],
): FilterListItem[] {
  const byId = new Map(users.map((user) => [user.id, user]));
  const personName = (id: string): string =>
    cleanPersonName(byId.get(id)?.profile?.display_name) ??
    cleanPersonName(byId.get(id)?.profile?.real_name) ??
    cleanPersonName(byId.get(id)?.name) ??
    id;
  const seen = new Set<string>();
  const items: FilterListItem[] = [];
  for (const conversation of conversations) {
    if (seen.has(conversation.id)) continue;
    seen.add(conversation.id);
    const label =
      conversation.name ?? (conversation.user ? personName(conversation.user) : conversation.id);
    items.push({ id: conversation.id, label });
  }
  return items;
}
