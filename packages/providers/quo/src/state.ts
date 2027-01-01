// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What quo-messages persists between runs.
 *
 * Quo lists messages newest first and filters them by an exclusive
 * `createdAt` range, so the bookmark is a pair of instants rather than Quo's
 * own page cursor, which its documentation says not to keep. Each instant
 * carries the ids already emitted at exactly that millisecond: a read resumes
 * one millisecond wide of the instant, so messages sharing it are neither
 * skipped nor emitted twice.
 */

import { z } from "zod";
import type { SourceStateSpec } from "@omnesis/source-sdk";

const instant = z.string().refine((v) => Number.isFinite(Date.parse(v)), "not a timestamp");

const boundarySchema = z.object({
  /** An instant, as an ISO 8601 UTC string with milliseconds. */
  at: instant,
  /** Every message id already emitted whose `createdAt` falls in that millisecond. */
  ids: z.array(z.string().min(1)),
});
export type Boundary = z.infer<typeof boundarySchema>;

/** Messages emitted within the overlap below a watermark, so a re-read skips them. */
const recentSchema = z.array(z.object({ id: z.string().min(1), at: instant }));
export type Recent = z.infer<typeof recentSchema>;

const cursorSchema = z.object({
  v: z.literal(2),
  /**
   * Everything created after the history floor and up to this instant has
   * been emitted, together with the listed ids at the instant itself.
   * Absent until the first walk completes.
   */
  watermark: boundarySchema.optional(),
  /**
   * Every message emitted whose `createdAt` lies within the re-read overlap
   * below the watermark. Quo can list a message after newer ones; the next
   * walk re-reads the overlap and emits only ids not named here.
   */
  recent: recentSchema.optional(),
  /**
   * A newest-first read in progress over everything newer than the watermark
   * (or, on the first sync, newer than `floor`).
   */
  walk: z
    .object({
      /** The first walk's inclusive lower bound, fixed when it starts. */
      floor: instant.optional(),
      /** The newest message this walk emitted; the next watermark. */
      top: boundarySchema.optional(),
      /** The oldest message this walk emitted; the next request reads below it. */
      below: boundarySchema.optional(),
      /** Messages this walk emitted within the overlap below its `top`. */
      recent: recentSchema.optional(),
    })
    .optional(),
  /**
   * Every text emitted that was created at or after this instant has had its
   * files noted to be read. Absent when texts were emitted without.
   */
  filesFrom: instant.optional(),
  /** A newest-first read in progress that only notes the files of texts already emitted. */
  filesPass: z
    .object({
      /** The pass's inclusive lower bound, fixed when it starts. */
      from: instant,
      /** The next request's exclusive upper bound. */
      before: instant.optional(),
    })
    .optional(),
  /** The end of a cycle, when the files that are due are read. */
  files: z
    .object({
      /** Files read this cycle. */
      read: z.number().int().nonnegative(),
      /**
       * The texts the next call emits again with their files. Named before they
       * are read, so a page that never reached the gateway is made again.
       */
      next: z.array(z.object({ id: z.string().min(1), day: z.string().min(1) })),
    })
    .optional(),
  /**
   * Since when Quo has refused the contact names of texts to emit again with
   * their files. Absent while it gives them.
   */
  unnamedSince: instant.optional(),
});
export type QuoCursor = z.infer<typeof cursorSchema>;

export const quoMessagesStateSpec: SourceStateSpec<QuoCursor> = {
  version: 2,
  decode(value: unknown): QuoCursor | null {
    const parsed = cursorSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  },
  migrate: {
    /**
     * Version 2 names the other party from the workspace's Quo contacts. The
     * bookmark is dropped so the history window is walked once more and every
     * text already indexed is re-emitted, with names, onto its own id.
     */
    1: () => ({ v: 2 }),
  },
  /** A bookmark stored without its envelope still says which version wrote it. */
  legacyVersion: (value) => {
    const v = (value as { v?: unknown } | null)?.v;
    return v === 1 || v === 2 ? v : null;
  },
  /**
   * Quo keeps the history the API lists, so a discarded bookmark costs one
   * bounded re-read whose upserts land on the same message ids.
   */
  onUnreadable: "rebootstrap",
  // Two instants, the ids sharing each one's millisecond, and the overlap's ids.
  maxBytes: 1_000_000,
};
