// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { isKnowledgeOwnerReadable } from "../knowledge/storage-fence.js";
import { annotationSourceVersions } from "../knowledge/storage-source-fence.js";
import { KnowledgeStorageError } from "../knowledge/types.js";
import type Database from "better-sqlite3";

/** Internal only. No quote, source body or inferred text crosses the queue
 * in this receipt. The tool, never the model, chooses what to bind. */
export interface AnnotationCheck {
  sources: string[];
  prior?: { kind: "doc" | "person"; id: string };
  version: string;
}

function conflict(): never {
  throw new KnowledgeStorageError(
    "revision_conflict",
    "The annotation or its sources changed during review. Read the current originals and reconcile again.",
  );
}

/** A body hash alone misses corrections that only change the heading,
 * speaker or dates. A timestamp alone misses two edits in the same tick. */
function versionOf(db: Database.Database, { sources, prior }: Omit<AnnotationCheck, "version">) {
  const hash = createHash("sha256");
  const versions = annotationSourceVersions(db, sources);
  for (const id of sources) {
    const snapshot = versions.get(id);
    if (!snapshot) conflict();
    hash.update(snapshot);
  }
  if (prior) {
    if (!isKnowledgeOwnerReadable(db, prior.id)) conflict();
    const doc = prior.kind === "doc";
    const table = doc ? "doc_annotations" : "person_annotations";
    const children = doc ? "doc_annotation_evidence" : "person_annotation_evidence";
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(prior.id);
    // A parent can keep its scalar first quote while another is replaced.
    const atoms = db
      .prepare(
        `SELECT position,evidence_doc_id,evidence_quote FROM ${children}
         WHERE annotation_id=? AND broken_at IS NULL ORDER BY position`,
      )
      .all(prior.id);
    hash.update(JSON.stringify([prior, row, atoms]));
  }
  return { version: hash.digest("hex"), versions };
}

export function captureAnnotationCheck(
  db: Database.Database,
  documents: readonly string[],
  prior?: AnnotationCheck["prior"],
): AnnotationCheck {
  const inputs = { sources: [...new Set(documents)], ...(prior ? { prior } : {}) };
  return { ...inputs, version: versionOf(db, inputs).version };
}

/** Run at each paid handoff and once more on the writer in its mutation
 * transaction. No reader lock stays open during model inference. */
export function assertAnnotationCheck(db: Database.Database, check: AnnotationCheck | undefined) {
  if (!check) return;
  const observed = versionOf(db, check);
  if (observed.version !== check.version) conflict();
  return observed.versions;
}
