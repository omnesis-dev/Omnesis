// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  listRestorerMembershipEvidence,
  readRestorerSnapshotScope,
  type RestorerSnapshot,
} from "../data/repositories/ReplicaDeletionClaimRepository.js";
import {
  protectedByImportWindow,
  resolveAbsenceImportWindow,
  type AbsenceImportPolicy,
} from "./import-window.js";
import { snapshotParamsMatch, type SnapshotParamsBinding } from "./snapshot-binding.js";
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
  membershipCoverage?: "all-history",
  allHistoryPartitions?: readonly string[],
  claimedPartitions?: readonly string[],
  snapshotParamsBinding?: SnapshotParamsBinding,
): RestorerSnapshot {
  return db.transaction(() => {
    if (!snapshotParamsMatch(db, sourceId, snapshotParamsBinding))
      return { named: [], omitted: [], snapshotParamsBinding };
    const scope = readRestorerSnapshotScope(db, providerId, sourceId, streamId);
    const importWindow = resolveAbsenceImportWindow(db, sourceId, policy, deviceId);
    const evidence = listRestorerMembershipEvidence(db, providerId, sourceId, deviceId);
    const restored = evidence.map((row) => row.external_id);
    const retainedCertificates = new Set(
      evidence
        .filter((row) => row.membership_coverage === "all-history")
        .map((row) => row.external_id),
    );
    const certifiedPartitions = new Set(allHistoryPartitions ?? []);
    const claimed = claimedPartitions === undefined ? undefined : new Set(claimedPartitions);
    const scoped = new Set<string>();
    const certified = new Set<string>();
    const named = new Set([...presentExternalIds, ...arrivingExternalIds]);
    const namedDeleted = new Set(tombstones);
    // A split document is one item: a later part is named, omitted or
    // tombstoned exactly when the document it continues is.
    const continues = new Map<string, string>();
    const present = { has: (id: string) => named.has(continues.get(id) ?? id) };
    const tombstoned = { has: (id: string) => namedDeleted.has(continues.get(id) ?? id) };
    const protectedIds = new Set<string>();
    for (let i = 0; i < restored.length; i += METADATA_READ_CHUNK) {
      const ids = restored.slice(i, i + METADATA_READ_CHUNK);
      const rows = db
        .prepare<
          unknown[],
          {
            external_id: string;
            partition_key: string;
            source_created_at: string;
            document_type: string | null;
            continues: string | null;
          }
        >(
          `SELECT d.external_id,d.partition_key,d.source_created_at,(SELECT json_extract(t.metadata,'$.documentType') FROM documents t INDEXED BY idx_documents_id_document_type WHERE t.id=d.id) AS document_type,
                (SELECT c.base_external_id FROM document_continuations c WHERE c.document_id=d.id AND c.part>1) AS continues
         FROM documents d WHERE provider_id=? AND source_id=? AND stream_id=? AND external_id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(providerId, sourceId, streamId, ...ids);
      for (const row of rows)
        if (row.continues !== null) continues.set(row.external_id, row.continues);
      for (const row of rows) {
        if (claimed !== undefined && !claimed.has(row.partition_key)) continue;
        scoped.add(row.external_id);
        if (
          retainedCertificates.has(row.external_id) ||
          protectedByImportWindow(importWindow, row.source_created_at, row.document_type)
        ) {
          if (membershipCoverage === "all-history" || certifiedPartitions.has(row.partition_key))
            certified.add(row.external_id);
          else if (!present.has(row.external_id)) protectedIds.add(row.external_id);
        }
      }
    }
    return {
      snapshotParamsBinding,
      scope,
      importWindow,
      importProtected: [...protectedIds],
      allHistoryExternalIds: [...certified],
      named: restored.filter(
        (id) =>
          (claimed === undefined || scoped.has(id)) && (present.has(id) || protectedIds.has(id)),
      ),
      omitted: restored.filter(
        (id) =>
          (claimed === undefined || scoped.has(id)) &&
          !present.has(id) &&
          !protectedIds.has(id) &&
          !tombstoned.has(id),
      ),
    };
  })();
}

export const RESTORER_SNAPSHOT_READS = { restorerSnapshot: planRestorerSnapshot };
