// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Tests for the cross-loop collision finder: person / doc / deadline-day
 * collisions, merge across signals, self exclusion, the observation coverage
 * filter, ranking + limit, and the sweep producer that seeds `synthesis`
 * collision runs. Fixture data invented.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { createLogger, type TemporalPrecision } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { createOpenLoop, updateOpenLoop } from "../storage/open-loops.js";
import { createObservation, transitionObservation } from "../storage/observations.js";
import {
  claimDueCognitionRuns,
  COGNITION_RUN_STALE_MS,
  completeCognitionRun,
  DEFAULT_COGNITION_RUN_MAX_ATTEMPTS,
  enqueueCognitionRun,
  failCognitionRun,
  getCognitionRun,
  listCognitionRuns,
} from "../storage/run-queue.js";
import {
  synthesisCollisionDedupeKey,
  synthesisAnnotationContradictionDedupeKey,
} from "../run-payloads.js";
import { runCollisionSweepPass } from "../rhythm/collision-sweep-enqueuer.js";
import {
  insertTemporalAnnotation,
  updateTemporalAnnotation,
} from "../../enrichment/temporal-annotations/storage.js";
import { createDocAnnotation, updateDocAnnotation } from "../storage/annotations.js";
import { createPersonAnnotation } from "../storage/person-annotations.js";
import {
  findCollisionCandidates,
  findTemporalAnnotationCollisionCandidates,
  findAnnotationContradictionCandidates,
  collisionDedupeSuffix,
  TEMPORAL_COLLISION_PAIRS_SQL,
} from "./collision-candidates.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

const log = createLogger("test").child("collision");
const NOW = Date.parse("2026-07-02T10:00:00.000Z");

function testDbPath(): string {
  return fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
}
function cleanupDb(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

interface LoopOpts {
  importance?: number;
  actors?: string[];
  involved?: string[];
  docs?: string[];
  deadline?: unknown;
}
function loop(db: Db, id: string, opts: LoopOpts = {}): void {
  createOpenLoop(
    db,
    {
      id,
      createdByRun: "r",
      title: id,
      confidence: 0.9,
      importance: opts.importance ?? 0.5,
      ...(opts.actors ? { actors: opts.actors } : {}),
      ...(opts.involved ? { involved: opts.involved } : {}),
      ...(opts.docs ? { docs: opts.docs } : {}),
      ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
    },
    NOW,
  );
}

/** Record a settled (completed, no-observation) collision-judge run for a loop set. */
function markJudged(
  db: Db,
  loopIds: string[],
  completedAt: number,
  temporalVersions?: number[],
): void {
  db.prepare(
    `INSERT INTO cognition_runs
       (id, kind, dedupe_key, status, next_attempt_at, enqueued_at, completed_at,payload_json)
     VALUES (?, 'synthesis', ?, 'completed', 0, 0, ?,?)`,
  ).run(
    `run_${randomUUID()}`,
    synthesisCollisionDedupeKey(collisionDedupeSuffix(loopIds)),
    completedAt,
    JSON.stringify({ temporalVersions }),
  );
}

function observe(db: Db, id: string, relatedLoopIds: string[]): void {
  createObservation(db, { id, createdByRun: "r", summary: "these relate", relatedLoopIds }, NOW);
}

describe("findCollisionCandidates", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  test("no collision below two loops or with no shared key", () => {
    loop(db, "L1", { actors: ["p1"], docs: ["d1"] });
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
    loop(db, "L2", { actors: ["p2"], docs: ["d2"] }); // disjoint
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
  });

  test("a shared person, doc, or deadline-day each yields a collision", () => {
    loop(db, "P1", { actors: ["shared-person"] });
    loop(db, "P2", { involved: ["shared-person"] });
    loop(db, "D1", { docs: ["shared-doc"] });
    loop(db, "D2", { docs: ["shared-doc"] });
    loop(db, "T1", { deadline: { type: "by", date: "2026-08-01" } });
    loop(db, "T2", { deadline: { type: "on_day", date: "2026-08-01" } });
    const cands = findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW });
    const byTag = new Map(cands.map((c) => [c.matchedBy.join("|"), c.loopIds]));
    expect(byTag.get("person:shared-person")).toEqual(["P1", "P2"]);
    expect(byTag.get("doc:shared-doc")).toEqual(["D1", "D2"]);
    expect(byTag.get("deadline-day:2026-08-01")).toEqual(["T1", "T2"]);
  });

  test("a pair colliding on several signals merges into one candidate carrying all tags", () => {
    loop(db, "L1", { actors: ["p1"], docs: ["d1"] });
    loop(db, "L2", { actors: ["p1"], docs: ["d1"] });
    const cands = findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW });
    expect(cands).toHaveLength(1);
    expect(cands[0]!.loopIds).toEqual(["L1", "L2"]);
    expect(cands[0]!.matchedBy).toEqual(["doc:d1", "person:p1"]);
  });

  test("self is excluded from the person signal", () => {
    loop(db, "L1", { actors: ["self"] });
    loop(db, "L2", { actors: ["self"] });
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: "self", now: NOW })).toEqual([]);
    // but a non-self shared person still collides
    loop(db, "L3", { actors: ["self", "friend"] });
    loop(db, "L4", { actors: ["self", "friend"] });
    const cands = findCollisionCandidates(db, { limit: 10, selfPersonId: "self", now: NOW });
    expect(cands.map((c) => c.loopIds)).toContainEqual(["L3", "L4"]);
    expect(cands.every((c) => !c.matchedBy.includes("person:self"))).toBe(true);
  });

  test("a candidate already spanned by an open observation is suppressed", () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toHaveLength(
      1,
    );
    observe(db, "obs_1", ["L1", "L2"]);
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
    // A held observation still covers its loops.
    transitionObservation(db, "obs_1", { state: "held" }, NOW + 1);
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
  });

  test("a shipped observation covers its loops for 14 days, a dropped one not at all", () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    observe(db, "obs_shipped", ["L1", "L2"]);
    transitionObservation(
      db,
      "obs_shipped",
      { state: "shipped", shipped: { conversationId: "conv_1", messageId: "msg_1" } },
      NOW,
    );
    const day = 86_400_000;
    expect(
      findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW + 13 * day }),
    ).toEqual([]);
    expect(
      findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW + 15 * day }),
    ).toHaveLength(1);

    loop(db, "L3", { actors: ["p3"] });
    loop(db, "L4", { actors: ["p3"] });
    observe(db, "obs_dropped", ["L3", "L4"]);
    transitionObservation(db, "obs_dropped", { state: "dropped", reason: "stale" }, NOW);
    expect(
      findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW }).map(
        (c) => c.loopIds,
      ),
    ).toEqual([["L3", "L4"]]);
  });

  test("ranks by max member importance and honours the limit", () => {
    loop(db, "A1", { actors: ["pa"], importance: 0.2 });
    loop(db, "A2", { actors: ["pa"], importance: 0.3 });
    loop(db, "B1", { actors: ["pb"], importance: 0.9 });
    loop(db, "B2", { actors: ["pb"], importance: 0.1 });
    const top = findCollisionCandidates(db, { limit: 1, selfPersonId: null, now: NOW });
    expect(top).toHaveLength(1);
    expect(top[0]!.loopIds).toEqual(["B1", "B2"]); // max importance 0.9 wins
    expect(top[0]!.score).toBe(0.9);
  });

  test("a non-positive limit returns nothing", () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    expect(findCollisionCandidates(db, { limit: 0, selfPersonId: null, now: NOW })).toEqual([]);
  });

  test("a group larger than the member cap keeps the highest-importance members", () => {
    for (let i = 1; i <= 9; i++) loop(db, `G${i}`, { actors: ["shared"], importance: i / 10 });
    const cands = findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW });
    expect(cands).toHaveLength(1);
    expect(cands[0]!.loopIds).toHaveLength(8); // MAX_GROUP_MEMBERS
    expect(cands[0]!.loopIds).not.toContain("G1"); // the lowest-importance loop is dropped
  });

  test("an open observation that is a strict SUPERSET of a candidate suppresses it", () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    loop(db, "L3", { importance: 0.9 }); // an unrelated third loop
    observe(db, "obs_1", ["L1", "L2", "L3"]);
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
  });

  test("a set the judge already settled (no observation) is not re-proposed until a member is touched", () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toHaveLength(
      1,
    );
    // The judge ran and noted no observation (a negative verdict), after the loops.
    markJudged(db, ["L1", "L2"], NOW + 1000);
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toEqual([]);
    // A member is touched afterwards → new evidence → the set is re-proposed.
    updateOpenLoop(db, "L1", { importance: 0.6 }, NOW + 2000);
    expect(findCollisionCandidates(db, { limit: 10, selfPersonId: null, now: NOW })).toHaveLength(
      1,
    );
  });
});

describe("collisionDedupeSuffix", () => {
  test("is order-independent over the loop set", () => {
    expect(collisionDedupeSuffix(["b", "a"])).toBe("a,b");
    expect(collisionDedupeSuffix(["a", "b"])).toBe(collisionDedupeSuffix(["b", "a"]));
  });
});

describe("runCollisionSweepPass", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  test("enqueues a synthesis collision run per candidate, then respects its cadence", async () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    const writeGate = directWriteGate(db);
    let now = NOW;
    let seq = 0;
    const deps = {
      db,
      writeGate,
      clock: () => now,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 5,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
      idGen: () => `c${++seq}`,
    };

    const first = await runCollisionSweepPass(deps);
    expect(first).toEqual({ fired: true, enqueued: 1 });
    const runs = listCognitionRuns(db, { limit: 10 });
    const synth = runs.filter((r) => r.kind === "synthesis");
    expect(synth).toHaveLength(1);
    expect((synth[0]!.payload as { focus: string }).focus).toBe("collision");

    // Within cadence → no fire.
    now = NOW + 60 * 60 * 1000;
    expect(await runCollisionSweepPass(deps)).toEqual({ fired: false, enqueued: 0 });

    // Past cadence, but the same pair folds on its dedupe key → still one run.
    now = NOW + 25 * 60 * 60 * 1000;
    const third = await runCollisionSweepPass(deps);
    expect(third.fired).toBe(true);
    expect(listCognitionRuns(db, { limit: 10 }).filter((r) => r.kind === "synthesis")).toHaveLength(
      1,
    );
  });
});

// ── time-interval collisions ───────────────────────────────────────────────

const DAY = 24 * 3_600_000;

interface TemporalAnnotationOpts {
  precision?: TemporalPrecision;
  docs?: string[];
  kind?: string;
}
function temporalAnnotation(
  db: Db,
  id: string,
  startMs: number,
  endMs: number,
  opts: TemporalAnnotationOpts = {},
): void {
  insertTemporalAnnotation(
    db,
    {
      id,
      intervalStartMs: startMs,
      intervalEndMs: endMs,
      precision: opts.precision ?? "range",
      canonical: null,
      sentence: id,
      kind: opts.kind ?? null,
      documentIds: opts.docs ?? [],
      createdByRun: "r",
    },
    NOW,
  );
}

describe("findTemporalAnnotationCollisionCandidates", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });
  const opts = { limit: 5, now: NOW, horizonDays: 60 };

  test("two annotations occupying overlapping days pair up, tagged with the overlap window", () => {
    // A week-long trip and a deadline that falls inside it.
    temporalAnnotation(db, "ta_trip", NOW + 10 * DAY, NOW + 17 * DAY);
    temporalAnnotation(db, "ta_deadline", NOW + 12 * DAY, NOW + 12 * DAY + DAY - 1, {
      precision: "day",
    });
    // A far-away unrelated annotation pairs with nothing.
    temporalAnnotation(db, "ta_solo", NOW + 40 * DAY, NOW + 40 * DAY + DAY - 1, {
      precision: "day",
    });
    const out = findTemporalAnnotationCollisionCandidates(db, opts);
    expect(out).toHaveLength(1);
    expect(out[0]!.temporalAnnotationIds).toEqual(["ta_deadline", "ta_trip"]);
    expect(out[0]!.matchedBy).toHaveLength(1);
    expect(out[0]!.matchedBy[0]).toMatch(/^time-overlap:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/);
  });

  test("pairs sharing a source document are the same event, not a collision", () => {
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES ('doc_x', 'prov', 'src', 'ext', 't', 'c', 'h', ${NOW}, ${NOW}, ${NOW}, ${NOW})`,
    ).run();
    temporalAnnotation(db, "ta_a", NOW + 5 * DAY, NOW + 6 * DAY, { docs: ["doc_x"] });
    temporalAnnotation(db, "ta_b", NOW + 5 * DAY, NOW + 6 * DAY, { docs: ["doc_x"] });
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(0);
  });

  test("coarse periods and over-wide ranges never join a collision", () => {
    // Year + month granularities overlap half the index by construction.
    temporalAnnotation(db, "ta_year", NOW, NOW + 365 * DAY, { precision: "year" });
    temporalAnnotation(db, "ta_month", NOW, NOW + 30 * DAY, { precision: "month" });
    // A range wider than the span cap (e.g. a certificate validity window).
    temporalAnnotation(db, "ta_wide", NOW, NOW + 90 * DAY);
    // One concrete day inside all of them.
    temporalAnnotation(db, "ta_day", NOW + 3 * DAY, NOW + 3 * DAY + DAY - 1, {
      precision: "day",
    });
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(0);
  });

  test("overlaps past the horizon or entirely in the past are ignored", () => {
    temporalAnnotation(db, "ta_past_a", NOW - 10 * DAY, NOW - 9 * DAY);
    temporalAnnotation(db, "ta_past_b", NOW - 10 * DAY, NOW - 9 * DAY + 3_600_000);
    temporalAnnotation(db, "ta_far_a", NOW + 90 * DAY, NOW + 91 * DAY);
    temporalAnnotation(db, "ta_far_b", NOW + 90 * DAY, NOW + 91 * DAY);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(0);
  });

  test("a judged pair stays settled until one of its entries is updated", () => {
    temporalAnnotation(db, "ta_a", NOW + 5 * DAY, NOW + 6 * DAY);
    temporalAnnotation(db, "ta_b", NOW + 5 * DAY, NOW + 6 * DAY);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(1);
    // Legacy completed turns did not always see the flagged pair.
    markJudged(db, ["ta_a", "ta_b"], NOW + 1000);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(1);
    markJudged(db, ["ta_a", "ta_b"], NOW + 3000, [1, 1]);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(0);
    // Touching one annotation re-opens the question.
    updateTemporalAnnotation(db, "ta_a", { sentence: "retimed thing" }, NOW + 2000);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)).toHaveLength(1);
  });

  test("a judged pair at the head of the window cannot starve a fresh pair past the limit", () => {
    // Judged pair overlaps soonest; the fresh pair sits later in the window.
    temporalAnnotation(db, "ta_j1", NOW + 2 * DAY, NOW + 3 * DAY);
    temporalAnnotation(db, "ta_j2", NOW + 2 * DAY, NOW + 3 * DAY);
    markJudged(db, ["ta_j1", "ta_j2"], NOW + 1000, [1, 1]);
    temporalAnnotation(db, "ta_f1", NOW + 20 * DAY, NOW + 21 * DAY);
    temporalAnnotation(db, "ta_f2", NOW + 20 * DAY, NOW + 21 * DAY);
    // The settled pair is excluded inside the query, so even limit 1 finds
    // the fresh pair instead of returning an empty page.
    const out = findTemporalAnnotationCollisionCandidates(db, { ...opts, limit: 1 });
    expect(out).toHaveLength(1);
    expect(out[0]!.temporalAnnotationIds).toEqual(["ta_f1", "ta_f2"]);
  });

  test("soonest overlap ranks first and the limit caps the pairs", () => {
    temporalAnnotation(db, "ta_l1", NOW + 20 * DAY, NOW + 21 * DAY);
    temporalAnnotation(db, "ta_l2", NOW + 20 * DAY, NOW + 21 * DAY);
    temporalAnnotation(db, "ta_e1", NOW + 2 * DAY, NOW + 3 * DAY);
    temporalAnnotation(db, "ta_e2", NOW + 2 * DAY, NOW + 3 * DAY);
    const out = findTemporalAnnotationCollisionCandidates(db, { ...opts, limit: 1 });
    expect(out).toHaveLength(1);
    expect(out[0]!.temporalAnnotationIds).toEqual(["ta_e1", "ta_e2"]);
  });
});

describe("runCollisionSweepPass with temporal annotation candidates", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  function interruptedPair() {
    temporalAnnotation(db, "ta_a", NOW + 5 * DAY, NOW + 6 * DAY);
    temporalAnnotation(db, "ta_b", NOW + 5 * DAY, NOW + 6 * DAY);
    const opts = { now: NOW, limit: 1, horizonDays: 60 };
    const [pair] = findTemporalAnnotationCollisionCandidates(db, opts);
    const id = "run_interrupted";
    const payload = { focus: "collision", ...pair };
    const dedupeKey = synthesisCollisionDedupeKey("ta_a,ta_b");
    enqueueCognitionRun(db, { id, kind: "synthesis", payload, dedupeKey }, NOW);
    const cap = DEFAULT_COGNITION_RUN_MAX_ATTEMPTS;
    let at = NOW;
    for (let n = 1; n <= cap; n++) {
      const [claim] = claimDueCognitionRuns(db, { now: at });
      expect(claim).toMatchObject({ id, attempts: n });
      if (n === cap) break;
      failCognitionRun(db, id, {
        terminal: false,
        errorMessage: "Retry",
        now: at,
        nextAttemptAt: at + 1000,
      });
      at += 1000;
    }
    const now = at + COGNITION_RUN_STALE_MS;
    const startedAt = at + 1;
    const deps = {
      db,
      startedAt,
      writeGate: directWriteGate(db),
      clock: () => now,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 1,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
      idGen: () => "successor",
    };
    return { id, at, now, payload, opts: { ...opts, now, startedAt }, deps };
  }

  test("replaces a previous session's lost final claim exactly once, after the stale interval", async () => {
    const { id, at, now, payload, opts, deps } = interruptedPair();
    const candidates = findTemporalAnnotationCollisionCandidates;
    expect(claimDueCognitionRuns(db, { now })).toEqual([]);
    expect(candidates(db, { ...opts, now: now - 1 })).toEqual([]);
    expect(candidates(db, { ...opts, startedAt: at, now: now + DAY })).toEqual([]);
    expect(candidates(db, { now, limit: 1, horizonDays: 60 })).toEqual([]);
    expect(candidates(db, opts)).toHaveLength(1);
    const end = NOW + 6 * DAY;
    expect(candidates(db, { ...opts, now: end })).toHaveLength(1);
    expect(candidates(db, { ...opts, now: end + 1 })).toEqual([]);
    // A duplicate run id must roll back retirement and leave the pass due.
    await expect(runCollisionSweepPass({ ...deps, idGen: () => "interrupted" })).rejects.toThrow(
      "replacement was not inserted",
    );
    expect(getCognitionRun(db, id)?.status).toBe("pending");
    expect(await runCollisionSweepPass(deps)).toEqual({ fired: true, enqueued: 1 });
    expect(getCognitionRun(db, id)).toMatchObject({ status: "failed", completedAt: now });
    const successor = getCognitionRun(db, "run_successor");
    expect(successor).toMatchObject({ status: "pending", attempts: 0 });
    expect(successor?.payload).toEqual(payload);
    expect(await runCollisionSweepPass({ ...deps, clock: () => now + DAY })).toEqual({
      fired: true,
      enqueued: 0,
    });
    expect(claimDueCognitionRuns(db, { now: now + DAY })).toMatchObject([
      { id: "run_successor", attempts: 1 },
    ]);
    expect(candidates(db, { ...opts, now: now + DAY })).toEqual([]);
  });

  test("a retry with attempts left keeps its backoff and leaves the slot for another pair", async () => {
    const { id, at, now, deps } = interruptedPair();
    failCognitionRun(db, id, {
      terminal: false,
      refundAttempt: true,
      errorMessage: "Wait",
      now: at,
      nextAttemptAt: now + DAY,
    });
    const before = getCognitionRun(db, id);
    temporalAnnotation(db, "ta_new_a", NOW + 8 * DAY, NOW + 9 * DAY);
    temporalAnnotation(db, "ta_new_b", NOW + 8 * DAY, NOW + 9 * DAY);
    expect(await runCollisionSweepPass(deps)).toEqual({ fired: true, enqueued: 1 });
    expect(getCognitionRun(db, id)).toEqual(before);
    expect(getCognitionRun(db, "run_successor")?.dedupeKey).toBe(
      synthesisCollisionDedupeKey("ta_new_a,ta_new_b"),
    );
  });

  test("a terminal failure spends only this pair's revision budget and frees the next sweep slot", () => {
    const { id, at, opts } = interruptedPair();
    failCognitionRun(db, id, {
      terminal: true,
      errorMessage: "Incomplete review",
      now: at,
      nextAttemptAt: at,
    });
    temporalAnnotation(db, "ta_next_a", NOW + 8 * DAY, NOW + 9 * DAY);
    temporalAnnotation(db, "ta_next_b", NOW + 8 * DAY, NOW + 9 * DAY);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)[0]?.temporalAnnotationIds).toEqual([
      "ta_next_a",
      "ta_next_b",
    ]);
    updateTemporalAnnotation(db, "ta_b", { sentence: "Different appointment" }, at);
    expect(findTemporalAnnotationCollisionCandidates(db, opts)[0]?.temporalAnnotationIds).toEqual([
      "ta_a",
      "ta_b",
    ]);
  });

  test.each(["settles", "is reclaimed", "is replaced"])(
    "a delayed sweep leaves the run alone if it %s before the write",
    async (change) => {
      const { id, now, deps } = interruptedPair();
      const gate = deps.writeGate;
      let before: ReturnType<typeof listCognitionRuns> | undefined;
      const pass = await runCollisionSweepPass({
        ...deps,
        writeGate: {
          ...gate,
          async enqueueCognitionRun(input, at) {
            if (change === "settles") completeCognitionRun(db, id, { usage: null, now });
            else if (change === "is replaced")
              await gate.enqueueCognitionRun({ ...input, id: "run_other" }, at);
            else {
              failCognitionRun(db, id, {
                terminal: false,
                errorMessage: "Wait",
                refundAttempt: true,
                now,
                nextAttemptAt: now,
              });
              claimDueCognitionRuns(db, { now });
            }
            before = listCognitionRuns(db, { limit: 10 });
            return gate.enqueueCognitionRun(input, at);
          },
        },
      });
      expect(before).toBeDefined();
      expect(pass).toEqual({ fired: true, enqueued: 0 });
      expect(listCognitionRuns(db, { limit: 10 })).toEqual(before);
    },
  );

  test("temporal annotation pairs fill the per-sweep budget left by the loop joins", async () => {
    // One loop-join candidate (shared doc) …
    loop(db, "loop_a", { docs: ["doc_shared"], importance: 0.9 });
    loop(db, "loop_b", { docs: ["doc_shared"], importance: 0.8 });
    // … and one temporal annotation pair.
    temporalAnnotation(db, "ta_a", NOW + 5 * DAY, NOW + 6 * DAY);
    temporalAnnotation(db, "ta_b", NOW + 5 * DAY, NOW + 6 * DAY);

    let seq = 0;
    const deps = {
      db,
      writeGate: directWriteGate(db),
      clock: () => NOW,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 3,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
      idGen: () => `t${++seq}`,
    };
    const out = await runCollisionSweepPass(deps);
    expect(out).toEqual({ fired: true, enqueued: 2 });
    const synth = listCognitionRuns(db, { limit: 10 }).filter((r) => r.kind === "synthesis");
    expect(synth).toHaveLength(2);
    const payloads = synth.map(
      (r) => r.payload as { loopIds?: string[]; temporalAnnotationIds?: string[] },
    );
    expect(payloads.some((p) => p.loopIds?.length === 2)).toBe(true);
    const temporalAnnotationRun = synth.find(
      (r) =>
        (r.payload as { temporalAnnotationIds?: string[] }).temporalAnnotationIds !== undefined,
    )!;
    expect(
      (temporalAnnotationRun.payload as { temporalAnnotationIds: string[] }).temporalAnnotationIds,
    ).toEqual(["ta_a", "ta_b"]);
    expect(temporalAnnotationRun.dedupeKey).toBe(synthesisCollisionDedupeKey("ta_a,ta_b"));
  });

  test("a busy sweep reserves a time slot and still observes the total cap", async () => {
    for (let i = 0; i < 3; i++) {
      loop(db, `first_${i}`, { docs: [`doc_${i}`] });
      loop(db, `second_${i}`, { docs: [`doc_${i}`] });
    }
    temporalAnnotation(db, "ta_a", NOW + DAY, NOW + 2 * DAY);
    temporalAnnotation(db, "ta_b", NOW + DAY, NOW + 2 * DAY);
    const out = await runCollisionSweepPass({
      db,
      writeGate: directWriteGate(db),
      clock: () => NOW,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 3,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
    });
    expect(out.enqueued).toBe(3);
    expect(listCognitionRuns(db, { limit: 10 }).map((r) => r.dedupeKey)).toContain(
      synthesisCollisionDedupeKey("ta_a,ta_b"),
    );
  });

  test("a single slot gives loop joins priority in alternate cadence buckets", async () => {
    loop(db, "loop_a", { docs: ["doc_shared"] });
    loop(db, "loop_b", { docs: ["doc_shared"] });
    temporalAnnotation(db, "ta_a", NOW + 5 * DAY, NOW + 6 * DAY);
    temporalAnnotation(db, "ta_b", NOW + 5 * DAY, NOW + 6 * DAY);
    const deps = {
      db,
      writeGate: directWriteGate(db),
      clock: () => NOW,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 1,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
    };
    const out = await runCollisionSweepPass(deps);
    expect(out).toEqual({ fired: true, enqueued: 1 });
    const synth = listCognitionRuns(db, { limit: 10 }).filter((r) => r.kind === "synthesis");
    expect((synth[0]!.payload as { loopIds?: string[] }).loopIds).toBeDefined();
  });
});

// ── annotation contradictions ──────────────────────────────────────────────

/**
 * Seed a real `documents` row for an evidence id — the finder only serves
 * annotations whose evidence doc still exists. Idempotent, so every fixture
 * helper can call it for its own evidence id.
 */
function seedEvidenceDoc(db: Db, id: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO documents
       (id, provider_id, source_id, external_id, title, content, content_hash,
        source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'prov', 'src', ?, 't', 'an invented grounding quote', 'h', ?, ?, ?, ?)`,
  ).run(id, id, NOW, NOW, NOW, NOW);
}

/** Seed one doc annotation, with its evidence doc present in `documents`. */
function docAnno(
  db: Db,
  id: string,
  opts: {
    docId: string;
    claimType: string;
    claimText: string;
    createdAt?: number;
    evidenceDocId?: string;
    additionalEvidence?: { docId: string; quote: string }[];
  },
): void {
  const evidenceDocId = opts.evidenceDocId ?? "doc_ev";
  seedEvidenceDoc(db, evidenceDocId);
  createDocAnnotation(
    db,
    {
      id,
      docId: opts.docId,
      claimType: opts.claimType,
      claimText: opts.claimText,
      ...(opts.additionalEvidence ? { additionalEvidence: opts.additionalEvidence } : {}),
      evidenceDocId,
      evidenceQuote: "an invented grounding quote",
      confidence: 0.7,
      claimBasis: "quoted",
      createdByRun: "r",
    },
    opts.createdAt ?? NOW,
  );
}

/** Seed one person annotation, with its evidence doc present in `documents`. */
function personAnno(
  db: Db,
  id: string,
  opts: { personId: string; claimType: string; claimText: string },
): void {
  seedEvidenceDoc(db, "doc_ev");
  createPersonAnnotation(
    db,
    {
      id,
      personId: opts.personId,
      claimType: opts.claimType,
      claimText: opts.claimText,
      evidenceDocId: "doc_ev",
      evidenceQuote: "an invented grounding quote",
      confidence: 0.7,
      claimBasis: "quoted",
      createdByRun: "r",
    },
    NOW,
  );
}

/** Seed a `people` row (canonical when mergedInto is null). */
function person(db: Db, id: string, mergedInto: string | null = null): void {
  db.prepare(
    `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at, merged_into)
     VALUES (?, 'Contact', 'test', 0, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01', ?)`,
  ).run(id, mergedInto);
}

/** Record a settled (completed) annotation-contradiction judge run for an id set. */
function markAnnoJudged(db: Db, annotationIds: string[], completedAt: number): void {
  db.prepare(
    `INSERT INTO cognition_runs
       (id, kind, dedupe_key, status, next_attempt_at, enqueued_at, completed_at)
     VALUES (?, 'synthesis', ?, 'completed', 0, 0, ?)`,
  ).run(
    `run_${randomUUID()}`,
    synthesisAnnotationContradictionDedupeKey(collisionDedupeSuffix(annotationIds)),
    completedAt,
  );
}

describe("findAnnotationContradictionCandidates", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  test("live annotations sharing (doc, claimType) but disagreeing on the claim form one group", () => {
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "key-date", claimText: "due in July" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "key-date", claimText: "due in August" });
    // A third, AGREEING annotation joins the same group (same text is not a
    // second contradiction, but it is part of the disagreeing set).
    docAnno(db, "anno_c", { docId: "doc_1", claimType: "key-date", claimText: "due in August" });
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toEqual([
      {
        store: "doc",
        annotationIds: ["anno_a", "anno_b", "anno_c"],
        subjectId: "doc_1",
        claimType: "key-date",
      },
    ]);
  });

  test("agreeing duplicates, distinct claimTypes, different subjects, and dead rows never group", () => {
    // Same claim text twice — duplication, not contradiction.
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "topic", claimText: "about the lease" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "topic", claimText: "about the lease" });
    // Different claimType — a different aspect, not a contradiction.
    docAnno(db, "anno_c", { docId: "doc_1", claimType: "status", claimText: "lease signed" });
    // Different subject.
    docAnno(db, "anno_d", { docId: "doc_2", claimType: "topic", claimText: "about the invoice" });
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toEqual([]);
    // A disagreeing pair where one member is DEAD (invalidated) is no group.
    docAnno(db, "anno_e", { docId: "doc_3", claimType: "status", claimText: "paid" });
    docAnno(db, "anno_f", { docId: "doc_3", claimType: "status", claimText: "unpaid" });
    // Kill exactly one member: anno_e stays live but alone in its
    // (subject, claimType), and one live claim is no contradiction.
    db.prepare("UPDATE doc_annotations SET invalidated_at = ? WHERE id = 'anno_f'").run(NOW + 1);
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toEqual([]);
  });

  test("a disagreeing pair where one member's evidence doc is deleted is no group", () => {
    docAnno(db, "anno_a", {
      docId: "doc_1",
      claimType: "status",
      claimText: "paid",
      evidenceDocId: "doc_ev_kept",
    });
    docAnno(db, "anno_b", {
      docId: "doc_1",
      claimType: "status",
      claimText: "unpaid",
      evidenceDocId: "doc_ev_gone",
    });
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toHaveLength(1);
    // The second member's grounding atom vanishes (a deletion path no cascade
    // saw) — the dangling row is un-regroundable, so the group dissolves.
    db.prepare("DELETE FROM documents WHERE id = 'doc_ev_gone'").run();
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toEqual([]);
  });

  test("person-store groups are found separately (same-store pairs only)", () => {
    personAnno(db, "panno_a", {
      personId: "per_1",
      claimType: "role",
      claimText: "runs the reading group",
    });
    personAnno(db, "panno_b", {
      personId: "per_1",
      claimType: "role",
      claimText: "left the reading group",
    });
    // A doc annotation sharing the claimType can never join a person group.
    docAnno(db, "anno_x", { docId: "per_1", claimType: "role", claimText: "unrelated" });
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toEqual([
      {
        store: "person",
        annotationIds: ["panno_a", "panno_b"],
        subjectId: "per_1",
        claimType: "role",
      },
    ]);
  });

  test("the person arm spans the merge equivalence class: merged identities form one group", () => {
    // per_merged has been merged into per_canon — the serving reads resolve
    // both to the canonical, and a merge is exactly the event that mints a
    // contradiction with no create to refuse.
    person(db, "per_canon");
    person(db, "per_merged", "per_canon");
    personAnno(db, "panno_a", {
      personId: "per_merged",
      claimType: "role",
      claimText: "chairs the committee",
    });
    personAnno(db, "panno_b", {
      personId: "per_canon",
      claimType: "role",
      claimText: "left the committee",
    });
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toEqual([
      {
        store: "person",
        annotationIds: ["panno_a", "panno_b"],
        subjectId: "per_canon",
        claimType: "role",
      },
    ]);
    // The group members span both raw person ids.
    const rawIds = out[0]!.annotationIds.map(
      (id) =>
        db
          .prepare<[string], { person_id: string }>(
            "SELECT person_id FROM person_annotations WHERE id = ?",
          )
          .get(id)!.person_id,
    );
    expect(rawIds.sort()).toEqual(["per_canon", "per_merged"]);
  });

  test("the person arm resolves multi-hop merge chains: A→B→C rows group under the root", () => {
    // Chains are routine (resolvePersonId walks up to 10 hops) — a row
    // authored against A, two merges down, must land in the SAME group as a
    // row authored against the root C.
    person(db, "per_c");
    person(db, "per_b", "per_c");
    person(db, "per_a", "per_b");
    personAnno(db, "panno_a", {
      personId: "per_a",
      claimType: "role",
      claimText: "chairs the committee",
    });
    personAnno(db, "panno_c", {
      personId: "per_c",
      claimType: "role",
      claimText: "left the committee",
    });
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toEqual([
      {
        store: "person",
        annotationIds: ["panno_a", "panno_c"],
        subjectId: "per_c",
        claimType: "role",
      },
    ]);
  });

  test("claim types group case-insensitively (stored rows may predate boundary normalization)", () => {
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "Topic", claimText: "about the lease" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "topic", claimText: "about the invoice" });
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toHaveLength(1);
    expect(out[0]!.annotationIds).toEqual(["anno_a", "anno_b"]);
    expect(out[0]!.subjectId).toBe("doc_1");
  });

  test("caps at opts.max, most recently touched groups first", () => {
    docAnno(db, "anno_a1", { docId: "doc_old", claimType: "t", claimText: "x", createdAt: 1000 });
    docAnno(db, "anno_a2", { docId: "doc_old", claimType: "t", claimText: "y", createdAt: 1000 });
    docAnno(db, "anno_b1", { docId: "doc_new", claimType: "t", claimText: "x", createdAt: 2000 });
    docAnno(db, "anno_b2", { docId: "doc_new", claimType: "t", claimText: "y", createdAt: 2000 });
    const out = findAnnotationContradictionCandidates(db, { max: 1 });
    expect(out.map((c) => c.subjectId)).toEqual(["doc_new"]);
    expect(findAnnotationContradictionCandidates(db, { max: 0 })).toEqual([]);
  });

  test("the member cap keeps the disagreement even when the freshest rows all agree", () => {
    // One old dissenting claim, then eight fresher rows that all agree: a
    // pure recency cap would emit eight identical texts (a judge no-op) and
    // bury the real contradiction. The cap must keep both texts.
    docAnno(db, "anno_old", {
      docId: "doc_1",
      claimType: "status",
      claimText: "waitlisted",
      createdAt: NOW - 9000,
    });
    for (let i = 1; i <= 8; i++) {
      docAnno(db, `anno_fresh_${i}`, {
        docId: "doc_1",
        claimType: "status",
        claimText: "confirmed",
        createdAt: NOW - (9 - i) * 1000,
      });
    }
    const out = findAnnotationContradictionCandidates(db, { max: 5 });
    expect(out).toHaveLength(1);
    const ids = out[0]!.annotationIds;
    expect(ids).toHaveLength(8);
    // The dissenting text is represented, at the cost of the OLDEST agreeing row.
    expect(ids).toContain("anno_old");
    expect(ids).toContain("anno_fresh_8");
    expect(ids).not.toContain("anno_fresh_1");
    const texts = new Set(
      ids.map(
        (id) =>
          db
            .prepare<[string], { claim_text: string }>(
              "SELECT claim_text FROM doc_annotations WHERE id = ?",
            )
            .get(id)!.claim_text,
      ),
    );
    expect(texts).toEqual(new Set(["waitlisted", "confirmed"]));
  });

  test("a settled group stays settled until a member is revised", () => {
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "status", claimText: "paid" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "status", claimText: "unpaid" });
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toHaveLength(1);
    // The judge completed AFTER the members were last touched → settled
    // (its verdict was "false positive / no-op"; don't re-pay it every sweep).
    markAnnoJudged(db, ["anno_a", "anno_b"], NOW + 1000);
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toEqual([]);
    // A member revised since the verdict re-opens the group.
    updateDocAnnotation(db, "anno_b", { claimText: "unpaid as of June" }, NOW + 2000);
    expect(findAnnotationContradictionCandidates(db, { max: 5 })).toHaveLength(1);
  });
});

describe("runCollisionSweepPass annotation-contradiction arm", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  function deps(now: () => number, over: Record<string, unknown> = {}) {
    let seq = 0;
    return {
      db,
      writeGate: directWriteGate(db),
      clock: now,
      getCadenceHours: () => 24,
      getMaxPerSweep: () => 5,
      getSelfPersonId: () => null,
      getTimeHorizonDays: () => 60,
      log,
      idGen: () => `ac${++seq}`,
      ...over,
    };
  }

  test("an excluded secondary citation outside the member cap withholds the group without spending its slot", async () => {
    seedEvidenceDoc(db, "archive");
    db.prepare("UPDATE documents SET source_id='files:archived' WHERE id='archive'").run();
    for (let i = 0; i < 10; i++)
      docAnno(db, "item_" + i, {
        docId: "bundle",
        claimType: "status",
        claimText: i % 2 ? "printed" : "pending",
        createdAt: NOW + i,
        ...(i === 0
          ? { additionalEvidence: [{ docId: "archive", quote: "an invented grounding quote" }] }
          : {}),
      });
    person(db, "reader");
    for (const label of ["printed", "pending"])
      personAnno(db, "reader_" + label, {
        personId: "reader",
        claimType: "status",
        claimText: label,
      });
    const first = findAnnotationContradictionCandidates(db, {
      max: 1,
      excludedSources: ["files:unrelated"],
    })[0]!;
    expect(first.annotationIds).toHaveLength(8);
    expect(first.annotationIds).not.toContain("item_0");
    const pass = await runCollisionSweepPass(
      deps(() => NOW + 10, {
        getLoopCollisionsEnabled: () => false,
        getAnnotationContradictionsEnabled: () => true,
        getAnnotationContradictionsMaxPerSweep: () => 1,
        getExcludedSources: () => ["files"],
      }),
    );
    expect(pass.enqueued).toBe(1);
    expect(listCognitionRuns(db, { limit: 10 })[0]?.payload).toEqual({
      focus: "annotation-contradiction",
      store: "person",
      annotationIds: ["reader_pending", "reader_printed"],
    });
  });

  test("a disabled task source cannot seed a person contradiction", async () => {
    person(db, "reader");
    for (const label of ["printed", "pending"])
      personAnno(db, "reader_" + label, {
        personId: "reader",
        claimType: "status",
        claimText: label,
      });
    db.prepare("UPDATE documents SET source_id='open-loops' WHERE id='doc_ev'").run();
    const pass = await runCollisionSweepPass(
      deps(() => NOW, {
        tasksEnabled: () => false,
        getLoopCollisionsEnabled: () => false,
        getAnnotationContradictionsEnabled: () => true,
      }),
    );
    expect(pass.enqueued).toBe(0);
    expect(listCognitionRuns(db, { limit: 10 })).toHaveLength(0);
  });

  test("knob-gated: no annotation runs unless the arm is enabled", async () => {
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "status", claimText: "paid" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "status", claimText: "unpaid" });
    const result = await runCollisionSweepPass(deps(() => NOW));
    expect(result.fired).toBe(true);
    expect(listCognitionRuns(db, { limit: 10 })).toHaveLength(0);
  });

  test("enqueues one judge run per group with the sorted-id dedupe key, and folds on re-sweep", async () => {
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "status", claimText: "unpaid" });
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "status", claimText: "paid" });
    let now = NOW;
    const d = deps(() => now, {
      // Loop arms off — only the annotation arm runs this sweep.
      getLoopCollisionsEnabled: () => false,
      getAnnotationContradictionsEnabled: () => true,
      getAnnotationContradictionsMaxPerSweep: () => 2,
    });
    const first = await runCollisionSweepPass(d);
    expect(first).toEqual({ fired: true, enqueued: 1 });
    const runs = listCognitionRuns(db, { limit: 10 });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.kind).toBe("synthesis");
    expect(runs[0]!.payload).toEqual({
      focus: "annotation-contradiction",
      annotationIds: ["anno_a", "anno_b"],
      store: "doc",
    });
    expect(runs[0]!.dedupeKey).toBe("synthesis:anno-contradiction:anno_a,anno_b");

    // Past cadence, the same group folds into the pending run.
    now = NOW + 25 * 60 * 60 * 1000;
    const second = await runCollisionSweepPass(d);
    expect(second.fired).toBe(true);
    expect(listCognitionRuns(db, { limit: 10 })).toHaveLength(1);
  });

  test("the loop arms and the annotation arm run independently under one cadence", async () => {
    loop(db, "L1", { actors: ["p1"] });
    loop(db, "L2", { actors: ["p1"] });
    docAnno(db, "anno_a", { docId: "doc_1", claimType: "status", claimText: "paid" });
    docAnno(db, "anno_b", { docId: "doc_1", claimType: "status", claimText: "unpaid" });
    const result = await runCollisionSweepPass(
      deps(() => NOW, {
        getLoopCollisionsEnabled: () => true,
        getAnnotationContradictionsEnabled: () => true,
        getAnnotationContradictionsMaxPerSweep: () => 2,
      }),
    );
    expect(result).toEqual({ fired: true, enqueued: 2 });
    const payloads = listCognitionRuns(db, { limit: 10 }).map(
      (r) => (r.payload as { focus: string }).focus,
    );
    expect(payloads.sort()).toEqual(["annotation-contradiction", "collision"]);
  });
});

// ── what the selection costs ───────────────────────────────────────────────

describe("collision candidate selection reads only what it needs", () => {
  let path: string;
  let db: Db;
  beforeEach(() => {
    path = testDbPath();
    db = createFreshTestDatabase(path);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
  });

  test("the temporal pairs are drawn from the window's entries, sought through the live end-time index", () => {
    const plan = db
      .prepare<number[], { detail: string }>(`EXPLAIN QUERY PLAN ${TEMPORAL_COLLISION_PAIRS_SQL}`)
      .all(NOW, NOW + 60 * DAY, 35 * DAY, NOW - COGNITION_RUN_STALE_MS, 3)
      .map((row) => row.detail);
    expect(plan).toContain("MATERIALIZE window_entries");
    expect(plan).toContainEqual(
      expect.stringContaining("SEARCH p USING INDEX idx_cognition_runs_pending_dedupe"),
    );
    expect(plan).toContainEqual(
      expect.stringContaining("SEARCH r USING INDEX idx_cognition_runs_dedupe"),
    );
    expect(plan).toContain(
      "SEARCH temporal_annotations USING INDEX idx_temporal_annotations_end (interval_end_ms>?)",
    );
    // History is never walked, and the pairs join only the materialized window.
    expect(plan.filter((d) => /temporal_annotations\b/.test(d) && !d.startsWith("SEARCH"))).toEqual(
      [],
    );
  });

  test("the person arm resolves merge chains once, however many settled groups it walks", () => {
    // Twelve settled person groups, each a merged pair disagreeing on a claim.
    for (let i = 0; i < 12; i++) {
      person(db, `p_root_${i}`);
      person(db, `p_alias_${i}`, `p_root_${i}`);
      personAnno(db, `pa_${i}_a`, {
        personId: `p_root_${i}`,
        claimType: "role",
        claimText: "chair",
      });
      personAnno(db, `pa_${i}_b`, {
        personId: `p_alias_${i}`,
        claimType: "role",
        claimText: "host",
      });
      markAnnoJudged(db, [`pa_${i}_a`, `pa_${i}_b`], NOW + 1000);
    }
    const sql: string[] = [];
    const recording = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "prepare")
          return (text: string) => {
            sql.push(text);
            return target.prepare(text);
          };
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    expect(findAnnotationContradictionCandidates(recording, { max: 2 })).toEqual([]);
    // One read finds the groups and one resolves every chain; each group's
    // members are then read through the person index.
    expect(sql.filter((text) => text.includes("RECURSIVE walk"))).toHaveLength(2);
  });
});
