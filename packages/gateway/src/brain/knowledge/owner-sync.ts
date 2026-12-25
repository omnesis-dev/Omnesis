// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { historicalObservationFields } from "./owner-maintenance.js";
import {
  readKnowledgeOwner,
  buildLegacyOwnerKnowledge,
  type KnowledgeOwnerKind,
} from "./owner-adapters.js";
import { parseClaimMarkup } from "./claims.js";
import {
  getKnowledgeClaims,
  getKnowledgeDependencies,
  getKnowledgeNode,
  purgeKnowledgeNode,
  readKnowledgeReferenceRevision,
  saveKnowledgeNode,
} from "./storage.js";
import { markKnowledgeOwnerForReview } from "./storage-invalidation.js";
import { knowledgeEvidenceAvailability } from "./storage-source-fence.js";
import { KnowledgeStorageError, type KnowledgeRevision } from "./types.js";
import type Database from "better-sqlite3";

/**
 * A pending owner change. `delete` erases the owner's node; `review` and
 * `update` both project the owner into it, and `review` also queues the node
 * for maintenance review. A later `update` never downgrades a pending `review`.
 */
type KnowledgeOwnerChangeOperation = "update" | "review" | "delete";

/**
 * Queue an owner that lost a cited source to a deletion for review. The
 * change is durable: it waits in `knowledge_owner_changes` until the Brain's
 * owner sync drains it, however long the Brain is off. A pending delete wins.
 */
export function queueKnowledgeOwnerReview(
  db: Database.Database,
  kind: KnowledgeOwnerKind,
  ownerId: string,
  now: number,
): void {
  db.prepare(
    `INSERT INTO knowledge_owner_changes(kind,owner_id,operation,changed_at) VALUES(?,?,'review',?)
     ON CONFLICT(kind,owner_id) DO UPDATE SET
       operation=CASE WHEN knowledge_owner_changes.operation='delete' THEN 'delete' ELSE 'review' END,
       changed_at=excluded.changed_at`,
  ).run(kind, ownerId, now);
}

/**
 * Bounded deterministic conversion/reconciliation. Synthesis may refine its
 * unverified prose later. A `review` change reconciles the owner like an
 * update and then marks its node stale and queues it for maintenance review:
 * the owner lost a source it cited to a deletion and is kept for the Brain to
 * judge.
 */
export function advanceKnowledgeOwnerSync(
  db: Database.Database,
  limit: number,
  now: number,
  ownerId?: string,
): { pending: boolean; updatedNodeIds: string[]; deletedNodeIds: string[]; deferred: number } {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 512)
    throw new Error("Owner sync limit must be between 1 and 512");
  const rows = db
    .prepare<
      unknown[],
      {
        seq: number;
        kind: KnowledgeOwnerKind;
        owner_id: string;
        operation: KnowledgeOwnerChangeOperation;
      }
    >(
      `SELECT seq,kind,owner_id,operation FROM knowledge_owner_changes ${ownerId === undefined ? "" : "WHERE owner_id=?"} ORDER BY CASE operation WHEN 'delete' THEN 0 ELSE 1 END,seq LIMIT ?`,
    )
    .all(...(ownerId === undefined ? [limit] : [ownerId, limit]));
  const updatedNodeIds: string[] = [];
  const deletedNodeIds: string[] = [];
  let deferred = 0;
  for (const row of rows) {
    try {
      db.transaction(() => {
        // Clear only inside this transaction; rollback restores work on any stale input.
        db.prepare("DELETE FROM knowledge_owner_changes WHERE seq=?").run(row.seq);
        if (row.operation === "delete") {
          deletedNodeIds.push(...purgeKnowledgeNode(db, row.owner_id, now));
          return;
        }
        reconcileKnowledgeOwner(db, row.kind, row.owner_id, now);
        if (row.operation === "review") markKnowledgeOwnerForReview(db, row.owner_id, now);
        updatedNodeIds.push(row.owner_id);
      })();
    } catch (error) {
      if (!(error instanceof KnowledgeStorageError)) throw error;
      db.prepare(
        "UPDATE knowledge_owner_changes SET seq=(SELECT COALESCE(MAX(seq),0)+1 FROM knowledge_owner_changes) WHERE seq=?",
      ).run(row.seq);
      deferred++;
    }
  }
  return {
    pending: !!db.prepare("SELECT 1 FROM knowledge_owner_changes LIMIT 1").get(),
    updatedNodeIds,
    deletedNodeIds,
    deferred,
  };
}

function citesUnavailableSource(db: Database.Database, nodeId: string): boolean {
  return getKnowledgeDependencies(db, nodeId).some(
    (dep) =>
      dep.targetKind === "source" &&
      knowledgeEvidenceAvailability(db, dep.targetId) === "unavailable",
  );
}

/** Reconcile exactly one persisted owner under the caller’s writer transaction. */
export function reconcileKnowledgeOwner(
  db: Database.Database,
  kind: KnowledgeOwnerKind,
  ownerId: string,
  now: number,
): void {
  db.transaction(() => {
    const owner = readKnowledgeOwner(db, kind, ownerId);
    const node = getKnowledgeNode(db, ownerId);
    if (node && (node.kind !== owner.kind || node.ownerId !== owner.id))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Canonical owner identity collides with another synthesis node",
      );
    // A node still citing a source that has since been deleted cannot be
    // re-saved as it stands; it is projected afresh from the canonical owner,
    // which keeps only the sources still readable.
    if (!node || node.plainText !== owner.markdown || citesUnavailableSource(db, node.id)) {
      saveKnowledgeNode(db, buildLegacyOwnerKnowledge(db, owner, node?.revision ?? 0, now), now);
    } else {
      const parsed = parseClaimMarkup(node.markdown);
      const inputVersions: Record<string, KnowledgeRevision> = {};
      for (const claim of parsed.claims)
        for (const ref of claim.refs)
          inputVersions[ref.raw] = readKnowledgeReferenceRevision(db, ref);
      const dependencies = getKnowledgeDependencies(db, node.id);
      saveKnowledgeNode(
        db,
        {
          id: node.id,
          kind: node.kind,
          ownerId: node.ownerId,
          title: owner.title,
          markdown: node.markdown,
          expectedRevision: node.revision,
          inputVersions,
          canonicalFields: owner.canonicalFields,
          metadata: {
            ...node.metadata,
            ...(owner.canonicalFields.invalidatedAt != null ||
            (owner.kind === "loop" && owner.canonicalFields.state !== "open") ||
            (owner.kind === "observation" &&
              historicalObservationFields(owner.canonicalFields, now))
              ? { activity: "historical" as const }
              : owner.kind === "observation"
                ? { activity: "active" as const }
                : {}),
          },
          claims: getKnowledgeClaims(db, node.id).map((claim) => ({
            id: claim.id,
            supportLogic: claim.supportLogic,
            attribution: claim.attribution,
            modality: claim.modality,
            epistemicStatus: claim.epistemicStatus,
            validFrom: claim.validFrom,
            validUntil: claim.validUntil,
            relations: Object.fromEntries(
              dependencies
                .filter((dep) => dep.claimId === claim.id)
                .map((dep) => [dep.ref, dep.relation]),
            ),
          })),
        },
        now,
      );
    }
    db.prepare(
      "DELETE FROM knowledge_owner_changes WHERE kind=? AND owner_id=? AND operation='update'",
    ).run(kind, ownerId);
  })();
}
