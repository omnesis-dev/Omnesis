// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What quo-calls persists between runs.
 *
 * The walk is the one quo-messages keeps (see `state.ts`): a watermark, the
 * ids emitted in the re-read overlap below it, and a newest-first walk in
 * progress. A call adds one thing a text does not have: parts that arrive
 * after it ends. Its summary, its transcript and its voicemail's transcript
 * are written minutes later, so a call indexed before they exist is kept in
 * `pending` and read again until they arrive or the look-back window passes.
 */

import { z } from "zod";
import { DOCUMENT_CONTINUATION_MAX_PARTS } from "@omnesis/types";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const instant = z.string().refine((v) => Number.isFinite(Date.parse(v)), "not a timestamp");

const boundarySchema = z.object({
  at: instant,
  ids: z.array(z.string().min(1)),
});

const recentSchema = z.array(z.object({ id: z.string().min(1), at: instant }));

/** A call indexed while a part of it was still being written. */
const pendingSchema = z.object({
  /** The call id (`AC…`). */
  id: z.string().min(1),
  /** The call's `createdAt`; the look-back window is measured from it. */
  at: instant,
  /** A hash of what was last emitted for it, so an unchanged re-read emits nothing. */
  hash: z.string().min(1),
  /** How many documents that was, when the call took more than one. */
  parts: z.number().int().min(2).max(DOCUMENT_CONTINUATION_MAX_PARTS).optional(),
});
export type QuoPendingCall = z.infer<typeof pendingSchema>;

const cursorSchema = z.object({
  v: z.literal(1),
  watermark: boundarySchema.optional(),
  recent: recentSchema.optional(),
  walk: z
    .object({
      floor: instant.optional(),
      top: boundarySchema.optional(),
      below: boundarySchema.optional(),
      recent: recentSchema.optional(),
    })
    .optional(),
  /** Calls to read again for a summary, transcript or voicemail still being written. */
  pending: z.array(pendingSchema).optional(),
});
export type QuoCallsCursor = z.infer<typeof cursorSchema>;

export const quoCallsStateSpec: SourceStateSpec<QuoCallsCursor> = {
  version: 1,
  decode(value: unknown): QuoCallsCursor | null {
    const parsed = cursorSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  },
  /**
   * Quo keeps the call history the API lists, so a discarded bookmark costs
   * one bounded re-read whose upserts land on the same call ids.
   */
  onUnreadable: "rebootstrap",
  // Two instants with their ids, the overlap's ids, and at most a day's calls pending.
  maxBytes: 1_000_000,
};
