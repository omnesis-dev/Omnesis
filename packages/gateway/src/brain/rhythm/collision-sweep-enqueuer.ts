// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The collision sweep enqueuer — one due-gated pass that finds structural
 * collisions and seeds a `synthesis` run per candidate to JUDGE whether the
 * relation is real. Three deterministic generators ride one cadence:
 *   - loops sharing a person / document / deadline day (importance-ranked,
 *     take priority) and pairs of temporal annotations whose intervals overlap
 *     inside the forward horizon (soonest first) — the "collision" focus,
 *     sharing one per-sweep budget, gated by `brain.collision.enabled`;
 *   - groups of live annotations sharing a subject + claimType yet
 *     disagreeing on the claim — the "annotation-contradiction" focus, its
 *     own budget, gated by `brain.collision.annotationContradictions`.
 * Over-produce cheaply here; the judge grounds against the source documents.
 * Each arm's candidate selection reads a whole ledger, so it runs through
 * `CollisionSweepReads` (an io read worker in the gateway) and the pass itself
 * only enqueues what comes back.
 *
 * Independent of the noticing producer — all ride the `synthesis` kind.
 * Bounded per sweep; a candidate already covered by an active brief is
 * filtered by the candidate finder, and the per-set dedupe key folds a
 * re-detected group.
 */

import { collisionDedupeSuffix } from "../reconcile/collision-candidates.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import {
  synthesisCollisionDedupeKey,
  synthesisAnnotationContradictionDedupeKey,
} from "../run-payloads.js";
import {
  getCognitionEngineState,
  COGNITION_COLLISION_LAST_RUN_KEY,
} from "../storage/engine-state.js";
import { directReadPort } from "../../scheduler/read-port.js";
import { COLLISION_SWEEP_READS, type CollisionSweepReads } from "./collision-sweep-reads.js";
import type Database from "better-sqlite3";
import type { Logger } from "@omnesis/core";
import type { DailyEnqueuerWriteOps } from "./daily-enqueuer.js";
import type { Clock } from "../storage/types.js";

type Db = Database.Database;

export interface CollisionSweepDeps {
  /** The handle the cadence marker is read from, and the candidates when `reads` is absent. */
  db: Db;
  /**
   * Where the arms' candidate selection runs: the gateway passes its io read
   * worker. Absent, the selection reads `db` directly.
   */
  reads?: CollisionSweepReads;
  writeGate: DailyEnqueuerWriteOps;
  clock: Clock;
  /** Session boundary for recovering a lost final time-overlap claim. */
  startedAt?: number;
  /** Minimum hours between sweeps. */
  getCadenceHours: () => number;
  /** Max collision-judge runs to enqueue per sweep. */
  getMaxPerSweep: () => number;
  /** Self person id, excluded from the person-collision signal (on everything). */
  getSelfPersonId: () => string | null;
  /** Forward horizon (days) for temporal-annotation interval collisions. */
  getTimeHorizonDays: () => number;
  /**
   * Whether the loop-join + time-overlap arms run this pass (the
   * `brain.collision.enabled` verdict). Absent = true, so direct callers
   * exercising the classic sweep keep its historical behaviour.
   */
  getLoopCollisionsEnabled?: () => boolean;
  tasksEnabled?: () => boolean;
  getExcludedSources?: () => readonly string[];
  /** Annotation-contradiction arm (`brain.collision.annotationContradictions.enabled`). Absent = off. */
  getAnnotationContradictionsEnabled?: () => boolean;
  /** Max annotation-contradiction judge runs per sweep (its own budget). */
  getAnnotationContradictionsMaxPerSweep?: () => number;
  log: Logger;
  idGen?: () => string;
}

export interface CollisionSweepPassResult {
  fired: boolean;
  enqueued: number;
}

export async function runCollisionSweepPass(
  deps: CollisionSweepDeps,
): Promise<CollisionSweepPassResult> {
  const now = deps.clock();
  const cadenceMs = Math.max(1, deps.getCadenceHours()) * 3_600_000;
  const lastRaw = getCognitionEngineState(deps.db, COGNITION_COLLISION_LAST_RUN_KEY);
  const last = lastRaw === null ? 0 : Number(lastRaw);
  if (Number.isFinite(last) && now - last < cadenceMs) return { fired: false, enqueued: 0 };

  const idGen = deps.idGen ?? (() => crypto.randomUUID());
  const reads = deps.reads ?? directReadPort(COLLISION_SWEEP_READS, deps.db);
  let enqueued = 0;
  if (deps.getLoopCollisionsEnabled?.() ?? true) {
    const maxPerSweep = Math.max(1, deps.getMaxPerSweep());
    const candidates =
      deps.tasksEnabled?.() === false
        ? []
        : await reads.collisionLoopCandidates({
            limit: maxPerSweep,
            selfPersonId: deps.getSelfPersonId(),
            now,
          });
    // Reserve one place for time-sensitive overlaps when both queues are
    // busy. With a single slot alternate priority by cadence bucket.
    const reserve = maxPerSweep > 1 || Math.floor(now / cadenceMs) % 2 === 1;
    const immediate = reserve ? candidates.slice(0, maxPerSweep - 1) : candidates;
    const enqueueLoop = async (c: (typeof candidates)[number]) => {
      await deps.writeGate.enqueueCognitionRun(
        {
          id: `run_${idGen()}`,
          kind: "synthesis",
          payload: { focus: "collision", loopIds: c.loopIds, matchedBy: c.matchedBy },
          dedupeKey: synthesisCollisionDedupeKey(collisionDedupeSuffix(c.loopIds)),
        },
        now,
      );
      enqueued += 1;
    };
    for (const c of immediate) await enqueueLoop(c);

    const timeCandidates =
      enqueued < maxPerSweep
        ? await reads.collisionTemporalCandidates({
            limit: maxPerSweep - enqueued,
            now,
            ...(deps.startedAt !== undefined ? { startedAt: deps.startedAt } : {}),
            horizonDays: Math.max(1, deps.getTimeHorizonDays()),
          })
        : [];
    for (const c of timeCandidates) {
      const result = await deps.writeGate.enqueueCognitionRun(
        {
          id: `run_${idGen()}`,
          kind: "synthesis",
          ...(c.abandonedRunId !== undefined && deps.startedAt !== undefined
            ? { replaceAbandoned: { runId: c.abandonedRunId, startedAt: deps.startedAt } }
            : {}),
          payload: {
            focus: "collision",
            temporalAnnotationIds: c.temporalAnnotationIds,
            temporalVersions: c.temporalVersions,
            matchedBy: c.matchedBy,
          },
          dedupeKey: synthesisCollisionDedupeKey(collisionDedupeSuffix(c.temporalAnnotationIds)),
        },
        now,
      );
      if (result.outcome !== "deferred") enqueued += 1;
    }
    const overflow = candidates[immediate.length];
    if (overflow && enqueued < maxPerSweep) await enqueueLoop(overflow);
  }

  // Annotation contradictions ride their own budget — they repair the memory
  // tier, not the loop store, so a busy loop-collision day must not starve
  // them (and vice versa). The completed-run memory in the finder keeps a
  // settled false positive from being re-paid every sweep.
  if (deps.getAnnotationContradictionsEnabled?.() ?? false) {
    const annoMax = Math.max(1, deps.getAnnotationContradictionsMaxPerSweep?.() ?? 2);
    const exclusions = () => [
      ...(deps.getExcludedSources?.() ?? []),
      ...(deps.tasksEnabled?.() === false ? [OPEN_LOOP_SOURCE_ID] : []),
    ];
    const excludedSources = exclusions();
    const scope = JSON.stringify(excludedSources);
    const changed = () => JSON.stringify(exclusions()) !== scope;
    const groups = await reads.collisionAnnotationContradictions({ max: annoMax, excludedSources });
    // A new source selection may uncover different groups. Leave the marker
    // due so the next tick refills the budget on the worker. Already queued
    // groups fold by key and recheck the current selection at claim time.
    if (changed()) return { fired: true, enqueued };
    for (const c of groups) {
      await deps.writeGate.enqueueCognitionRun(
        {
          id: `run_${idGen()}`,
          kind: "synthesis",
          payload: {
            focus: "annotation-contradiction",
            annotationIds: c.annotationIds,
            store: c.store,
          },
          dedupeKey: synthesisAnnotationContradictionDedupeKey(
            collisionDedupeSuffix(c.annotationIds),
          ),
        },
        now,
      );
      enqueued += 1;
      if (changed()) return { fired: true, enqueued };
    }
  }
  // Marker LAST so a crash replays; the per-candidate dedupe keys fold.
  await deps.writeGate.setCognitionEngineState(COGNITION_COLLISION_LAST_RUN_KEY, String(now));
  if (enqueued > 0) deps.log.info(`collision sweep enqueued ${enqueued} judge run(s)`);
  return { fired: true, enqueued };
}
