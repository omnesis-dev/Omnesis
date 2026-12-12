// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether the gateway maintains what source filters read: the filter rows of
 * every record (`filter-values.ts`), the search index's copy of them
 * (`indexer/filter-copy.ts`), the stamped source version of a re-read record
 * and the lists collectors publish for a source's filterable fields.
 *
 * Existing local records are prepared in the background without requesting a provider resync.
 * The answer is kept in a one-row table so that the SQL triggers on
 * `documents` and the indexer worker read the same thing. Each time it turns
 * on, the generation rises and every account's filter rows and index copy are
 * cut again from the start: what was written while it was off was never cut,
 * and until a pass finishes readers decide from the records themselves.
 */

import type { Db } from "../data/types.js";

export function createSourceFilterIndexingTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS source_filter_indexing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    generation INTEGER NOT NULL
  )`);
}

/** SQL true while indexing is on, for a trigger's WHEN clause. */
export const SOURCE_FILTER_INDEXING_ACTIVE_SQL =
  "EXISTS (SELECT 1 FROM source_filter_indexing WHERE id = 1 AND active = 1)";

export interface SourceFilterIndexingState {
  active: boolean;
  generation: number;
}

export function sourceFilterIndexingState(db: Db): SourceFilterIndexingState {
  const row = db
    .prepare<[], { active: number; generation: number }>(
      "SELECT active, generation FROM source_filter_indexing WHERE id = 1",
    )
    .get();
  return { active: row?.active === 1, generation: row?.generation ?? 0 };
}

export function sourceFilterIndexingActive(db: Db): boolean {
  return sourceFilterIndexingState(db).active;
}

/** Activate once at startup, including upgrades from an inactive index. */
export function reconcileSourceFilterIndexing(db: Db): SourceFilterIndexingState {
  return db.transaction(() => {
    const current = sourceFilterIndexingState(db);
    if (current.active) return current;
    const next = { active: true, generation: current.generation + 1 };

    // Every account is cut again from its first record. Its state stays,
    // so the pass still finds the rows of an account removed meanwhile.
    db.prepare(
      "UPDATE document_filter_value_sources SET declaration = '', pending_after = NULL",
    ).run();
    db.prepare(
      `INSERT INTO source_filter_indexing (id, active, generation) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET active = excluded.active, generation = excluded.generation`,
    ).run(Number(next.active), next.generation);
    return next;
  })();
}
