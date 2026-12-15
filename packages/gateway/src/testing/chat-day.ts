// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * An invented day of a chat, as a source that declares items would send it:
 * one document whose body is a header no item owns and one line per message,
 * with the item declaration built alongside so its offsets describe the body.
 */

import {
  ItemizedText,
  type DocumentContinuation,
  type DocumentInput,
  type DocumentItemFacts,
} from "@omnesis/types";

/** One message of the day. */
export interface ChatDayMessage {
  readonly id: string;
  /** When it was written, ISO 8601. */
  readonly at: string;
  /** The name the chat shows for its author; `null` for a line nobody wrote. */
  readonly name: string | null;
  /** The author's words; `null` for an item that has none, such as a join notice. */
  readonly words: string | null;
  /** Anything else the item declares: identifiers, flags, the item it answers. */
  readonly facts?: Partial<DocumentItemFacts>;
}

export interface ChatDay {
  readonly sourceId: string;
  readonly externalId: string;
  readonly messages: readonly ChatDayMessage[];
  readonly continuation?: DocumentContinuation;
  readonly metadata?: Record<string, unknown>;
}

/** The document a chat source sends for one day. */
export function chatDay(day: ChatDay): DocumentInput {
  const out = new ItemizedText();
  out.append("# Team chat\n\nThis header is nobody's message.\n\n");
  day.messages.forEach((message, index) => {
    if (index > 0) out.append("\n");
    out.item(
      {
        id: message.id,
        at: message.at,
        ...(message.name === null ? {} : { author: { name: message.name } }),
        ...message.facts,
      },
      (writer) => {
        writer.append(`**${message.at.slice(11, 16)}** ${message.name ?? "system"}: `);
        if (message.words !== null) writer.text(message.words);
        else writer.append("joined the chat");
      },
    );
  });
  const { content, items } = out.finish();
  return {
    providerId: day.sourceId.split(":")[0] as DocumentInput["providerId"],
    sourceId: day.sourceId as DocumentInput["sourceId"],
    externalId: day.externalId,
    title: day.externalId,
    content,
    contentHash: `hash:${content}`,
    metadata: day.metadata ?? {},
    sourceCreatedAt: day.messages[0]?.at ?? "2026-03-02T08:00:00.000Z",
    sourceUpdatedAt: day.messages.at(-1)?.at ?? "2026-03-02T08:00:00.000Z",
    items,
    ...(day.continuation ? { continuation: day.continuation } : {}),
  };
}
