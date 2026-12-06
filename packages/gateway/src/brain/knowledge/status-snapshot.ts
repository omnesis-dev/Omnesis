// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readLegacyConversionStatus } from "./owner-conversion.js";
import { readRetrievalReconsiderationStatus } from "./retrieval-reconsideration.js";
import { readParkedKnowledgeWorkSummary } from "./pending-work-query.js";
import { readOrganizationCohortSummary } from "./organization-cohorts.js";
import type Database from "better-sqlite3";

/** Exact ledger aggregates; run on the io reader, never the HTTP event loop. */
export function readKnowledgeStatus(db: Database.Database) {
  return {
    retrieval: readRetrievalReconsiderationStatus(db),
    nodes: db
      .prepare("SELECT kind,validity,COUNT(*) AS count FROM knowledge_nodes GROUP BY kind,validity")
      .all(),
    work: db
      .prepare(
        "SELECT status,tier,reason,last_error AS readiness,COUNT(*) AS count,MIN(due_at) AS nextDueAt FROM knowledge_work GROUP BY status,tier,reason,last_error",
      )
      .all(),
    // Work a failed batch could not finish within its retry cap; it waits
    // for a new input revision. List it with pending-work readiness=parked.
    parked: readParkedKnowledgeWorkSummary(db),
    coverage: db
      .prepare(
        "SELECT phase,policy_version AS policyVersion,status,COUNT(*) AS count FROM knowledge_discovery_coverage GROUP BY phase,policy_version,status",
      )
      .all(),
    cascades: db
      .prepare("SELECT COUNT(*) AS pending FROM knowledge_cascade_frontier WHERE done=0")
      .get(),
    // Legacy owners converted, and those the sweep set aside by reason.
    conversion: readLegacyConversionStatus(db),
    // Joint organization cohorts by kind (subject or chronological), status and outcome.
    organization: readOrganizationCohortSummary(db),
  };
}
