// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 John Randall

/**
 * What the Beeper source persists between runs: the newest chat activity a
 * finished cycle covered, the activity of each chat inside the late-arrival
 * window (so an unchanged chat there is not read again), and, while a cycle is
 * running, where its listing stands and which chats it has still to read.
 *
 * `rebootstrap` is the answer to a value this build cannot read. Beeper keeps
 * the chats, and a re-walk re-renders the same chat-days under the same ids,
 * so a discarded cursor costs local requests, not data.
 */

import { z } from "zod";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const chatRefSchema = z.object({
  chatId: z.string().min(1),
  activityAt: z.number(),
});

const passSchema = z.object({
  /** Chats with activity at or below this are out of this cycle's reach. */
  floor: z.number(),
  /** Newest activity this cycle has listed; the watermark once it finishes. */
  target: z.number(),
  /** Whether the chat list still has pages to walk. */
  listing: z.boolean(),
  /** The cursor for the next (older) page of the chat list. */
  listCursor: z.string().optional(),
  /** Chats listed and still to read. Never more than one list page. */
  pending: z.array(chatRefSchema),
  /** Activity of every chat this cycle has read or found unchanged, by chat id. */
  seen: z.record(z.string(), z.number()),
  /** Rows and messages this cycle could not read, for the cycle's report. */
  skipped: z.number().int().nonnegative(),
  /** Chats whose history ran past the page cap, for the cycle's report. */
  truncated: z.number().int().nonnegative(),
});

const cursorSchema = z.object({
  v: z.literal(1),
  watermark: z.number().optional(),
  /** Activity of the chats inside the late-arrival window when the last cycle finished. */
  recent: z.record(z.string(), z.number()).optional(),
  pass: passSchema.optional(),
});

export type BeeperCursor = z.infer<typeof cursorSchema>;
export type BeeperPass = z.infer<typeof passSchema>;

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
