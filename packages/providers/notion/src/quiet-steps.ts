// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { StructuredSyncResult, SyncCursor, SyncResult, TableWrite } from "@omnesis/source-sdk";

/** Longest a call keeps going without anything to hand over. */
const QUIET_MS = 60_000;

/**
 * Take steps until one has something to store. A pass that finds nothing new
 * still lists the whole workspace, and the host stores the whole cursor after
 * every step it sees.
 */
export async function skipQuietSteps<
  C extends SyncCursor,
  R extends SyncResult<C> | StructuredSyncResult<C>,
>(
  step: (cursor: C | null) => Promise<R>,
  cursor: C | null,
  signal?: AbortSignal,
  now: () => number = Date.now,
): Promise<R> {
  const until = now() + QUIET_MS;
  let result = await step(cursor);
  while (result.hasMore && !hasNews(result) && now() < until) {
    signal?.throwIfAborted();
    result = await step(result.cursor as C);
  }
  return result;
}

function hasNews(result: SyncResult<SyncCursor> | StructuredSyncResult<SyncCursor>): boolean {
  const written = "analytics" in result ? (result.analytics ?? []) : [];
  const tables = Array.isArray(written)
    ? (written as readonly TableWrite[])
    : [written as TableWrite];
  return (
    (result.documents?.length ?? 0) > 0 ||
    (result.deletedExternalIds?.length ?? 0) > 0 ||
    tables.some(
      (table) => (table.records?.length ?? 0) > 0 || (table.deletedKeys?.length ?? 0) > 0,
    ) ||
    result.presentExternalIds !== undefined ||
    result.presentClaims !== undefined
  );
}
