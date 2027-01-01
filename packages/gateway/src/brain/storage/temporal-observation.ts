// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

/** The creating run can be folded or pruned before the morning recheck.
 * Keep only the two reviewed intervals and one cited original for each. */
interface Entry {
  id: string;
  revision: number;
  start: number;
  end: number;
  documentId: string;
}
export type TemporalObservationPair = [Entry, Entry];

/** Annotation bounds are inclusive, observation expiry is exclusive. */
export function overlapExpiry([a, b]: TemporalObservationPair): number {
  return Math.min(a.end, b.end) + 1;
}

/** The writer and the morning reader use the same two indexed probes.
 * A loop can lose its document or a projection can vanish without changing
 * the revision on the annotation that referred to it. */
export function currentTemporalPairSql(
  json: "?" | "s.temporal_pair_json" | "observations.temporal_pair_json",
) {
  return `(SELECT count(*) FROM json_each(${json}) side
    CROSS JOIN temporal_annotations entry
    WHERE entry.id=side.value->>'id' AND entry.invalidated_at IS NULL
      AND entry.revision=side.value->>'revision'
      AND entry.interval_start_ms=side.value->>'start' AND entry.interval_end_ms=side.value->>'end'
      AND EXISTS (
        SELECT 1 FROM temporal_annotation_documents direct
          WHERE direct.annotation_id=entry.id AND direct.document_id=side.value->>'documentId'
        UNION ALL SELECT 1 FROM temporal_annotation_evidence atom
          WHERE atom.annotation_id=entry.id AND atom.document_id=side.value->>'documentId' AND atom.broken_at IS NULL
        UNION ALL SELECT 1 FROM temporal_annotation_loops linked
          CROSS JOIN open_loops task ON task.id=linked.loop_id AND task.state IN ('open','snoozed')
          CROSS JOIN open_loop_docs original ON original.loop_id=linked.loop_id
          WHERE linked.annotation_id=entry.id AND original.doc_id=side.value->>'documentId'
        UNION ALL SELECT 1 FROM temporal_annotation_projections projected
          CROSS JOIN document_temporal_projections slot ON slot.id=projected.projection_id
          WHERE projected.annotation_id=entry.id AND slot.status='active' AND slot.document_id=side.value->>'documentId'
      ))=2`;
}

export function temporalObservationCurrent(
  db: Database.Database,
  pair: TemporalObservationPair,
  sources: readonly { id: string }[],
  now: number,
): boolean {
  const [a, b] = pair;
  return (
    a.id !== b.id &&
    Math.max(a.start, b.start, now) < overlapExpiry(pair) &&
    pair.every((side) => sources.some((source) => source.id === side.documentId)) &&
    !!db.prepare(`SELECT 1 WHERE ${currentTemporalPairSql("?")}`).get(JSON.stringify(pair))
  );
}
