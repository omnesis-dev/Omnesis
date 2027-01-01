// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { directReadPort, type ReadPort } from "../scheduler/read-port.js";
import { readKnowledgeAnswerChecks } from "./knowledge/answer-checks.js";
import { readKnowledgeQuestionIndex } from "./knowledge/index-inspection.js";
import { readKnowledgeReviewInspection } from "./knowledge/review-inspection.js";
import { readKnowledgeRecordInspection } from "./knowledge/record-inspection.js";
import { readKnowledgeBatch } from "./knowledge/batch-query.js";
import {
  listKnowledgeDecisionsForBatch,
  readDecisionSubjectRef,
} from "./knowledge/decision-query.js";
import { listKnowledgeFrontier } from "./knowledge/work.js";
import {
  readKnowledgeMaintenanceStatus,
  readKnowledgeStatus,
} from "./knowledge/status-snapshot.js";
import { readKnowledgeInventoryStatus } from "./knowledge/inventory-status.js";
import {
  readKnowledgeBootstrapStatus,
  readKnowledgeDiscoveryState,
} from "./knowledge/bootstrap-status.js";
import { readBootstrapStatus } from "./bootstrap-status.js";
import { listRecentSettledCognitionRuns, listUpcomingCognitionRuns } from "./storage/run-queue.js";
import type Database from "better-sqlite3";

/** Counts and bounded run lists against the reader's current snapshot. */
export function readBrainPulse(db: Database.Database, now: number, activityOnly = false) {
  // The live indicator polls every 15 seconds. Even SQLite's optimized
  // count(*) visits the entire run index, which can dwarf the active queue.
  const totals = activityOnly
    ? ""
    : `
           (SELECT COUNT(*) FROM cognition_runs) AS totalRuns,
           (SELECT COUNT(*) FROM open_loops WHERE state = 'open') AS openLoops,
           (SELECT COUNT(*) FROM open_loops WHERE state = 'snoozed') AS snoozedLoops,
           (SELECT COUNT(*) FROM open_loops) AS totalLoops,
           (SELECT COUNT(*) FROM observations WHERE state IN ('live','held')) AS openObservations,
           (SELECT COUNT(*) FROM observations) AS totalObservations,
`;
  const counts = db
    .prepare<
      [number, number, number],
      {
        queuedRuns: number;
        upcomingRuns: number;
        totalRuns?: number;
        openLoops?: number;
        snoozedLoops?: number;
        totalLoops?: number;
        openObservations?: number;
        totalObservations?: number;
        failedRuns24h: number;
      }
    >(
      `SELECT
           (SELECT COUNT(*) FROM cognition_runs
             WHERE status = 'pending' AND next_attempt_at <= ?) AS queuedRuns,
           (SELECT COUNT(*) FROM cognition_runs
             WHERE status = 'pending' AND next_attempt_at > ?) AS upcomingRuns,
           ${totals}
           (SELECT COUNT(*) FROM cognition_runs
             WHERE status = 'failed' AND completed_at >= ?) AS failedRuns24h`,
    )
    .get(now, now, now - 24 * 60 * 60 * 1000)!;
  return {
    counts,
    upcomingRuns: listUpcomingCognitionRuns(db, now, 10),
    recentSettledRuns: listRecentSettledCognitionRuns(db, 10),
  };
}

/** Resolve the batch, decisions and display titles in the same fenced snapshot.
 * Keep the portal's limit of fifty distinct inputs without fetching whole nodes over HTTP. */
function readKnowledgeBatchDetail(db: Database.Database, id: string) {
  return db.transaction(() => {
    const row = readKnowledgeBatch(db, id);
    if (!row) return null;
    const refs = new Map<string, ReturnType<typeof readDecisionSubjectRef>>();
    const frontier = listKnowledgeFrontier(db, id).map((item) => {
      if (refs.size < 50 && !refs.has(item.nodeId))
        refs.set(item.nodeId, readDecisionSubjectRef(db, item.nodeId));
      return { ...item, subjectRef: refs.get(item.nodeId) ?? null };
    });
    return { ...row, frontier, decisions: listKnowledgeDecisionsForBatch(db, id) };
  })();
}

/** Ledger scans belong to the read worker so opening Debug never stalls the gateway. */
export const BRAIN_ADMIN_READS = {
  brainPulse: readBrainPulse,
  brainKnowledgeStatus: readKnowledgeStatus,
  brainKnowledgeMaintenance: readKnowledgeMaintenanceStatus,
  brainKnowledgeAnswerChecks: readKnowledgeAnswerChecks,
  brainKnowledgeQuestionIndex: readKnowledgeQuestionIndex,
  brainKnowledgeReviewInspection: readKnowledgeReviewInspection,
  brainKnowledgeRecordInspection: readKnowledgeRecordInspection,
  brainKnowledgeBatch: readKnowledgeBatchDetail,
  brainKnowledgeDiscoveryState: readKnowledgeDiscoveryState,
  brainKnowledgeBootstrap: readKnowledgeBootstrapStatus,
  brainKnowledgeInventory: readKnowledgeInventoryStatus,
  brainBootstrap: readBootstrapStatus,
};
export type BrainAdminReads = ReadPort<typeof BRAIN_ADMIN_READS>;

/** Storage-only compositions use identical reads directly; the gateway supplies its io port. */
export function brainAdminReads(
  db: Database.Database,
  reads?: Partial<BrainAdminReads>,
): BrainAdminReads {
  return { ...directReadPort(BRAIN_ADMIN_READS, db), ...reads };
}
