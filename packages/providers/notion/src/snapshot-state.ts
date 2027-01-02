// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * When the Notion sources read everything again, and when they tell the
 * gateway all that exists. Shared so the two cannot drift apart.
 */

/**
 * Taken off the time of the last pass before Notion is asked for what was
 * edited since. An edit time names only the minute, so an exact time would miss
 * an edit made in the same one.
 */
export const INCREMENTAL_MARGIN_MS = 2 * 60 * 1000;

/** How often everything is read again, and named to the gateway as existing. */
export const SNAPSHOT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * How often everything is named to the gateway while something Omnesis knew is
 * no longer found. The gateway deletes what several snapshots in a row leave
 * out for long enough, so they come more often then.
 */
export const MISSING_SNAPSHOT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function isSnapshotDue(last: string | undefined, intervalMs: number, now = Date.now()) {
  return !last || now - Date.parse(last) >= intervalMs;
}
