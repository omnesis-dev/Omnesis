// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether the gateway maintains what source filters read: the filter rows of
 * every record (`filter-values.ts`), the search index's copy of them
 * (`indexer/filter-copy.ts`), the stamped source version of a re-read record
 * and the lists collectors publish for a source's filterable fields.
 *
 * That work costs a pass over the whole corpus and a little on every write,
 * so it runs only while it can be used: while the owner has turned on source
 * filters in Omnesis Lab, or while any saved filter exists, since a saved
 * filter stays in force after the Lab opt-in is turned off.
 *
 * The answer is kept in a one-row table so that the SQL triggers on
 * `documents` and the indexer worker read the same thing. Each time it turns
 * on, the generation rises and every account's filter rows and index copy are
 * cut again from the start: what was written while it was off was never cut,
 * and until a pass finishes readers decide from the records themselves.
 */

import { labFeatureEnabled } from "../lab/store.js";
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

function savedFilterExists(db: Db): boolean {
  return (
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'access_scope_policy_sources'",
      )
      .get() !== undefined &&
    db.prepare("SELECT 1 FROM access_scope_policy_sources LIMIT 1").get() !== undefined
  );
}

/**
 * Turn indexing on or off to match the Lab opt-in and the saved filters.
 * Run on the writer at startup and whenever a Lab choice changes.
 */
export function reconcileSourceFilterIndexing(db: Db): SourceFilterIndexingState {
  return db.transaction(() => {
    const wanted = labFeatureEnabled(db, "sourceFilters") || savedFilterExists(db);
    const current = sourceFilterIndexingState(db);
    if (wanted === current.active) return current;
    const next = { active: wanted, generation: current.generation + (wanted ? 1 : 0) };
    if (wanted) {
      // Every account is cut again from its first record. Its state stays,
      // so the pass still finds the rows of an account removed meanwhile.
      db.prepare(
        "UPDATE document_filter_value_sources SET declaration = '', pending_after = NULL",
      ).run();
    }
    db.prepare(
      `INSERT INTO source_filter_indexing (id, active, generation) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET active = excluded.active, generation = excluded.generation`,
    ).run(Number(next.active), next.generation);
    return next;
  })();
}
