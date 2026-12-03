// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * Preserve service attribution without rebuilding the referenced approvals
 * table to widen the existing resolved_by CHECK. A hook resolution keeps
 * resolved_by null and sets this flag; older attribution remains unchanged.
 */
export function addApprovalHookAttribution(db: Db): void {
  const columns = db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all("subscription_approvals");
  if (columns.length === 0 || columns.some((column) => column.name === "resolved_by_hook")) return;
  db.exec(
    "ALTER TABLE subscription_approvals ADD COLUMN resolved_by_hook INTEGER NOT NULL DEFAULT 0 CHECK (resolved_by_hook IN (0, 1))",
  );
}
