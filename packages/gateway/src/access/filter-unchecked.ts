// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { hasUnreadableFilterIdentifiers } from "./scope-policy.js";
import { filterFieldsFor } from "./filter-fields.js";
import { registerFilterSqlFunctions } from "./filter-people.js";
import { filterValueDeclaration, filterValuesReady } from "./filter-values.js";
import { filterUncheckedRowsSql } from "./filter-value-sql.js";
import { compileSourceFilter, filterVerdictSql } from "./filter-sql.js";
import type { SourceFilter } from "@omnesis/types";
import type { FilterEditorResult } from "./filter-editor-reads.js";
import type { Db } from "../data/types.js";

export interface UncheckedFilterRequest {
  policy: SourceFilter;
  after?: string;
  kind?: "all" | "older" | "unknown";
}

export interface UncheckedFilterRecords {
  sourceId: string;
  items: Array<{ id: string; title: string; reason: "older" | "unknown" }>;
  nextCursor?: string;
}

/** Owner-only inspection of exactly the records the filter cannot judge. Runs on a reader. */
export function readUncheckedFilterRecords(
  db: Db,
  sourceId: string,
  request: UncheckedFilterRequest,
): FilterEditorResult<UncheckedFilterRecords> {
  return db.transaction(() => readUncheckedSnapshot(db, sourceId, request))();
}

function readUncheckedSnapshot(
  db: Db,
  sourceId: string,
  request: UncheckedFilterRequest,
): FilterEditorResult<UncheckedFilterRecords> {
  if (request.policy.sourceId !== sourceId) return { ok: false, error: "invalid-filter" };
  const fields = filterFieldsFor(db, sourceTypeOf(sourceId));
  const compiled = compileSourceFilter(request.policy, fields);
  if (compiled.unusable !== null && !hasUnreadableFilterIdentifiers(request.policy))
    return { ok: false, error: "invalid-filter" };
  registerFilterSqlFunctions(db);
  const verdict = filterVerdictSql(compiled, { row: "d" });
  const kinds = request.kind === "older" ? "'O'" : request.kind === "unknown" ? "'U'" : "'O','U'";
  const values = filterValueDeclaration(fields);
  const candidates = filterValuesReady(db, sourceId, values)
    ? filterUncheckedRowsSql(compiled, values)
    : null;
  const rows = candidates
    ? db
        .prepare<Array<string | number>, { id: string; title: string; verdict: string }>(
          `SELECT q.id, d.title, q.verdict FROM (${candidates.sql}) q
          CROSS JOIN documents d ON d.rowid = q.seq
          WHERE q.id > ? AND q.verdict IN (${kinds}) ORDER BY q.id LIMIT 51`,
        )
        .all(...candidates.params, request.after ?? "")
    : db
        .prepare<Array<string | number>, { id: string; title: string; verdict: string }>(
          `SELECT d.id, d.title, ${verdict.sql} AS verdict FROM documents d
          WHERE d.source_id = ? AND d.id > ? AND verdict IN (${kinds})
          ORDER BY d.id LIMIT 51`,
        )
        .all(...verdict.params, sourceId, request.after ?? "");
  const items = rows.slice(0, 50).map((row) => ({
    id: row.id,
    title: row.title,
    reason: row.verdict === "O" ? ("older" as const) : ("unknown" as const),
  }));
  return {
    ok: true,
    value: {
      sourceId,
      items,
      ...(rows.length > 50 ? { nextCursor: items.at(-1)!.id } : {}),
    },
  };
}
