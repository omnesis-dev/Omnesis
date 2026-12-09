// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createSourceFilterListTables } from "./repositories/SourceFilterListRepository.js";
import type { Db } from "./types.js";

/** Picker equivalence never changes an existing saved filter's exact ids. */
export function addFilterListEquivalence(db: Db): void {
  createSourceFilterListTables(db);
  const present = db
    .prepare("SELECT 1 FROM pragma_table_info('source_filter_items') WHERE name = 'equivalent_to'")
    .get();
  if (!present) {
    db.exec("ALTER TABLE source_filter_items ADD COLUMN equivalent_to TEXT");
    // A collector may already have sent equivalence to an older gateway that
    // ignored it. Ask for fresh lists without resetting any source cursor.
    db.exec("UPDATE source_filter_lists SET digest = ''");
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_source_filter_items_equivalent
    ON source_filter_items(source_id, field, device_id, generation, equivalent_to, item_id)`);
}
