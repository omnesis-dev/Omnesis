// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import type Database from "better-sqlite3";

/** Exact requested-row metadata only; never materialize document bodies. */
function documentVersions(
  db: Database.Database,
  providerId: string,
  sourceId: string,
  externalIds: string[],
  expected: Array<{ externalId: string; contentHash: string }>,
  streamId: string,
): { existingIds: string[]; matchingIds: string[] } {
  if (externalIds.length > 50 || expected.length > 50)
    throw new Error("Document version read exceeds bounded batch");
  if (!externalIds.length) return { existingIds: [], matchingIds: [] };
  const hashes = new Map(expected.map((item) => [item.externalId, item.contentHash]));
  const rows = db
    .prepare<string[], { external_id: string; content_hash: string; suppressed: number }>(
      `
    SELECT d.external_id, d.content_hash,
      EXISTS(SELECT 1 FROM removed_documents r WHERE r.provider_id=d.provider_id
        AND r.source_id=d.source_id AND r.external_id=d.external_id AND r.stream_id=d.stream_id) AS suppressed
    FROM documents d WHERE d.provider_id=? AND d.source_id=? AND d.stream_id=?
      AND d.external_id IN (${externalIds.map(() => "?").join(",")})
  `,
    )
    .all(providerId, sourceId, streamId, ...externalIds);
  return {
    existingIds: rows.map((row) => row.external_id),
    matchingIds: rows
      .filter((row) => !row.suppressed && hashes.get(row.external_id) === row.content_hash)
      .map((row) => row.external_id),
  };
}
export const DOCUMENT_VERSION_READS = { documentVersions };
