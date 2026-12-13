// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf, type SourceFilter } from "@omnesis/types";
import { filterFieldsFor } from "./filter-fields.js";
import { compileSourceFilter, type FilterSql } from "./filter-sql.js";
import { countFilterVerdicts, filterReadableRowsSql } from "./filter-value-sql.js";
import { filterValueDeclaration, filterValuesReady } from "./filter-values.js";
import type { DocumentAccessGrant } from "./filter-decision.js";
import type { Db } from "../data/types.js";

/**
 * Resolve an entire small permission scope, never a truncated prefix. Null
 * means broad or not yet materialized; the caller must use its broad path.
 * Runs on the corpus reader and never falls back to record metadata scans.
 */
export function smallAllowedDocumentIds(
  db: Db,
  grant: DocumentAccessGrant,
  querySourceIds: readonly string[] | undefined,
  limit: number,
): string[] | null {
  if (!grant.capabilityGranted) return [];
  if (!Number.isSafeInteger(limit) || limit < 0) return null;
  return db.transaction(() => {
    const requested = querySourceIds ? new Set(querySourceIds) : null;
    const excluded = new Set(grant.filters.length ? grant.internalSourceIds : []);
    const sources = db
      .prepare<[], { sourceId: string; count: number }>(
        `SELECT source_id AS sourceId, SUM(document_count) AS count
         FROM source_version_counts GROUP BY source_id`,
      )
      .all()
      .filter(
        ({ sourceId }) =>
          (!requested || requested.has(sourceId)) &&
          (!grant.permittedSourceIds || grant.permittedSourceIds.has(sourceId)) &&
          !excluded.has(sourceId),
      );
    const bySource = new Map<string, SourceFilter[]>();
    for (const policy of grant.filters) {
      const group = bySource.get(policy.sourceId) ?? [];
      group.push(policy);
      bySource.set(policy.sourceId, group);
    }
    const ids: string[] = [];
    const wholeSource = db.prepare<[string, number], { id: string }>(
      "SELECT id FROM documents INDEXED BY idx_documents_source_id WHERE source_id = ? LIMIT ?",
    );
    for (const { sourceId, count } of sources) {
      const policies = bySource.get(sourceId);
      const remaining = limit - ids.length;
      if (!policies?.length) {
        if (count > remaining) return null;
        ids.push(...wholeSource.all(sourceId, remaining + 1).map((row) => row.id));
      } else {
        const fields = filterFieldsFor(db, sourceTypeOf(sourceId));
        const values = filterValueDeclaration(fields);
        if (!filterValuesReady(db, sourceId, values)) return null;
        const compiled = policies.map((policy) => compileSourceFilter(policy, fields));
        if (compiled.some((policy) => policy.unusable !== null)) continue;
        // One policy's running counts avoid walking any records for a broad scope.
        if (compiled.length === 1 && countFilterVerdicts(db, compiled[0]!, fields).R > remaining)
          return null;
        const selectors = compiled.map((policy) => filterReadableRowsSql(policy, values));
        if (selectors.some((selector) => selector === null)) return null;
        const sets = selectors as FilterSql[];
        const first = sets[0]!;
        const statement = `SELECT DISTINCT d.id FROM (${first.sql}) chosen
          CROSS JOIN documents d ON d.rowid = chosen.seq
          WHERE ${
            sets
              .slice(1)
              .map((selector) => `d.rowid IN (${selector.sql})`)
              .join(" AND ") || "1"
          }
          LIMIT ?`;
        ids.push(
          ...db
            .prepare<unknown[], { id: string }>(statement)
            .all(...sets.flatMap((selector) => selector.params), remaining + 1)
            .map((row) => row.id),
        );
      }
      if (ids.length > limit) return null;
    }
    return ids;
  })();
}
