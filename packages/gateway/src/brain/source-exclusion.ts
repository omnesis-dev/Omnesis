// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Sources the Brain never processes (`brain.excludedSources`).
 *
 * The exclusion is operator configuration, generic over sources: an entry is
 * either a bare source type, which covers every source of that type, or an
 * exact source id, which covers that one source. Matching follows
 * `sourceIdAddresses`, so a type compares on the type component of an id and
 * never as a string prefix.
 *
 * The list is read live from the Brain settings by every consumer, so a config
 * change takes effect on the next tick or tool call without a restart. The
 * consumers are the admission paths (knowledge intake, historical and recent
 * inventory admission, organization cohorts, the daily batch enqueuer and the
 * waker), the retirement of pending work already queued, the read fence
 * around a background run's tools (`runtime/source-fence.ts`), and the
 * verifier and judges behind a background run's page saves and the morning
 * recheck. Owner orientation also respects these exclusions when reading
 * originals automatically. Deliberate searches keep the owner's normal scope.
 */

import { sourceIdAddresses } from "@omnesis/types";
import { OPEN_LOOP_SOURCE_ID } from "./open-loop-source/source-meta.js";
import type Database from "better-sqlite3";

/** True when one of `excluded` addresses `sourceId`. */
export function isBrainExcludedSource(excluded: readonly string[], sourceId: string): boolean {
  return excluded.some((entry) => sourceIdAddresses(entry, sourceId));
}

/**
 * A SQL predicate that is true when `column` (a source id) is NOT excluded,
 * with its bound parameters. With no exclusions it is the constant `1`, so a
 * caller can concatenate it unconditionally.
 *
 * An entry matches an id exactly; a bare type also matches every id whose type
 * component (the text before the first colon, when that colon is not the first
 * character) equals it — the SQL spelling of `sourceIdAddresses`.
 */
export function brainSourceInclusionSql(
  excluded: readonly string[],
  column: string,
): { sql: string; params: string[] } {
  if (excluded.length === 0) return { sql: "1", params: [] };
  const types = excluded.filter((entry) => !entry.includes(":"));
  const exact = `${column} IN (${excluded.map(() => "?").join(",")})`;
  const byType = types.length
    ? ` OR (instr(${column},':')>1 AND substr(${column},1,instr(${column},':')-1) IN (${types.map(() => "?").join(",")}))`
    : "";
  return { sql: `NOT (${exact}${byType})`, params: [...excluded, ...types] };
}

const LOOKUP_CHUNK = 500;

/** The subset of `documentIds` whose document belongs to an excluded source. */
export function excludedDocumentIds(
  db: Database.Database,
  excluded: readonly string[],
  documentIds: Iterable<string>,
): Set<string> {
  const out = new Set<string>();
  if (excluded.length === 0) return out;
  const ids = [...new Set(documentIds)];
  const inclusion = brainSourceInclusionSql(excluded, "source_id");
  for (let i = 0; i < ids.length; i += LOOKUP_CHUNK) {
    const chunk = ids.slice(i, i + LOOKUP_CHUNK);
    const rows = db
      .prepare<unknown[], { id: string }>(
        `SELECT id FROM documents WHERE id IN (${chunk.map(() => "?").join(",")}) AND NOT (${inclusion.sql})`,
      )
      .all(...chunk, ...inclusion.params);
    for (const row of rows) out.add(row.id);
  }
  return out;
}

/**
 * A live view of the exclusion for one consumer: every call re-reads the
 * configured list, so a long-running Brain run sees a change made mid-run.
 */
export interface BrainSourceFence {
  /** The configured entries, as currently set. */
  entries(): readonly string[];
  excludesSource(sourceId: string): boolean;
  /** The subset of `documentIds` that belong to excluded sources. */
  excludedDocuments(documentIds: Iterable<string>): Set<string>;
  /** Resolve currently reachable backing records before using a derived sentence. */
  excludedTemporalAnnotations(ids: readonly string[]): Set<string>;
  /** A fence fixed to the list as it is now, for one call that checks many items. */
  snapshot(): BrainSourceFence;
}

export function createBrainSourceFence(
  db: Database.Database,
  getExcluded: () => readonly string[],
): BrainSourceFence {
  return {
    entries: getExcluded,
    excludesSource: (sourceId) => isBrainExcludedSource(getExcluded(), sourceId),
    excludedDocuments: (documentIds) => excludedDocumentIds(db, getExcluded(), documentIds),
    excludedTemporalAnnotations: (ids) => hiddenTemporalAnnotations(db, getExcluded(), ids),
    snapshot: () => {
      const entries = getExcluded();
      return createBrainSourceFence(db, () => entries);
    },
  };
}

/** Correlated to the candidate annotation e.id, before any LIMIT. Each arm
 * looks up just that annotation's links. Grounding can name documents absent
 * from the public links. Missing and analytics-only projections cannot be
 * attributed synchronously, so restricted readers omit their interpretations. */
export function temporalAnnotationInclusionSql(excluded: readonly string[]): {
  sql: string;
  params: string[];
} {
  if (!excluded.length) return { sql: "1", params: [] };
  const allowed = brainSourceInclusionSql(excluded, "d.source_id");
  const loops = isBrainExcludedSource(excluded, OPEN_LOOP_SOURCE_ID)
    ? "SELECT NULL FROM temporal_annotation_loops a WHERE a.annotation_id=e.id"
    : `SELECT l.doc_id FROM temporal_annotation_loops a
       CROSS JOIN open_loop_docs l ON l.loop_id=a.loop_id WHERE a.annotation_id=e.id`;
  return {
    sql: `NOT EXISTS (
      SELECT 1 FROM (
        SELECT a.document_id AS doc FROM temporal_annotation_evidence a WHERE a.annotation_id=e.id
        UNION ALL
        SELECT a.document_id FROM temporal_annotation_documents a WHERE a.annotation_id=e.id
        UNION ALL
        SELECT p.document_id FROM temporal_annotation_projections a
          LEFT JOIN document_temporal_projections p ON p.id=a.projection_id WHERE a.annotation_id=e.id
        UNION ALL
        ${loops}
      ) s LEFT JOIN documents d ON d.id=s.doc
      WHERE d.id IS NULL OR NOT (${allowed.sql})
    )`,
    params: allowed.params,
  };
}

/** Check one bounded page of backlinks in a single query. */
function hiddenTemporalAnnotations(
  db: Database.Database,
  excluded: readonly string[],
  ids: readonly string[],
): Set<string> {
  if (ids.length === 0 || excluded.length === 0) return new Set();
  const allowed = temporalAnnotationInclusionSql(excluded);
  const rows = db
    .prepare<(string | number)[], { id: string }>(
      `
    WITH page(id) AS MATERIALIZED (SELECT DISTINCT value FROM json_each(?))
    SELECT e.id FROM page e WHERE NOT (${allowed.sql})
    `,
    )
    .all(JSON.stringify(ids), ...allowed.params);
  return new Set(rows.map((row) => row.id));
}
