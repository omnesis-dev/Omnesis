// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Fresh daily membership reads let repeated-absence policies settle quiet deletions. */
export const APPLE_SNAPSHOT_REFRESH_MS = 24 * 60 * 60_000;

export function snapshotRefreshDue(lastListedAt: number | undefined, now: number): boolean {
  return (
    lastListedAt === undefined ||
    !Number.isFinite(lastListedAt) ||
    now < lastListedAt ||
    now - lastListedAt >= APPLE_SNAPSHOT_REFRESH_MS
  );
}
