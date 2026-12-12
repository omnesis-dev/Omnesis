// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/** Rebuild filter projections with the identifier reader's explicit revision. */
export function invalidateFilterIdentifierProjections(db: Db): void {
  const present = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_filter_value_sources'",
    )
    .get();
  if (!present) return;
  // Header invalidation queues the ordinary bounded rebuild only while
  // filters are active. No document, cursor or posting is scanned here.
  db.exec("UPDATE document_filter_value_sources SET declaration = '' WHERE declaration <> ''");
}
