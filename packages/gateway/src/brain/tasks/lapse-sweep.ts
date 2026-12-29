// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Strikes tasks that were only for a day that has passed.
 *
 * Some tasks can be done late: a bill is still owed the day after it was due.
 * Others are over with their day: carrying a banner in
 * a parade that has taken place. The
 * deadline alone cannot tell them apart, so the decision model does, once per
 * task, wording and day; the answer in the decision ledger is reused after
 * that. Anything but a clear answer leaves the task open.
 *
 * A strike is an undoable `auto_applied` event. With automatic changes off, it
 * is proposed on the user's own tasks and still closes suggestions, which the
 * Brain maintains itself. The sweep never touches a task the user planned for
 * today or later, reopened, or chose to keep.
 */

import { cognitionSpendDay } from "../storage/spend.js";
import { firmDueDay } from "../deadlines.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { getOpenLoop, listOpenLoopLedger } from "../storage/open-loops.js";
import { describeSchedule, userAuthoredTaskFields } from "../storage/tasks.js";
import { isOwnedTask, type OpenLoopLedgerEntry, type OpenLoopRow } from "../storage/types.js";
import type { WriteGate } from "../../write-gate.js";
import type { DatedTask, TaskChecks } from "./task-checks.js";
import type { Logger } from "@omnesis/core";
import type Database from "better-sqlite3";

/** The ledger's author for a strike no Brain run made. */
export const TASK_LAPSE_RUN_ID = "sweep:task-lapse";

/** Questions one pass may ask, so a backlog never holds the scheduler. */
const MAX_CHECKS_PER_PASS = 5;

export type TaskLapseWriteOps = Pick<
  WriteGate,
  | "autoApplyTaskChange"
  | "proposeTaskChange"
  | "cancelScheduledRunsForLoop"
  | "dropObservationsForResolvedLoop"
>;

export interface TaskLapseDeps {
  db: Database.Database;
  writeGate: TaskLapseWriteOps;
  checks: Pick<TaskChecks, "knownLapsed" | "lapsed">;
  /** Config `brain.tasks.autoApply`. */
  autoApply: boolean;
  /** Re-read between tasks, so switching Tasks off stops the pass. */
  isEnabled: () => boolean;
  refreshMirror: (loopId: string) => Promise<void>;
  clock: () => number;
  log: Logger;
}

export interface TaskLapseResult {
  struck: number;
  proposed: number;
  /** Tasks were left unasked by the per-pass limit. */
  more: boolean;
}

export async function runTaskLapsePass(deps: TaskLapseDeps): Promise<TaskLapseResult> {
  const { db, checks } = deps;
  const today = cognitionSpendDay(deps.clock());
  const result: TaskLapseResult = { struck: 0, proposed: 0, more: false };
  let asked = 0;
  for (const id of candidateIds(db)) {
    if (!deps.isEnabled()) break;
    const loop = getOpenLoop(db, id);
    const task = loop && pastDatedTask(loop, today);
    if (!loop || !task) continue;
    const history = listOpenLoopLedger(db, id);
    if (userKeptTask(history)) continue;

    let verdict = checks.knownLapsed(db, id, task);
    if (verdict === null) {
      if (asked >= MAX_CHECKS_PER_PASS) {
        result.more = true;
        break;
      }
      asked += 1;
      verdict = await checks.lapsed({
        runId: null,
        loopId: id,
        documentId: loop.docs[0] ?? null,
        task,
        today,
      });
    }
    // No model, or one that cannot answer now, will not answer the next either.
    if (verdict === "unchecked" || verdict === "unavailable") break;
    if (verdict === "standing" || !deps.isEnabled()) continue;
    await strike(deps, loop, history, task, result);
  }
  if (result.struck + result.proposed > 0)
    deps.log.info(
      `Tasks whose day is over: ${result.struck} struck, ${result.proposed} proposed to strike`,
    );
  return result;
}

async function strike(
  deps: TaskLapseDeps,
  loop: OpenLoopRow,
  history: OpenLoopLedgerEntry[],
  task: DatedTask,
  result: TaskLapseResult,
): Promise<void> {
  const now = deps.clock();
  const reason = `It was for ${describeSchedule(task.day, now)}, which has passed.`;
  if (isOwnedTask(loop) && !deps.autoApply) {
    const proposed = await deps.writeGate.proposeTaskChange(
      loop.id,
      { kind: "strike", reason, evidence: [], runId: TASK_LAPSE_RUN_ID, proposedAt: now },
      now,
    );
    if (proposed) result.proposed += 1;
    return;
  }
  const applied = await deps.writeGate.autoApplyTaskChange(
    loop.id,
    {
      kind: "strike",
      reason,
      evidence: [],
      runId: TASK_LAPSE_RUN_ID,
      basedOnSeq: history.findLast((entry) => entry.event !== null)?.seq ?? null,
      basedOnProposal: null,
      basedOnUpdate: loop.lastUpdate,
    },
    now,
  );
  // It changed while the model answered; the next pass judges it as it stands.
  if (!applied.applied) return;
  result.struck += 1;
  await deps.refreshMirror(loop.id);
  await deps.writeGate.cancelScheduledRunsForLoop(loop.id);
  await deps.writeGate.dropObservationsForResolvedLoop(loop.id, now);
}

/** Open tasks and offered suggestions with a deadline and no proposal waiting on the user. */
function candidateIds(db: Database.Database): string[] {
  return db
    .prepare<[], { id: string }>(
      `SELECT id FROM open_loops
        WHERE state = 'open' AND ignored = 0 AND deadline_json IS NOT NULL
          AND proposed_change_json IS NULL
          AND ${knowledgeOwnerReadPredicate(db, "open_loops.id")}
        ORDER BY id`,
    )
    .all()
    .map((row) => row.id);
}

/** The task with its firm day, when that day is over and no later plan replaces it. */
function pastDatedTask(loop: OpenLoopRow, today: string): DatedTask | null {
  const day = firmDueDay(loop.deadline);
  if (day === null || day >= today) return null;
  const plan = loop.scheduledFor;
  // A month plan (`YYYY-MM`) runs to the end of its month.
  if (plan !== null && (plan === "someday" || plan >= today.slice(0, plan.length))) return null;
  const type = (loop.deadline as { type: string }).type;
  return { title: loop.title, description: loop.description, day, type };
}

/** The user reopened the task, undid its closing, or declined to strike it. */
function userKeptTask(history: OpenLoopLedgerEntry[]): boolean {
  return (
    userAuthoredTaskFields(history).has("state") ||
    history.some(
      ({ event }) =>
        event?.kind === "proposal_kept" && event.before?.proposedChange?.kind === "strike",
    )
  );
}
