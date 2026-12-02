// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  protectedByImportWindow,
  resolveAbsenceImportWindow,
  type AbsenceImportPolicy,
} from "./import-window.js";
import {
  listRestoredExternalIdsByDevice,
  readRestorerSnapshotScope,
  type RestorerSnapshot,
} from "../data/repositories/ReplicaDeletionClaimRepository.js";
import type { Db } from "../data/types.js";

const METADATA_READ_CHUNK = 500;

/** Resolve import protection on a reader, in the same snapshot as its document revision fence. */
export function planRestorerSnapshot(
  db: Db,
  providerId: string,
  sourceId: string,
  deviceId: string,
  presentExternalIds: readonly string[],
  policy: AbsenceImportPolicy,
  streamId = "",
  tombstones: readonly string[] = [],
  arrivingExternalIds: readonly string[] = [],
): RestorerSnapshot {
  return db.transaction(() => {
    const scope = readRestorerSnapshotScope(db, providerId, sourceId, streamId);
    const importWindow = resolveAbsenceImportWindow(db, sourceId, policy, deviceId);
    const restored = listRestoredExternalIdsByDevice(db, providerId, sourceId, deviceId);
    const present = new Set([...presentExternalIds, ...arrivingExternalIds]);
    const tombstoned = new Set(tombstones);
    const protectedIds = new Set<string>();
    for (let i = 0; importWindow.cutoff !== null && i < restored.length; i += METADATA_READ_CHUNK) {
      const ids = restored.slice(i, i + METADATA_READ_CHUNK);
      const rows = db
        .prepare<
          unknown[],
          { external_id: string; source_created_at: string; document_type: string | null }
        >(
          `SELECT d.external_id,d.source_created_at,(SELECT json_extract(t.metadata,'$.documentType') FROM documents t INDEXED BY idx_documents_id_document_type WHERE t.id=d.id) AS document_type
         FROM documents d WHERE provider_id=? AND source_id=? AND stream_id=? AND external_id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(providerId, sourceId, streamId, ...ids);
      for (const row of rows)
        if (protectedByImportWindow(importWindow, row.source_created_at, row.document_type))
          protectedIds.add(row.external_id);
    }
    return {
      scope,
      importWindow,
      named: restored.filter((id) => present.has(id) || protectedIds.has(id)),
      omitted: restored.filter(
        (id) => !present.has(id) && !protectedIds.has(id) && !tombstoned.has(id),
      ),
    };
  })();
}

export const RESTORER_SNAPSHOT_READS = { restorerSnapshot: planRestorerSnapshot };
