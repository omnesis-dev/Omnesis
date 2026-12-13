// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The list of chats a Telegram account has, as a filter offers them: each
 * chat's id and the name it is known by.
 *
 * A day document carries its chat's id in `extra.chatId`. The list comes from
 * the archive's chats table, which the dialog listing fills, so it costs no
 * request and no message read.
 */

import type { FilterListItem } from "@omnesis/types";
import type { StoredChat } from "./types.js";

/** Profile path of the chat a day document belongs to. */
export const TELEGRAM_CHAT_FIELD = "extra.chatId";

/**
 * Every chat the archive keeps, except the ones the source is told to skip:
 * their days are removed, so there is nothing of them to filter.
 */
export function listTelegramChats(chats: readonly StoredChat[]): FilterListItem[] {
  return chats
    .filter((chat) => chat.walkState !== "excluded")
    .map((chat) => ({
      id: String(chat.chatId),
      label: chat.title || (chat.username ? `@${chat.username}` : String(chat.chatId)),
    }));
}
