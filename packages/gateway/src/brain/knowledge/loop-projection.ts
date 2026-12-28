// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  prepareDocumentsForWrite,
  upsertDocuments,
  type PreparedDocumentInput,
} from "../../data/repositories/DocumentRepository.js";
import { buildOpenLoopDocumentInput } from "../open-loop-source/document-projection.js";
import { OPEN_LOOP_PROVIDER_ID, OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { getOpenLoop, listOpenLoopLedger } from "../storage/open-loops.js";
import { saveOwnedKnowledgeNode, type KnowledgeOwnerSnapshot } from "./owner-adapters.js";
import { isKnowledgeOwnerReadable } from "./storage-fence.js";
import { knowledgeHash } from "./storage-validation.js";
import { KnowledgeStorageError } from "./types.js";
import type { OpenLoopRow } from "../storage/types.js";
import type Database from "better-sqlite3";

export interface LoopProjection {
  document: PreparedDocumentInput;
  version: string;
}

function conflict(): never {
  throw new KnowledgeStorageError("revision_conflict", "Task changed during synthesis");
}

type ProjectedFields = Pick<
  OpenLoopRow,
  | "id"
  | "title"
  | "description"
  | "state"
  | "confidence"
  | "importance"
  | "createdAt"
  | "lastUpdate"
>;

// Different edits and ledger appends can share the same clock tick. Bind
// every field used by the renderer and the append-only ledger sequence.
function version(task: ProjectedFields, through: number | null) {
  return knowledgeHash([
    task.id,
    task.title,
    task.description,
    task.state,
    task.confidence,
    task.importance,
    task.createdAt,
    task.lastUpdate,
    through,
  ]);
}

/** Read history, render and prepare the document before crossing to the writer.
 * A synthesis edit predicts only the fields its canonical update will replace. */
export function prepareTaskProjection(
  db: Database.Database,
  id: string,
  edit?: Pick<OpenLoopRow, "title" | "description" | "lastUpdate">,
): LoopProjection | null {
  const current = getOpenLoop(db, id);
  if (!current) return null;
  const task = edit ? { ...current, ...edit } : current;
  const ledger = listOpenLoopLedger(db, id);
  const document = buildOpenLoopDocumentInput(task, ledger);
  return {
    document: prepareDocumentsForWrite([document])[0]!,
    version: version(task, ledger.at(-1)?.seq ?? null),
  };
}

export function prepareOwnerTaskProjection(
  db: Database.Database,
  owner: KnowledgeOwnerSnapshot,
  title: string,
  description: string,
  now: number,
): LoopProjection | undefined {
  if (owner.kind !== "loop" || owner.canonicalFields.state === "retired") return;
  // Proof-only saves keep canonical timestamps and a title-only task's empty description.
  const changed = title !== owner.title || description !== owner.markdown;
  const projection = prepareTaskProjection(
    db,
    owner.id,
    changed ? { title, description, lastUpdate: now } : undefined,
  );
  if (!projection) conflict();
  if (
    !changed &&
    db
      .prepare(
        `SELECT 1 FROM documents WHERE provider_id=? AND source_id=? AND external_id=? AND stream_id=''
           AND content_hash=? AND title=? AND source_updated_at=? AND metadata=?`,
      )
      .get(
        OPEN_LOOP_PROVIDER_ID,
        OPEN_LOOP_SOURCE_ID,
        owner.id,
        projection.document.contentHash,
        title,
        projection.document.sourceUpdatedAt,
        JSON.stringify(projection.document.metadata),
      )
  )
    return;
  return projection;
}

/** A primary-key lookup and one indexed ledger seek on the writer. */
function applyProjection(db: Database.Database, projection: LoopProjection) {
  const { document } = projection;
  if (document.providerId !== OPEN_LOOP_PROVIDER_ID || document.sourceId !== OPEN_LOOP_SOURCE_ID)
    conflict();
  const row = db
    .prepare<[string], ProjectedFields & { through: number | null }>(
      `SELECT id,title,description,state,confidence,importance,created_at AS createdAt,last_update AS lastUpdate,
            (SELECT seq FROM open_loop_ledger WHERE loop_id=open_loops.id ORDER BY seq DESC LIMIT 1) AS through
     FROM open_loops WHERE id=?`,
    )
    .get(document.externalId);
  if (
    !row ||
    version(row, row.through) !== projection.version ||
    !isKnowledgeOwnerReadable(db, document.externalId)
  )
    return false;
  upsertDocuments(db, [document]);
  return true;
}

export function projectLoop(db: Database.Database, projection: LoopProjection): boolean {
  return db.transaction(() => applyProjection(db, projection))();
}

/** Apply the search document in the owner transaction. A separate asynchronous
 * upsert could overwrite a later edit or restore a task removed by retention. */
export function saveProjectedOwner(
  db: Database.Database,
  input: Parameters<typeof saveOwnedKnowledgeNode>[1] & { loopProjection?: LoopProjection },
  now: number,
) {
  const projection = input.loopProjection;
  if (!projection) return saveOwnedKnowledgeNode(db, input, now);
  return db.transaction(() => {
    const result = saveOwnedKnowledgeNode(db, input, now);
    if (
      input.node.kind !== "loop" ||
      projection.document.externalId !== input.node.id ||
      !applyProjection(db, projection)
    )
      conflict();
    return result;
  })();
}
