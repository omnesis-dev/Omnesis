// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Only an isolated synthetic gateway can hand Watch's clock to a replay.
 * The driver owns the two periodic tasks in this mode. Wall time continues to
 * run for IO, model timeouts and the workers building the index.
 */
import { setTimeout as delay } from "node:timers/promises";
import { createLogger, experimentalEnabled, syntheticEnabled } from "@omnesis/core";
import { z } from "zod";
import { getIndexedDocumentStates } from "../indexer/db.js";
import { WriteLease } from "./write-lease.js";
import type { Db } from "../data/types.js";
import type { PeriodicTask } from "../scheduler/types.js";
import type { WatchV2Host } from "./host.js";
import type { WatchV2Engine } from "./engine-task.js";
import type { WatchFiring } from "@omnesis/watch";

const log = createLogger("gateway").child("watch-v2:replay");
const instant = z.iso.datetime();
export const replayStep = z
  .object({
    at: instant,
    beforeArrival: z.boolean().optional(),
    indexExternalIds: z.array(z.string().min(1).max(1024)).max(5000).optional(),
  })
  .strict();

type Step = z.infer<typeof replayStep>;
type Identity = Pick<WatchFiring, "seq" | "nodeId" | "keyHash">;
function identity(id: string, f: Identity): string {
  return JSON.stringify([id, f.seq, f.nodeId, f.keyHash]);
}

export function watchReplayClock(): ReplayClock | undefined {
  const start = process.env.OMNESIS_WATCHBENCH_START;
  if (!start || !syntheticEnabled() || !experimentalEnabled()) return undefined;
  return new ReplayClock(Date.parse(instant.parse(start)));
}

export class ReplayClock {
  private readonly observations = new Map<string, { observedAt: string; key: string }>();
  constructor(private ms: number) {}
  readonly now = (): number => this.ms;
  readonly observe = (id: string, firing: WatchFiring): void => {
    const k = identity(id, firing);
    if (!this.observations.has(k))
      this.observations.set(k, { observedAt: new Date(this.ms).toISOString(), key: firing.key });
  };
  observation(id: string, firing: Identity) {
    const seen = this.observations.get(identity(id, firing));
    if (!seen) throw new Error("Firing predates the replay. Start with an empty gateway.");
    return seen;
  }

  /**
   * Stop at each pending timer, including ones newly armed by another timer.
   * Before an arrival, leave timers at the exact destination to the pass that
   * reads that arrival, preserving the engine's cancel-at-deadline rule.
   */
  async advance(step: Step, evaluate: () => Promise<number | null>): Promise<void> {
    const target = Date.parse(step.at);
    if (!Number.isFinite(target) || target < this.ms) throw new Error("Invalid replay instant");
    if (step.beforeArrival && target === this.ms) return;
    for (let i = 0; i < 10000; i++) {
      const next = await evaluate();
      if (target === this.ms) return;
      if (next !== null && next <= this.ms) throw new Error("Watch timer failed to advance");
      this.ms = Math.min(target, next ?? target);
      if (step.beforeArrival && this.ms === target) return;
    }
    throw new Error("Too many Watch timer boundaries in one replay step");
  }
}

async function run<T>(task: PeriodicTask<unknown, T>): Promise<T> {
  const started = Date.now();
  const result = await task.run(task.initialArgs, {
    log,
    signal: new AbortController().signal,
    elapsedMs: () => Date.now() - started,
    shouldYield: () => false,
  });
  if (result.kind !== "done") throw new Error("Unexpected yield during Watch replay");
  return result.value;
}

// Wait for the precise revisions in this step, not an unrelated aggregate
// "index idle" signal. Fixture ids must be unique across source accounts.
async function waitForIndex(db: Db, indexDb: Db, ids: string[]) {
  if (!ids.length) return [];
  const rows = db
    .prepare<
      [string],
      { id: string; external_id: string; content_hash: string; updated_at: string }
    >(
      "SELECT id, external_id, content_hash, updated_at FROM documents WHERE external_id IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(ids));
  if (rows.length !== ids.length || new Set(rows.map((r) => r.external_id)).size !== ids.length)
    throw new Error("Watch replay expected unique ingested documents");
  const deadline = Date.now() + 120000;
  // Publishing the semantic event before the structural document has its
  // people would let recall look up a journal revision that does not exist yet.
  const settled = db.prepare<[string]>(
    "SELECT 1 FROM documents WHERE id = ? AND people_resolved_at IS NOT NULL",
  );
  let remaining = rows;
  while (remaining.length) {
    const indexed = getIndexedDocumentStates(
      indexDb,
      remaining.map((r) => r.id),
    );
    remaining = remaining.filter((r) => {
      const state = indexed.get(r.id);
      return (
        state?.contentHash !== r.content_hash ||
        state.sourceEventAt !== r.updated_at ||
        !settled.get(r.id)
      );
    });
    if (!remaining.length) break;
    if (Date.now() >= deadline)
      throw new Error(
        `Watch replay still waiting for ${remaining.length} indexed and resolved revisions`,
      );
    await delay(100);
  }
  return rows.map(({ id, external_id }) => ({ id, externalId: external_id }));
}

async function drain(host: WatchV2Host): Promise<void> {
  const deadline = Date.now() + 90000;
  for (;;) {
    const result = await run(host.task);
    if (host.queue.dropped.documents || host.queue.dropped.rows)
      throw new Error("Watch replay input overflowed the materializer");
    if (result.idle && host.queue.depth === 0) return;
    if (Date.now() >= deadline) throw new Error("Watch materializer did not settle");
    await delay(result.deferred ? 100 : 0);
  }
}

async function evaluate(engine: WatchV2Engine): Promise<number | null> {
  for (let i = 0; i < 10000; i++) {
    await run(engine.task);
    const { held, journalHead } = await engine.liveState();
    let next: number | null = null;
    let behind = false;
    for (const watch of engine.definitions.active()) {
      const state = held.get(watch.id);
      if ((state?.cursorSeq ?? watch.fromSeq) < journalHead) behind = true;
      const due = state?.nextDueAtMs;
      if (due != null) next = Math.min(next ?? due, due);
    }
    if (!behind) return next;
    await delay(0);
  }
  throw new Error("Watch evaluation did not reach the journal head");
}

export function watchReplay(
  clock: ReplayClock,
  host: WatchV2Host,
  engine: WatchV2Engine,
  db: Db,
  indexDb: Db,
) {
  const steps = new WriteLease();
  const external = db.prepare<[string], { external_id: string }>(
    "SELECT external_id FROM documents WHERE id = ?",
  );
  const known = new Map<string, string>();
  return {
    now: clock.now,
    step: (step: Step) =>
      steps.run(async () => {
        if (Date.parse(step.at) < clock.now()) throw new Error("Cannot replay backwards");
        const indexed = await waitForIndex(db, indexDb, step.indexExternalIds ?? []);
        await drain(host);
        await clock.advance(step, () => evaluate(engine));
        return {
          at: new Date(clock.now()).toISOString(),
          head: host.store.head(),
          indexed,
          watches: engine.definitions.list().map(({ id, status, note }) => ({
            id,
            status,
            note,
            pending: engine.pending(id),
            firings: engine
              .firings(id)
              .filter((f) => !f.forced)
              .map((f) => ({
                ...f,
                ...clock.observation(id, f),
                externalIds: f.documentIds.flatMap((doc) => {
                  const value = known.get(doc) ?? external.get(doc)?.external_id;
                  if (!value) return [];
                  known.set(doc, value);
                  return [value];
                }),
              })),
          })),
        };
      }),
  };
}
