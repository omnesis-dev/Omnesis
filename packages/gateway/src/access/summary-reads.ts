// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { documentAccessInclusionSql } from "./filter-decision.js";
import { compileSourceFilter } from "./filter-sql.js";
import { filterFieldsFor } from "./filter-fields.js";
import { countFilterVerdicts } from "./filter-value-sql.js";
import { listAccessOverview } from "./store-management.js";
import { listPendingAuthorizationRequests } from "./store-authorization.js";
import type { SourceFilter } from "@omnesis/types";
import type { Db } from "../data/types.js";
import type { ReadPort } from "../scheduler/read-port.js";

/** Owner metadata and scoped counts run on the read worker when filters are in use. */
export function readFilterAccessOverview(db: Db) {
  return db.transaction(() => ({
    ...listAccessOverview(db),
    pendingRequests: listPendingAuthorizationRequests(db),
  }))();
}

/** Only the readable count is released; hidden totals and dates stay owner-only. */
export function readFilterVisibleCounts(
  db: Db,
  filters: readonly SourceFilter[],
): Record<string, number> {
  return db.transaction(() => {
    const bySource = new Map<string, SourceFilter[]>();
    for (const filter of filters) {
      const group = bySource.get(filter.sourceId) ?? [];
      group.push(filter);
      bySource.set(filter.sourceId, group);
    }
    return Object.fromEntries(
      [...bySource].map(([sourceId, policies]) => {
        if (policies.length === 1) {
          const fields = filterFieldsFor(db, sourceTypeOf(sourceId));
          const compiled = compileSourceFilter(policies[0]!, fields);
          return [sourceId, countFilterVerdicts(db, compiled, fields).R];
        }
        // Every policy on an account applies, so this is their intersection.
        const inclusion = documentAccessInclusionSql(
          db,
          { capabilityGranted: true, permittedSourceIds: new Set([sourceId]), filters: policies },
          "d.id",
          "d.source_id",
          { row: "d" },
        );
        const row = db
          .prepare<unknown[], { count: number }>(
            `SELECT count(*) AS count FROM documents d WHERE d.source_id = ? AND ${inclusion.sql}`,
          )
          .get(sourceId, ...inclusion.params)!;
        return [sourceId, row.count];
      }),
    );
  })();
}

export const ACCESS_SUMMARY_READS = {
  filterAccessOverview: readFilterAccessOverview,
  filterVisibleCounts: readFilterVisibleCounts,
};
export type AccessSummaryReads = ReadPort<typeof ACCESS_SUMMARY_READS>;
