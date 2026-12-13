// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { buildMetadataFilter } from "./metadata.js";
import { scopeSearchCheckpoint, scopeSearchSql } from "./scope-authorization.js";
import { visibleChunkClause } from "./visible-chunks.js";
import type { Db } from "../data/types.js";
import type { SearchFilters } from "./types.js";

/** Authorize only posting-matched rowids, in short cancellable SQL batches. */
export function scopedRowidAuthorizer(
  db: Db,
  filters: SearchFilters,
  documentIds?: readonly string[],
): (rowids: readonly number[]) => ReadonlySet<number> {
  const scope = scopeSearchSql(db);
  const metadata = buildMetadataFilter(filters);
  const documentParams = documentIds ? [JSON.stringify(documentIds)] : [];
  const documentClause = documentIds
    ? " AND c.document_id IN (SELECT value FROM json_each(?))"
    : "";
  const authorize = db.prepare<unknown[], { rowid: number }>(
    `SELECT c.rowid FROM json_each(?) scope_rows
      CROSS JOIN chunks c ON c.rowid = scope_rows.value
      WHERE ${metadata.clause}${documentClause} AND ${visibleChunkClause("c")} AND (${scope.sql})`,
  );
  return (rowids) => {
    const permitted = new Set<number>();
    for (let offset = 0; offset < rowids.length; offset += 256) {
      scopeSearchCheckpoint(db);
      for (const row of authorize.all(
        JSON.stringify(rowids.slice(offset, offset + 256)),
        ...metadata.params,
        ...documentParams,
        ...scope.params,
      ))
        permitted.add(row.rowid);
    }
    return permitted;
  };
}
