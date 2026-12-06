// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { pendingSourcePageCodec } from "../json-columns.js";
import {
  scheduleMembershipInventoryCleanup,
  membershipInventoryNeedsReconcile,
} from "./MembershipInventoryRepository.js";
import { getWipeEpoch } from "./SyncStateRepository.js";
import type { Db } from "../types.js";

export interface PendingSourcePage {
  id: string;
  payload: Record<string, unknown>;
  cursorCommitted: boolean;
}
export interface PreparePendingSourcePage {
  sourceId: string;
  cursorRow: string;
  deviceId: string;
  writeEpoch: number;
  id: string;
  payload: Record<string, unknown>;
}

export function getPendingSourcePage(
  db: Db,
  sourceId: string,
  cursorRow: string,
): PendingSourcePage | null {
  const row = db
    .prepare<
      [string, string],
      {
        page_id: string;
        payload_json: string;
        cursor_committed: number;
      }
    >(
      "SELECT page_id, payload_json, cursor_committed FROM pending_source_pages WHERE source_id = ? AND cursor_row = ?",
    )
    .get(sourceId, cursorRow);
  return row
    ? {
        id: row.page_id,
        payload: pendingSourcePageCodec.parse(row.payload_json),
        cursorCommitted: row.cursor_committed === 1,
      }
    : null;
}

/** A restarted attempt adopts the exact page; it never replaces partial work. */
export function preparePendingSourcePage(
  db: Db,
  args: PreparePendingSourcePage,
): PendingSourcePage | null {
  return db.transaction(() => {
    if (getWipeEpoch(db, args.sourceId, args.cursorRow) !== args.writeEpoch) return null;
    db.prepare(
      `INSERT OR IGNORE INTO pending_source_pages
      (source_id, cursor_row, prepared_by, page_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      args.sourceId,
      args.cursorRow,
      args.deviceId,
      args.id,
      pendingSourcePageCodec.serialize(args.payload),
      Date.now(),
    );
    return getPendingSourcePage(db, args.sourceId, args.cursorRow);
  })();
}

export function acknowledgePendingSourcePage(
  db: Db,
  args: Omit<PreparePendingSourcePage, "payload">,
): boolean {
  return db.transaction(() => {
    if (getWipeEpoch(db, args.sourceId, args.cursorRow) !== args.writeEpoch) return false;
    const pending = getPendingSourcePage(db, args.sourceId, args.cursorRow);
    const inventory = (
      pending?.payload.result as { inventoryPage?: { id?: string; seal?: true } } | undefined
    )?.inventoryPage;
    if (pending?.id === args.id && pending.cursorCommitted && inventory?.seal && inventory.id) {
      if (membershipInventoryNeedsReconcile(db, args.sourceId, inventory.id)) return false;
      scheduleMembershipInventoryCleanup(db, args.sourceId, inventory.id);
    }
    return (
      db
        .prepare(
          `DELETE FROM pending_source_pages WHERE source_id = ? AND cursor_row = ?
      AND page_id = ? AND cursor_committed = 1`,
        )
        .run(args.sourceId, args.cursorRow, args.id).changes > 0
    );
  })();
}

/**
 * Discard a page the gateway refused as invalid, while its cursor is still
 * uncommitted. What it already wrote is what the next fetch from the same
 * cursor writes again: analytics rows and, for a page too large for one
 * transaction, its earlier document chunks are upserts, and its tombstones
 * reflect the source at fetch time. Snapshot evidence counts only after the
 * cursor commits, so none of it is lost or forged. This makes the page
 * at-least-once rather than exactly-once, the same as a collector stopping
 * before it prepared the page. A committed page is never discarded: its
 * remaining work must finish exactly as recorded.
 */
export function abandonPendingSourcePage(
  db: Db,
  args: Omit<PreparePendingSourcePage, "payload">,
): boolean {
  return db.transaction(() => {
    if (getWipeEpoch(db, args.sourceId, args.cursorRow) !== args.writeEpoch) return false;
    return (
      db
        .prepare(
          `DELETE FROM pending_source_pages WHERE source_id = ? AND cursor_row = ?
      AND page_id = ? AND cursor_committed = 0`,
        )
        .run(args.sourceId, args.cursorRow, args.id).changes > 0
    );
  })();
}

/** Used by explicit resets, never by claiming a new attempt after a failure. */
export function clearPendingSourcePages(db: Db, sourceId: string, cursorRow?: string): void {
  if (cursorRow === undefined)
    db.prepare("DELETE FROM pending_source_pages WHERE source_id = ?").run(sourceId);
  else
    db.prepare("DELETE FROM pending_source_pages WHERE source_id = ? AND cursor_row = ?").run(
      sourceId,
      cursorRow,
    );
}

/** Metadata-only replay check: a committed journal is never abandoned for changed parameters. */
export function pendingSourcePageIsCommitted(
  db: Db,
  sourceId: string,
  cursorRow: string,
  id: string,
): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM pending_source_pages WHERE source_id=? AND cursor_row=? AND page_id=? AND cursor_committed=1",
      )
      .get(sourceId, cursorRow, id) !== undefined
  );
}
