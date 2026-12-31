// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * What the Beeper source persists between runs, kept per Beeper account: the
 * newest chat activity a finished walk covered and the activity of each chat
 * inside the late-arrival window (so an unchanged chat there is not read
 * again), and how many documents each day too long for one was written as;
 * and, while a cycle is running, where its walk's listing stands and
 * which chats it has still to read, then which chat-days' files.
 *
 * `rebootstrap` is the answer to a value this build cannot read. Beeper keeps
 * the chats, and a re-walk re-renders the same chat-days under the same ids,
 * so a discarded cursor costs local requests, not data.
 */

import { z } from "zod";
import { DOCUMENT_CONTINUATION_MAX_PARTS } from "@omnesis/types";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const chatRefSchema = z.object({
  chatId: z.string().min(1),
  activityAt: z.number(),
});

/** One account's walk of its own chat list. */
const walkSchema = z.object({
  /** The Beeper account being walked. */
  account: z.string().min(1),
  /** Chats with activity at or below this are out of this walk's reach. */
  floor: z.number(),
  /** Newest activity this walk has listed; the account's watermark once it finishes. */
  target: z.number(),
  /**
   * Whether the account's recent messages still have pages to search. A walk
   * that starts from a watermark searches them before listing chats, since a
   * reply posted only in a thread leaves its chat's activity where it was.
   */
  searching: z.boolean().optional(),
  /** The cursor for the next (older) page of the message search. */
  searchCursor: z.string().optional(),
  /** Pages of the message search read so far this walk. */
  searchPages: z.number().int().nonnegative().optional(),
  /**
   * Newest message the search found in each chat, by chat id, for the chats
   * the listing has not reached yet. Queued once the listing ends.
   */
  searched: z.record(z.string(), z.number()).optional(),
  /** Whether the chat list still has pages to walk. */
  listing: z.boolean(),
  /** Whether this walk also enrols the files of the chats it reads. */
  files: z.boolean().optional(),
  /** The cursor for the next (older) page of the chat list. */
  listCursor: z.string().optional(),
  /** Chats listed or found by the search and still to read. */
  pending: z.array(chatRefSchema),
  /** Activity of every chat this walk has read or found unchanged, by chat id. */
  seen: z.record(z.string(), z.number()),
});

const passSchema = z.object({
  /**
   * Accounts still to walk this cycle, as cursors written by an earlier build
   * carry it. Read only to resume such a cycle; never written.
   */
  queue: z.array(z.string()).optional(),
  /** The walk in progress; absent before it starts and once it is done. */
  walk: walkSchema.optional(),
  /**
   * The chat-days whose files are read next. Named before they are read, so a
   * page that never reached the gateway is rendered again from what was read.
   */
  filesOf: z.object({ chatId: z.string().min(1), days: z.array(z.string()).min(1) }).optional(),
  /** Files read this cycle after its walk, for the cycle's cap. */
  filesRead: z.number().int().nonnegative().optional(),
  /** Whether this cycle's walk has finished. */
  walked: z.boolean().optional(),
  /** Rows and messages this cycle could not read, for the cycle's report. */
  skipped: z.number().int().nonnegative(),
  /** Chats whose history ran past the page cap, for the cycle's report. */
  truncated: z.number().int().nonnegative(),
});

/** What is remembered of one account between cycles. */
const accountStateSchema = z.object({
  /** Newest chat activity a finished walk of this account covered. */
  watermark: z.number().optional(),
  /**
   * Whether a walk of the whole history window has enrolled the files sent in
   * these chats. Absent from a cursor that predates them, or that was walked
   * while the host read none: the next walk then goes over the window again.
   */
  files: z.boolean().optional(),
  /** Activity of the chats inside the late-arrival window when that walk finished. */
  recent: z.record(z.string(), z.number()).optional(),
  /**
   * How many documents each chat-day written as more than one holds, by the
   * day's own external id. A day that fits one document is not listed. Read
   * only to name every document of a day whose messages were all deleted.
   */
  split: z
    .record(z.string(), z.number().int().min(2).max(DOCUMENT_CONTINUATION_MAX_PARTS))
    .optional(),
});

const cursorSchema = z.object({
  v: z.literal(1),
  /**
   * One entry per Beeper account, by account id. Each network connected in
   * Beeper keeps its own watermark, because a network can be connected long
   * after the others and arrives with history older than theirs.
   */
  accounts: z.record(z.string(), accountStateSchema).optional(),
  pass: passSchema.optional(),
});

export type BeeperCursor = z.infer<typeof cursorSchema>;
export type BeeperPass = z.infer<typeof passSchema>;
export type BeeperWalk = z.infer<typeof walkSchema>;

export function decodeBeeperCursor(value: unknown): BeeperCursor | null {
  const parsed = cursorSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const beeperStateSpec: SourceStateSpec<BeeperCursor> = {
  version: 1,
  decode: decodeBeeperCursor,
  onUnreadable: "rebootstrap",
  maxBytes: 1_000_000,
};
