// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The image lane: documents whose picture matched the query.
 *
 * The image index ranks pictures without knowing who is asking or for what,
 * so its matches are only ids here. Each is looked up in `index.db` under the
 * search's own filters and authorization, exactly as the other lanes' rows
 * are, and those that fail them take no place in the ranking.
 */

import { browseByRecency } from "./browse.js";
import type Database from "better-sqlite3";
import type { SearchCandidate, SearchFilters } from "./types.js";

type Db = Database.Database;

/** Matches looked up per statement; most searches need one. */
const LOOKUP_BATCH = 200;

export interface ImageLaneRequest {
  /** Matching documents, best first, each with how much it counts (up to 1). */
  matches: ReadonlyArray<{ documentId: string; strength: number; etag: string }>;
  /** RRF weight of the lane's list. */
  weight: number;
  /** Pictures compared with the query. */
  compared: number;
  embedMs: number;
  searchMs: number;
}

/**
 * The best `limit` matches the search may return, ranked; each candidate's
 * `score` is its strength. Of several identical pictures the first is kept,
 * chosen here, among those the search may return: the same photo can be in a
 * chat the search leaves out and in one it asks for.
 */
export function imageLaneCandidates(
  db: Db,
  matches: ImageLaneRequest["matches"],
  filters: SearchFilters,
  allowedDocumentIds: readonly string[] | undefined,
  limit: number,
): SearchCandidate[] {
  const allowed = allowedDocumentIds ? new Set(allowedDocumentIds) : null;
  const eligible = allowed ? matches.filter((match) => allowed.has(match.documentId)) : matches;
  const out: SearchCandidate[] = [];
  const seen = new Set<string>();
  for (let from = 0; from < eligible.length && out.length < limit; from += LOOKUP_BATCH) {
    const batch = eligible.slice(from, from + LOOKUP_BATCH);
    const found = new Map(
      browseByRecency(
        db,
        filters,
        batch.map((match) => match.documentId),
        batch.length,
      ).map((candidate) => [candidate.documentId, candidate]),
    );
    for (const { documentId, strength, etag } of batch) {
      const candidate = found.get(documentId);
      if (!candidate || seen.has(etag)) continue;
      seen.add(etag);
      out.push({ ...candidate, score: strength, rank: out.length + 1 });
      if (out.length === limit) break;
    }
  }
  return out;
}
