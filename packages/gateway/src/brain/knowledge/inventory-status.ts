// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOCUMENTS_SOURCE_CREATED_REVISION_INDEX } from "../../data/migration-208-documents-source-created-revision-index.js";
import { hasSourceInventoryTables } from "../../data/repositories/SourceInventoryRepository.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { knowledgeWorkParkedSql } from "./work-retry.js";
import type Database from "better-sqlite3";

/**
 * Coverage of the explicitly observed import, never a claim about unseen provider history.
 * Revisions dated before the history horizon floor (`notBefore`) form their own
 * `beyond-horizon` window, and an inventory of a source excluded from the Brain
 * (`excludedSources`) forms an `excluded` window: review never admits either,
 * so what they leave unreviewed is out of scope rather than pending.
 */
export function readKnowledgeInventoryStatus(
  db: Database.Database,
  recentWindowMs: number,
  notBefore: string,
  excludedSources: readonly string[] = [],
) {
  if (!hasSourceInventoryTables(db)) return [];
  const included = brainSourceInclusionSql(excludedSources, "i.source_id");
  // Looking up content_hash by ID reads the body from disk. Bound those
  // seeks to tiny imports, which may be a handful of rows in a huge corpus.
  // Otherwise walk only the covering date/revision index. Probe at most 129
  // entries, independent of SQLite statistics on recently imported sources.
  const large = db.prepare("SELECT 1 FROM source_inventory_documents LIMIT 1 OFFSET 128").get();
  const documents = large
    ? `documents d INDEXED BY ${DOCUMENTS_SOURCE_CREATED_REVISION_INDEX} CROSS JOIN source_inventory_documents si`
    : "source_inventory_documents si CROSS JOIN documents d";
  // Fold both phases together before expanding each window to two rows so
  // that work and generation lookups happen just once per document.
  const statuses = ["considered", "gated", "deferred", "failed"];
  const totals = statuses.map(
    (status) =>
      `SUM(ic.status='${status}') AS i_${status}, SUM(oc.status='${status}') AS o_${status}`,
  );
  const perPhase = statuses.map(
    (status) =>
      `COALESCE(CASE ph.phase WHEN 'interpretation' THEN t.i_${status} ELSE t.o_${status} END,0) AS ${status}`,
  );
  return db
    .prepare<
      unknown[],
      {
        sourceId: string;
        inventoryId: string;
        cursorRow: string;
        startedAt: string;
        firstReceivedAt: number;
        observedAt: number;
        completedAt: number | null;
        window: string;
        phase: "interpretation" | "organization";
        observed: number;
        considered: number;
        gated: number;
        deferred: number;
        failed: number;
        pending: number;
        /** Observed revisions whose maintenance is parked until the source changes. */
        parked: number;
        earliestSourceDate: string | null;
        latestSourceDate: string | null;
      }
    >(
      `WITH totals AS (
    SELECT si.inventory_id,
      CASE WHEN NOT (${included.sql}) THEN 'excluded'
        WHEN julianday(d.source_created_at) IS NULL THEN 'undated'
        WHEN d.source_created_at<? THEN 'beyond-horizon'
        WHEN julianday(d.source_created_at)>=julianday(i.first_received_at/1000.0,'unixepoch')-? THEN 'recent' ELSE 'history' END AS window,
      COUNT(*) AS observed, ${totals.join(",")},
      SUM(EXISTS(SELECT 1 FROM knowledge_work w WHERE w.subject_kind='source' AND w.subject_id=d.id AND w.input_revision=${joinedKnowledgeSourceRevisionSql()} AND w.status IN ('pending','batched'))) AS pending,
      SUM(${knowledgeWorkParkedSql("'source'", "d.id", joinedKnowledgeSourceRevisionSql())}) AS parked,
      MIN(d.source_created_at) AS earliestSourceDate, MAX(d.source_created_at) AS latestSourceDate
    FROM ${documents} ON si.document_id=d.id AND si.input_revision=d.content_hash
    CROSS JOIN source_inventories i ON i.id=si.inventory_id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    LEFT JOIN knowledge_discovery_coverage ic ON ic.subject_id=d.id AND ic.input_revision=${joinedKnowledgeSourceRevisionSql()} AND ic.phase='interpretation' AND ic.policy_version=?
    LEFT JOIN knowledge_discovery_coverage oc ON oc.subject_id=d.id AND oc.input_revision=${joinedKnowledgeSourceRevisionSql()} AND oc.phase='organization' AND oc.policy_version=?
    GROUP BY si.inventory_id,window
  ) SELECT i.source_id AS sourceId,i.id AS inventoryId,i.cursor_row AS cursorRow,i.started_at AS startedAt,
    i.first_received_at AS firstReceivedAt,i.observed_at AS observedAt,i.completed_at AS completedAt,
    COALESCE(t.window,'empty') AS window,ph.phase,COALESCE(t.observed,0) AS observed,
    ${perPhase.join(",")},COALESCE(t.pending,0) AS pending,COALESCE(t.parked,0) AS parked,
    t.earliestSourceDate,t.latestSourceDate
    FROM source_inventories i
    CROSS JOIN (SELECT 'interpretation' AS phase UNION ALL SELECT 'organization') ph
    LEFT JOIN totals t ON t.inventory_id=i.id
    WHERE NOT EXISTS(SELECT 1 FROM removed_sources r WHERE r.id=i.source_id)
    ORDER BY i.source_id,i.started_at DESC,window,phase`,
    )
    .all(
      ...included.params,
      notBefore,
      recentWindowMs / 86_400_000,
      KNOWLEDGE_DISCOVERY_POLICY,
      KNOWLEDGE_DISCOVERY_POLICY,
    )
    .map((row) => {
      // Beyond the horizon or from an excluded source, what was never
      // reviewed is out of scope, not owed.
      const outOfReview = row.window === "beyond-horizon" || row.window === "excluded";
      const unreviewed = Math.max(0, row.observed - row.considered - row.gated);
      return {
        ...row,
        importState: row.completedAt === null ? "importing" : "complete",
        unconsidered: outOfReview ? 0 : unreviewed,
        outOfScope: outOfReview ? unreviewed : 0,
        coverageScope: "observed-inventory-revisions",
      };
    });
}
