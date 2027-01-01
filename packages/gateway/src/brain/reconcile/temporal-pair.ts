// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  getTemporalAnnotationsByIds,
  type TemporalAnnotation,
} from "../../enrichment/temporal-annotations/storage.js";
import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import { isKnowledgeOwnerReadable } from "../knowledge/storage-fence.js";
import { excludedDocumentIds, isBrainExcludedSource } from "../source-exclusion.js";
import type { CognitionSynthesisRunPayload } from "../run-payloads.js";
import type Database from "better-sqlite3";

type Pair =
  | { status: "stale" | "restricted" }
  | { status: "current"; entries: [TemporalAnnotation, TemporalAnnotation] };

/** A sentence can combine every linked source. Redacting individual document
 * IDs would still disclose the sentence. Resolve both members under one
 * snapshot and recheck when constructing the prompt after admission. */
export function temporalPair(
  db: Database.Database,
  payload: CognitionSynthesisRunPayload,
  excluded: readonly string[],
  tasksEnabled: boolean,
  now: number,
): Pair {
  const ids = payload.temporalAnnotationIds;
  if (!ids || ids.length !== 2 || ids[0] === ids[1]) return { status: "stale" };
  return db.transaction((): Pair => {
    const entries = getTemporalAnnotationsByIds(db, ids);
    const [a, b] = entries;
    if (
      !a ||
      !b ||
      // Planning includes the last millisecond shared by both entries.
      // After it, even a restricted pair can settle without reading proof.
      Math.min(a.intervalEndMs, b.intervalEndMs) < now ||
      a.intervalEndMs < b.intervalStartMs ||
      b.intervalEndMs < a.intervalStartMs ||
      (payload.temporalVersions &&
        entries.some((e, i) => e.revision !== payload.temporalVersions?.[i]))
    )
      return { status: "stale" };
    const docs = new Set(entries.flatMap((e) => e.documentIds));
    // A grounding atom may have no public backlink. Include its live
    // document in both the prompt and the review's required reads.
    for (const row of db
      .prepare<
        [string, string],
        { annotation_id: string; document_id: string; broken_at: number | null }
      >(
        "SELECT annotation_id,document_id,broken_at FROM temporal_annotation_evidence WHERE annotation_id IN (?,?)",
      )
      .all(a.id, b.id)) {
      docs.add(row.document_id);
      const entry = row.annotation_id === a.id ? a : b;
      if (row.broken_at === null && !entry.documentIds.includes(row.document_id))
        entry.documentIds.push(row.document_id);
    }
    for (const entry of entries) {
      // Some entries only name a loop or a source-owned projection. Resolve
      // their originals for both the prompt and the evidence requirement.
      // Related work cannot substitute for an entry's own direct evidence.
      const indirect = new Set<string>();
      if (entry.loopIds.length && (!tasksEnabled || isBrainExcludedSource(excluded, "open-loops")))
        return { status: "restricted" };
      for (const id of entry.loopIds) {
        if (!isKnowledgeOwnerReadable(db, id)) return { status: "restricted" };
        for (const row of db
          .prepare<[string], { document_id: string; active: number }>(
            `SELECT d.doc_id AS document_id, l.state IN ('open','snoozed') AS active
             FROM open_loops l JOIN open_loop_docs d ON d.loop_id=l.id WHERE l.id=?`,
          )
          .all(id)) {
          docs.add(row.document_id);
          if (row.active) indirect.add(row.document_id);
        }
      }
      for (const id of entry.projectionIds) {
        const projection = db
          .prepare<[string], { document_id: string; source_id: string; status: string }>(
            "SELECT document_id,source_id,status FROM document_temporal_projections WHERE id=?",
          )
          .get(id);
        // Analytics projections live outside SQLite. In a restricted context
        // unknown provenance cannot justify rendering their derived prose.
        if (!projection) {
          if (excluded.length) return { status: "restricted" };
          continue;
        }
        if (isBrainExcludedSource(excluded, projection.source_id)) return { status: "restricted" };
        docs.add(projection.document_id);
        if (projection.status === "active") indirect.add(projection.document_id);
      }
      if (!entry.documentIds.length) entry.documentIds = [...indirect].sort();
    }
    if (
      excludedDocumentIds(db, excluded, docs).size ||
      [...docs].some((id) => !isKnowledgeEvidenceReadable(db, id))
    )
      return { status: "restricted" };
    return { status: "current", entries: [a, b] };
  })();
}
