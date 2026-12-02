// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Running position of a multi-page sync cycle, carried in a cursor's
 * `cycleProcessed` beside its pinned `cycleQueueTotal`.
 *
 * A page that reports `total` reports `processed` as the cycle's running
 * position: the rows read from the store by every page of the cycle so far,
 * this one included. Both fields are written only while the cycle continues
 * (`hasMore`), so a cycle that ends leaves neither behind and the next one
 * counts from zero.
 */

/**
 * Rows the current cycle read before this page. `cycleContinues` is true
 * exactly when the page reuses the cursor's pinned `cycleQueueTotal`; a new
 * cycle starts from 0. A missing or malformed stored value counts as 0
 * rather than invalidating the cursor.
 */
export function cycleProcessedBefore(cycleContinues: boolean, stored: unknown): number {
  if (!cycleContinues) return 0;
  return typeof stored === "number" && Number.isFinite(stored) && stored > 0
    ? Math.floor(stored)
    : 0;
}

/** The cycle's running position after this page, never past `total`. */
export function cycleProcessedAfter(before: number, rowsRead: number, total: number): number {
  return Math.min(before + rowsRead, total);
}
