// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The decay engine's sweep — schedules agent status-checks on stale
 * open loops with exponential back-off, so loops whose relevant data
 * was filtered out (or dried up) still get revisited, demoted, and
 * eventually deleted by the agent's judgment. Never a blind reaper: the
 * sweep only ENQUEUES checks; keep/demote/delete is always the agent.
 *
 * Scheduling shape: the check for a loop is enqueued as a future-dated
 * `time_based` run (`notBefore` = the due time — the run queue's own
 * `next_attempt_at` gate delivers it), with one fold key per loop so at
 * most one pending check exists per loop and a rescheduling sweep just
 * folds the schedule forward.
 *
 * Back-off: `base·2^n` after the loop's `last_update`, capped, where
 * `n` = `decay_check_count` (checks kept since the loop was last
 * reinforced; see `storage/open-loops.ts`). A kept check increments the
 * counter (the next check is twice as far out); any reinforcement
 * resets it.
 *
 * Sweeps are gated on the decay dirty-mark, never kick-chained: every
 * loop mutation bumps `decay_dirty_version`, and the sweep does zero
 * work while the version and scheduling policy still match. The
 * version is read BEFORE the scan and recorded after — a mutation
 * landing mid-sweep leaves dirty > swept, so the next tick sweeps
 * again (the DirtyMarks OCC shape).
 */

import {
  decayCheckRunDedupeKey,
  DECAY_CHECK_DEDUPE_PREFIX,
  type CognitionDecayCheckRunPayload,
} from "../run-payloads.js";
import {
  COGNITION_DECAY_SWEPT_VERSION_KEY,
  getCognitionEngineState,
  readCognitionDecayDirtyVersion,
  readCognitionDecaySweptVersion,
} from "../storage/engine-state.js";
import { listDecayCandidateLoops, type DecayCandidateLoop } from "../storage/open-loops.js";
import { deadlineDueDay } from "../deadlines.js";
import { pendingDecaySchedules } from "../storage/run-queue.js";
import type Database from "better-sqlite3";
import type { Logger } from "@omnesis/core";
import type { EnqueueCognitionRunInput, EnqueueCognitionRunResult } from "../storage/run-queue.js";
import type { Clock } from "../storage/types.js";

type Db = Database.Database;
const DECAY_POLICY_KEY = "decay_schedule_policy";

export interface DecayBackoffConfig {
  /** Delay before a fresh (or freshly reinforced) UNDATED loop's first check. */
  backoffBaseMs: number;
  /** Ceiling on the check interval (~1 month by default). */
  backoffCapMs: number;
  /**
   * Dense floor for a DATED loop: the minimum interval near/past its deadline.
   * A loop at or past its deadline is re-checked on this floor and NEVER backs
   * off toward auto-deletion.
   */
  datedFloorMs: number;
  /**
   * Fraction (0-1) of the time remaining to a future deadline to wait before
   * the next check — value-of-information spacing, so the agent polls more
   * densely as the deadline nears.
   */
  datedFraction: number;
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
}

/**
 * When the next status-check for a loop is due — the anti-Zeigarnik split.
 *
 * - **Dated, pre-deadline** → a tension ramp: wait `datedFraction ×
 *   time-remaining`, floored at `datedFloorMs` and capped, so checks bunch up
 *   as the deadline nears. Importance shortens the interval (an important loop
 *   is revisited more persistently).
 * - **Dated, at/past deadline** → the dense `datedFloorMs` floor; an overdue
 *   loop NEVER widens toward auto-deletion — the agent owns deletion.
 * - **Undated** → keep fade-and-forget (`base·2^count`), but importance
 *   stretches the curve so an important loop decays slower.
 *
 * Pure — tests compress a month to milliseconds through the config.
 */
export function nextDecayCheckAt(
  loop: Pick<DecayCandidateLoop, "lastUpdate" | "decayCheckCount" | "importance" | "deadline">,
  cfg: DecayBackoffConfig,
  now: number,
): number {
  // Importance in [1, 2] as a divisor: importance 1 halves the interval (more
  // persistent revisits), importance 0 leaves it as-is (fades on schedule).
  const importanceScale = 1 + clamp01(loop.importance);
  const dueDay = deadlineDueDay(loop.deadline);
  if (dueDay !== null) {
    // Deadline = end of the loop's LOCAL due day (no `Z` → parsed local).
    const deadlineMs = Date.parse(`${dueDay}T23:59:59.999`);
    const remaining = Number.isNaN(deadlineMs) ? 0 : deadlineMs - now;
    if (remaining > 0) {
      const interval = Math.min(
        cfg.backoffCapMs,
        Math.max(cfg.datedFloorMs, (remaining * cfg.datedFraction) / importanceScale),
      );
      return now + interval;
    }
    return now + cfg.datedFloorMs;
  }
  const backoff = Math.min(
    cfg.backoffCapMs,
    (cfg.backoffBaseMs * 2 ** loop.decayCheckCount) / importanceScale,
  );
  return loop.lastUpdate + backoff;
}

/** The write-gate slice the sweep mutates through. */
export interface DecaySweepWriteOps {
  enqueueCognitionRun(
    input: EnqueueCognitionRunInput,
    now: number,
  ): Promise<EnqueueCognitionRunResult>;
  retractUnclaimedCognitionRuns(dedupeKeys: string[]): Promise<number>;
  setCognitionEngineState(key: string, value: string): Promise<void>;
}

export interface DecaySweepDeps {
  db: Db;
  writeGate: DecaySweepWriteOps;
  clock: Clock;
  getBackoff: () => DecayBackoffConfig;
  log: Logger;
  idGen?: () => string;
  startedAt?: number;
  /** One boot check, then another when every prior claim has aged out. */
  inspectPriorClaims?: boolean;
}

export interface DecaySweepPassResult {
  /** False = dirty-mark unchanged; the pass did zero work. */
  swept: boolean;
  /** Checks enqueued or rescheduled (folded) this pass. */
  scheduled: number;
  /** Pending checks retracted (loop no longer open). */
  cancelled: number;
}

/** One dirty-gated pass. Called from the rhythm task each tick. */
export async function runDecaySweepPass(deps: DecaySweepDeps): Promise<DecaySweepPassResult> {
  const dirtyVersion = readCognitionDecayDirtyVersion(deps.db);
  const cfg = deps.getBackoff();
  const policy = JSON.stringify([
    cfg.backoffBaseMs,
    cfg.backoffCapMs,
    cfg.datedFloorMs,
    cfg.datedFraction,
  ]);
  const priorPolicy = getCognitionEngineState(deps.db, DECAY_POLICY_KEY);
  const policyChanged = policy !== priorPolicy;
  const clean = !policyChanged && dirtyVersion === readCognitionDecaySweptVersion(deps.db);
  if (clean && !deps.inspectPriorClaims) {
    return { swept: false, scheduled: 0, cancelled: 0 };
  }

  // A crash after the first changed schedule must force reconciliation
  // even if the operator restores the old policy before the next tick.
  // Publish a matching policy only after every replacement has settled.
  if (policyChanged && priorPolicy)
    await deps.writeGate.setCognitionEngineState(DECAY_POLICY_KEY, "");

  const now = deps.clock();
  const idGen = deps.idGen ?? (() => crypto.randomUUID());
  const pending = pendingDecaySchedules(deps.db, DECAY_CHECK_DEDUPE_PREFIX, deps.startedAt, now);
  if (clean && ![...pending.values()].includes(null))
    return { swept: false, scheduled: 0, cancelled: 0 };
  const loops = listDecayCandidateLoops(deps.db);

  let scheduled = 0;
  let deferred = false;
  for (const loop of loops) {
    // A global dirty tick is not evidence of a change to this loop. Folding an
    // unchanged row would push dated work forward and erase its retry count.
    const dedupeKey = decayCheckRunDedupeKey(loop.id);
    const scheduleKey = JSON.stringify([
      loop.lastUpdate,
      loop.decayCheckCount,
      loop.importance,
      deadlineDueDay(loop.deadline),
      policy,
    ]);
    const existing = pending.get(dedupeKey);
    pending.delete(dedupeKey);
    if (existing === scheduleKey) continue;
    const payload: CognitionDecayCheckRunPayload = { decayCheckLoopId: loop.id, scheduleKey };
    const result = await deps.writeGate.enqueueCognitionRun(
      {
        id: `run_${idGen()}`,
        kind: "time_based",
        payload,
        notBefore: nextDecayCheckAt(loop, cfg, now),
        dedupeKey,
        ...(deps.startedAt !== undefined ? { decaySessionStart: deps.startedAt } : {}),
      },
      now,
    );
    if (result.outcome === "deferred") deferred = true;
    else scheduled += 1;
  }

  // Retract pending checks for loops that are no longer open (closed or
  // deleted) — the run would only burn a model call to
  // discover there is nothing to check. A check already claimed is left to
  // settle: it may be the very run that closed its loop.
  const staleKeys = [...pending.keys()];
  const cancelled =
    staleKeys.length > 0 ? await deps.writeGate.retractUnclaimedCognitionRuns(staleKeys) : 0;

  // Leave this generation outstanding across restarts until the claim
  // settles. Other loops already match by key.
  if (!deferred) {
    if (policyChanged) await deps.writeGate.setCognitionEngineState(DECAY_POLICY_KEY, policy);
    await deps.writeGate.setCognitionEngineState(
      COGNITION_DECAY_SWEPT_VERSION_KEY,
      String(dirtyVersion),
    );
  }
  if (scheduled > 0 || cancelled > 0) {
    deps.log.info(`decay sweep: ${scheduled} check(s) scheduled, ${cancelled} retracted`);
  }
  return { swept: true, scheduled, cancelled };
}
