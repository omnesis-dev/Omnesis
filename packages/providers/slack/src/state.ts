// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

import { z } from "zod";
import { conversationSchema, tsSchema } from "./types.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const cursorSchema = z.object({
  v: z.literal(1),
  startedAt: z.number().int(),
  lastDeepAt: z.number().int().optional(),
  channels: z.record(
    z.string(),
    z.object({
      newest: tsSchema.optional(),
      through: z.string().datetime().optional(),
      complete: z.boolean().optional(),
      /** Every day is rendered with each reply on the day it was written. */
      repliesOnOwnDay: z.boolean().optional(),
      /** Days still to render again before that holds, newest first. */
      relayout: z.array(z.string().date()).optional(),
      /** The files of every stored day are known to the file reader. */
      files: z.boolean().optional(),
    }),
  ),
  pending: z
    .object({
      cut: z.number().int(),
      deep: z.boolean(),
      queue: z.array(conversationSchema),
      day: z.string().datetime().optional(),
      /** The cycle's work on shared files, which follows once `queue` is empty. */
      files: z
        .object({
          /** Files read so far. */
          read: z.number().int().nonnegative(),
          /** Conversations stored before their files were read, still to go over. */
          walk: z.array(z.string()).optional(),
          /** Days of the first of them left to go over, oldest first. */
          days: z.array(z.string().date()).optional(),
          /** Slack did not let this sign-in look up a file. */
          refused: z.boolean().optional(),
          /**
           * The days whose files the next page reads. Named before they are
           * read, so a page that never reached the gateway is rendered again.
           */
          next: z.object({ chatId: z.string(), days: z.array(z.string().date()) }).optional(),
        })
        .optional(),
    })
    .optional(),
});
export type SlackCursor = z.infer<typeof cursorSchema>;
export const slackStateSpec: SourceStateSpec<SlackCursor> = {
  version: 1,
  decode: (value) => {
    const r = cursorSchema.safeParse(value);
    return r.success ? r.data : null;
  },
  onUnreadable: "stop",
  maxBytes: 2_000_000,
};
