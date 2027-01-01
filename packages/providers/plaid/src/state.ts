// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a connected Plaid item persists between runs, and what should happen
 * when it cannot be read.
 *
 * Every field but `phase` is optional and none of them grows with the item's
 * history: `transactionsCursor` is a single opaque token Plaid mints and
 * returns on every `/transactions/sync` call, `snapshotDate` /
 * `lastSnapshotDate` are one UTC day each, and the two lists of pending ids are
 * capped (`PLAID_MAX_TRACKED_PENDING`). Losing all of it is cheap:
 *
 * - Balances and holdings are day-folded snapshots (composite PK on
 *   `snapshot_date`), so re-running `snapshot-balances`/`snapshot-holdings`
 *   for today only overwrites today's rows; it cannot reach a prior day's.
 * - `/transactions/sync` is Plaid's own delta cursor. Calling it with no
 *   cursor re-fetches the item's full available history (bounded by the
 *   `days_requested` the item was linked with — no worse than what an
 *   incremental sync already assumes) and the composite-PK
 *   `(item_id, transaction_id)` upsert makes replaying it idempotent. The one
 *   thing a full replay cannot deliver is a removal that happened since the
 *   lost cursor: Plaid lists removals only relative to a cursor.
 *
 * So `onUnreadable: "rebootstrap"` is the right recovery, and declaring `state`
 * makes the outcome a named, logged one instead of being indistinguishable
 * from a genuine first run.
 */

import { isPlaidCursor } from "./types.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";
import type { PlaidCursor } from "./types.js";

export const PLAID_STATE_VERSION = 1;

export const plaidStateSpec: SourceStateSpec<PlaidCursor> = {
  version: PLAID_STATE_VERSION,

  /**
   * The same predicate the source applies to a cursor it is handed, so the
   * shape has one definition rather than two that can drift apart. Every
   * phase returns some subset of the same fields — a mid-`transactions` page
   * (a fresh `transactionsCursor`, `lastSnapshotDate` untouched) decodes
   * exactly like the settled `incremental` shape, so there is nothing
   * settled-vs-partial to special case the way a paging index or an
   * accumulating list would need.
   */
  decode(value: unknown): PlaidCursor | null {
    return isPlaidCursor(value) ? value : null;
  },

  // No `maxBytes`: `transactionsCursor` is one opaque token Plaid replaces
  // wholesale on every call, and the pending-id lists are capped where they grow.

  /** See the module comment: a full replay is idempotent. */
  onUnreadable: "rebootstrap",
};
