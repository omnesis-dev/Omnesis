// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { conversationTitle, type ConversationRow } from "../../library/conversations.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { showConversation } from "../links.js";
import type { App } from "../../app/app.js";

/** The library's conversations, for the sidebar. */
export function conversationsSection(app: App): UiNode {
  const { conversations } = app.library;
  const { rows, query, failed, changeFailed, moreFailed } = conversations;
  return ui.navSection(
    {
      name: "sidebar-conversations-search",
      title: "Conversations",
      query,
      searchLabel: "Search conversations",
      busy: conversations.busy,
      onSearch: (text) => conversations.search(text),
      onReachEnd: () => void conversations.loadMore(),
    },
    changeFailed &&
      ui.text({
        name: "sidebar-conversations-failure",
        text: "That change couldn’t be saved. Try again.",
        style: "caption",
        tone: "danger",
      }),
    !rows && !failed && ui.skeleton({ key: "loading", shape: "rows", count: 3 }),
    (failed || rows?.length === 0) &&
      ui.text({
        name: "sidebar-conversations-empty",
        text: failed ? "History unavailable" : query.trim() ? "No matches" : "No conversations yet",
        tone: "secondary",
      }),
    rows?.map((row) => conversationItem(app, row)),
    moreFailed &&
      ui.button({
        name: "sidebar-conversations-more",
        title: "Load Older Conversations",
        style: "flat",
        onActivate: () => void conversations.loadMore(),
      }),
  );
}

function conversationItem(app: App, row: ConversationRow): UiNode {
  const { conversations } = app.library;
  const pinned = row.pinned === true;
  const open = conversations.open === row.id;
  return ui.conversationItem({
    name: `sidebar-conversation-${row.id}`,
    title: conversationTitle(row),
    selected: open && app.nav.place === "ask",
    pinned,
    // The conversation in front has been read.
    unread: row.unread === true && !open,
    busy: conversations.isWorking(row.id),
    menu: [
      pinned
        ? { id: "pin", title: "Unpin", symbol: "unpin" }
        : { id: "pin", title: "Pin", symbol: "pin" },
      // The library keeps the conversation of the morning brief.
      ...(row.origin?.kind === "daily_brief"
        ? []
        : [{ id: "delete", title: "Delete…", symbol: "delete", destructive: true } as const]),
    ],
    onActivate: () => showConversation(app, row.id),
    onMenu: (choice) => {
      // A refused change shows in the list.
      const work = choice === "pin" ? conversations.pin(row.id, !pinned) : remove(app, row);
      work.catch(() => undefined);
    },
  });
}

async function remove(app: App, row: ConversationRow): Promise<void> {
  const { conversations } = app.library;
  const agreed = await app.nav.confirm({
    title: `Delete “${conversationTitle(row)}”?`,
    message: "This conversation is deleted from your library on every device.",
    action: "Delete",
    destructive: true,
    name: "sidebar-conversation-delete-confirm",
  });
  if (!agreed) return;
  await conversations.delete(row.id);
  if (conversations.open === row.id) app.nav.show("ask");
}
