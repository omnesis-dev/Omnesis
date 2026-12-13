// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { addFilterListEquivalence } from "./migration-filter-list-equivalence.js";
import { createSourceFilterListTables } from "./repositories/SourceFilterListRepository.js";

test("upgrades existing lists, requests republication once and preserves all old ids", () => {
  const db = new Database(":memory:");
  try {
    createSourceFilterListTables(db);
    db.exec("ALTER TABLE source_filter_items DROP COLUMN equivalent_to");
    db.exec(`INSERT INTO source_filter_lists (source_id, field, device_id, generation, digest, item_count, published_at)
      VALUES ('ledger:demo', 'extra.chatId', '', 1, 'old-digest', 1, 1);
      INSERT INTO source_filter_items (source_id, field, device_id, generation, item_id, label)
      VALUES ('ledger:demo', 'extra.chatId', '', 1, 'old-chat', 'Workshop');`);
    addFilterListEquivalence(db);
    expect(db.prepare("SELECT item_id, equivalent_to FROM source_filter_items").all()).toEqual([
      { item_id: "old-chat", equivalent_to: null },
    ]);
    expect(db.prepare("SELECT digest FROM source_filter_lists").get()).toEqual({ digest: "" });
    db.exec("UPDATE source_filter_lists SET digest = 'new-digest'");
    addFilterListEquivalence(db);
    expect(db.prepare("SELECT digest FROM source_filter_lists").get()).toEqual({
      digest: "new-digest",
    });
  } finally {
    db.close();
  }
});
