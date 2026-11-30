// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What every path that deletes documents runs once their rows are gone.
 *
 * A deleted document leaves state in other stores behind it: the cognitive
 * state grounded on it (kept, marked stale and queued for review — see
 * `brain/cognitive-state-cascade.ts`) and its preview in `previews.db`. Every
 * delete path — explicit deletes, sync reconcile and tombstones, source and
 * stream removals, the snapshot absence sweep and storage trimming — hands its
 * deleted ids here, so no path can run one arm and forget the other.
 */

import { cascadeCognitiveStateThroughGate } from "./brain/cognitive-state-cascade.js";
import { deletePreviewsSafely } from "./previews/service.js";
import type { CognitiveStateCascadeOps } from "./brain/cognitive-state-cascade.js";
import type { DocumentPreviewStore } from "./previews/store.js";
import type Database from "better-sqlite3";

/** The preview-store slice the cascade needs; absent when the gateway runs without previews. */
export type DeletedDocumentPreviews = Pick<DocumentPreviewStore, "deleteForDocuments"> | undefined;

/**
 * Run the cognitive-state cascade over `documentIds`, then remove their
 * previews. Safe to call with an empty list and safe to call twice. A preview
 * store failure never fails the cascade: the orphan sweep removes what it
 * leaves behind.
 */
export async function cascadeDeletedDocuments(
  db: Database.Database,
  gate: CognitiveStateCascadeOps,
  previews: DeletedDocumentPreviews,
  documentIds: readonly string[],
): Promise<void> {
  await cascadeCognitiveStateThroughGate(db, gate, documentIds);
  await deletePreviewsSafely(previews, documentIds);
}
