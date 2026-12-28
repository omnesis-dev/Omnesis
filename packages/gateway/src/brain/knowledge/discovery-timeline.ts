// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOCUMENTS_ID_TYPE_INDEX } from "../../data/migration-216-documents-id-type-index.js";
import { DOCUMENTS_SOURCE_CREATED_REVISION_INDEX } from "../../data/migration-208-documents-source-created-revision-index.js";
import {
  cognitionAuthoredDocumentTypes,
  cognitionAuthoredSqlExclusion,
} from "../cognition-authored.js";
import { brainSourceInclusionSql } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import type Database from "better-sqlite3";

export interface DiscoveryPhaseCounts {
  considered: number;
  gated: number;
  deferred: number;
  failed: number;
  pending: number;
  /** Never reviewed and dated before the history horizon: out of scope, not pending. */
  outOfScope: number;
  /** Never reviewed and from a source excluded from the Brain: never admitted, not pending. */
  excluded: number;
}
export interface KnowledgeDiscoveryMonth {
  month: string | null;
  interpretation: DiscoveryPhaseCounts;
  organization: DiscoveryPhaseCounts;
}
export interface KnowledgeDiscoveryTimeline {
  mode: "knowledge";
  months: KnowledgeDiscoveryMonth[];
  computedAt: number;
}

/** Full corpus scan: call only on the IO worker. Counts current readable indexed
 * generations, never provider history that has not reached this database.
 * `notBefore` is the history horizon floor (`history-horizon.ts`);
 * `excludedSources` is `brain.excludedSources` (`source-exclusion.ts`). */
export function knowledgeDiscoveryByMonth(
  db: Database.Database,
  notBefore: string,
  excludedSources: readonly string[] = [],
): KnowledgeDiscoveryMonth[] {
  const exclusion = cognitionAuthoredSqlExclusion("d.source_id");
  const types = cognitionAuthoredDocumentTypes();
  // Both content_hash and metadata follow the body on disk. Scan the two
  // covering indexes separately, collecting only the rare authored IDs.
  const typeFence = types.length
    ? `AND d.id NOT IN (SELECT id FROM documents INDEXED BY ${DOCUMENTS_ID_TYPE_INDEX}
        WHERE id IS NOT NULL AND json_extract(metadata,'$.documentType') IN (${types.map(() => "?").join(",")}))`
    : "";
  const removalFence = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='removed_sources' AND type='table'")
    .get()
    ? "AND NOT EXISTS(SELECT 1 FROM removed_sources s WHERE s.id=d.source_id)"
    : "";
  const included = brainSourceInclusionSql(excludedSources, "d.source_id");
  const unreviewed = `CASE WHEN NOT (${included.sql}) THEN 'excluded' WHEN d.source_created_at<? THEN 'outOfScope' ELSE 'pending' END`;
  const rows = db
    .prepare<
      unknown[],
      {
        month: string | null;
        interpretation: keyof DiscoveryPhaseCounts;
        organization: keyof DiscoveryPhaseCounts;
        count: number;
      }
    >(
      `
    SELECT strftime('%Y-%m', d.source_created_at) AS month,
      COALESCE(i.status,${unreviewed}) AS interpretation, COALESCE(o.status,${unreviewed}) AS organization,
      COUNT(*) AS count
    FROM documents d INDEXED BY ${DOCUMENTS_SOURCE_CREATED_REVISION_INDEX}
    LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    LEFT JOIN knowledge_discovery_coverage i ON i.subject_id=d.id AND i.input_revision=${joinedKnowledgeSourceRevisionSql()} AND i.phase='interpretation' AND i.policy_version=?
    LEFT JOIN knowledge_discovery_coverage o ON o.subject_id=d.id AND o.input_revision=${joinedKnowledgeSourceRevisionSql()} AND o.phase='organization' AND o.policy_version=?
    WHERE COALESCE(r.deleted,0)=0 AND ${exclusion.sql || "1"} ${typeFence} ${removalFence}
    GROUP BY month, interpretation, organization ORDER BY month IS NULL, month
  `,
    )
    .all(
      ...included.params,
      notBefore,
      ...included.params,
      notBefore,
      KNOWLEDGE_DISCOVERY_POLICY,
      KNOWLEDGE_DISCOVERY_POLICY,
      ...exclusion.params,
      ...types,
    );
  const months = new Map<string | null, KnowledgeDiscoveryMonth>();
  const empty = (): DiscoveryPhaseCounts => ({
    considered: 0,
    gated: 0,
    deferred: 0,
    failed: 0,
    pending: 0,
    outOfScope: 0,
    excluded: 0,
  });
  for (const row of rows) {
    let month = months.get(row.month);
    if (!month) {
      month = { month: row.month, interpretation: empty(), organization: empty() };
      months.set(row.month, month);
    }
    const interpretation = Object.hasOwn(month.interpretation, row.interpretation)
      ? row.interpretation
      : "pending";
    const organization = Object.hasOwn(month.organization, row.organization)
      ? row.organization
      : "pending";
    month.interpretation[interpretation] += row.count;
    month.organization[organization] += row.count;
  }
  return [...months.values()];
}
