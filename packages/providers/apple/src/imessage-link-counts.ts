// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Link counts over `chat.db` (see `LinkCounts`): how the iMessage snapshot
 * tells, from Messages' own indexes and without reading a message, that rows
 * below the last synced message were added, removed or changed, and in which
 * months.
 */

import { UNDATED_MONTH, monthOfMessage } from "./imessage-dates.js";
import { NO_LINKS, type LinkCounts } from "./imessage-day-index.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

/** What an attachment adds to `LinkCounts.fileDetails`. */
const FILE_DETAILS = `COALESCE(a.total_bytes, 0) + LENGTH(COALESCE(a.filename, ''))
  + LENGTH(COALESCE(a.mime_type, '')) + LENGTH(COALESCE(a.transfer_name, ''))
  + LENGTH(COALESCE(a.uti, ''))`;

/** Link counts over every message with ROWID ≤ `upTo`. */
export function linkCounts(db: Db, upTo: number): LinkCounts {
  const messages = db
    .prepare(
      `SELECT COUNT(*), TOTAL(message_id), TOTAL(chat_id)
         FROM chat_message_join WHERE message_id <= ?`,
    )
    .raw()
    .get(upTo) as [number, number, number];
  const files = db
    .prepare(
      `SELECT COUNT(*), TOTAL(maj.attachment_id), TOTAL(${FILE_DETAILS})
         FROM message_attachment_join maj
         LEFT JOIN attachment a ON a.ROWID = maj.attachment_id
        WHERE maj.message_id <= ?`,
    )
    .raw()
    .get(upTo) as [number, number, number];
  return [...messages, ...files];
}

/**
 * The same, per UTC month of the message's date, for the messages with
 * `above` < ROWID ≤ `upTo`. A link whose message is gone counts under
 * `UNDATED_MONTH`, so the months always add up to `linkCounts`.
 */
export function monthlyLinkCounts(db: Db, above: number, upTo: number): Record<string, LinkCounts> {
  const months: Record<string, LinkCounts> = {};
  const add = (date: number | null, at: 0 | 3, values: [number, number]) => {
    const month = date === null ? UNDATED_MONTH : monthOfMessage(date);
    const counts = (months[month] ??= [...NO_LINKS]);
    counts[at] += 1;
    counts[at + 1] += values[0];
    counts[at + 2] += values[1];
  };
  const messages = db
    .prepare(
      `SELECT m.date, cmj.message_id, cmj.chat_id FROM chat_message_join cmj
         LEFT JOIN message m ON m.ROWID = cmj.message_id
        WHERE cmj.message_id > ? AND cmj.message_id <= ?`,
    )
    .raw()
    .all(above, upTo) as Array<[number | null, number | null, number | null]>;
  for (const [date, messageId, chatId] of messages) add(date, 0, [messageId ?? 0, chatId ?? 0]);
  const files = db
    .prepare(
      `SELECT m.date, maj.attachment_id, ${FILE_DETAILS} FROM message_attachment_join maj
         LEFT JOIN attachment a ON a.ROWID = maj.attachment_id
         LEFT JOIN message m ON m.ROWID = maj.message_id
        WHERE maj.message_id > ? AND maj.message_id <= ?`,
    )
    .raw()
    .all(above, upTo) as Array<[number | null, number | null, number | null]>;
  for (const [date, attachmentId, details] of files) {
    add(date, 3, [attachmentId ?? 0, details ?? 0]);
  }
  return months;
}
