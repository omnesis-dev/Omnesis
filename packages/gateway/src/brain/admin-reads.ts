// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { directReadPort, type ReadPort } from "../scheduler/read-port.js";
import { readKnowledgeStatus } from "./knowledge/status-snapshot.js";
import { readKnowledgeBootstrapStatus } from "./knowledge/bootstrap-status.js";
import { readBootstrapStatus } from "./bootstrap-status.js";
import { listRecentSettledCognitionRuns, listUpcomingCognitionRuns } from "./storage/run-queue.js";
import type Database from "better-sqlite3";

/** Counts and bounded run lists against the reader's current snapshot. */
export function readBrainPulse(db: Database.Database, now: number) {
  const counts = db
    .prepare<
      [number, number, number],
      {
        queuedRuns: number;
        upcomingRuns: number;
        totalRuns: number;
        openLoops: number;
        snoozedLoops: number;
        totalLoops: number;
        openObservations: number;
        totalObservations: number;
        failedRuns24h: number;
      }
    >(
      `SELECT
           (SELECT COUNT(*) FROM cognition_runs
             WHERE status = 'pending' AND next_attempt_at <= ?) AS queuedRuns,
           (SELECT COUNT(*) FROM cognition_runs
             WHERE status = 'pending' AND next_attempt_at > ?) AS upcomingRuns,
           (SELECT COUNT(*) FROM cognition_runs) AS totalRuns,
           (SELECT COUNT(*) FROM open_loops WHERE state = 'open') AS openLoops,
           (SELECT COUNT(*) FROM open_loops WHERE state = 'snoozed') AS snoozedLoops,
           (SELECT COUNT(*) FROM open_loops) AS totalLoops,
           (SELECT COUNT(*) FROM observations WHERE state IN ('live','held')) AS openObservations,
           (SELECT COUNT(*) FROM observations) AS totalObservations,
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

/** Ledger scans belong to the read worker so opening Debug never stalls the gateway. */
export const BRAIN_ADMIN_READS = {
  brainPulse: readBrainPulse,
  brainKnowledgeStatus: readKnowledgeStatus,
  brainKnowledgeBootstrap: readKnowledgeBootstrapStatus,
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
