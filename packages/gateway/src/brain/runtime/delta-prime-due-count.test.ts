// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The due-soon prime's `dueLoopCount`: the number the morning brief reads to
 * decide whether loops coming due are a reason to send. Only active loops
 * whose deadline falls on or before the far edge of the recency window
 * count; recently touched loops without a near deadline are context, never a
 * reason to send.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { advanceKnowledgeOwnerSync, queueKnowledgeOwnerReview } from "../knowledge/owner-sync.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { applyTaskCommand } from "../storage/tasks.js";
import { cognitionSpendDay } from "../storage/spend.js";
import { resolveBrainSettings, type ResolvedBrainSettings } from "../config.js";
import { morningTaskLinesCurrent, readDueSoonDeltaPrime } from "./delta-prime.js";
import type Database from "better-sqlite3";
import type { OpenLoopState } from "../storage/types.js";

const NOW = Date.parse("2026-07-02T10:00:00.000Z");
const DAY = 86_400_000;
const WINDOW = 2 * DAY;

let path: string;
let db: Database.Database;

function cfg(overrides: Partial<ResolvedBrainSettings> = {}): ResolvedBrainSettings {
  return { ...resolveBrainSettings(), recencyWindowMs: WINDOW, ...overrides };
}

function loop(
  id: string,
  opts: {
    deadline?: unknown;
    state?: OpenLoopState;
    at?: number;
    importance?: number;
    proposal?: "adopt" | "withhold";
  } = {},
): void {
  createOpenLoop(
    db,
    {
      id,
      createdByRun: "run_seed",
      title: `Task ${id}`,
      confidence: 0.8,
      importance: opts.importance ?? 0.5,
      ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
      ...(opts.state ? { state: opts.state } : {}),
      ...(opts.proposal ? { proposal: { tier: opts.proposal, note: "Gate verdict" } } : {}),
    },
    opts.at ?? NOW - 10 * DAY,
  );
}

const count = (c = cfg()) => readDueSoonDeltaPrime(db, { now: NOW, cfg: c }).dueLoopCount;

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});

describe("readDueSoonDeltaPrime dueLoopCount", () => {
  test("is zero on an empty store", () => {
    const prime = readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg() });
    expect(prime.dueLoopCount).toBe(0);
    expect(prime.hasInputs).toBe(false);
  });

  test("counts loops due today, overdue, and on the window's last day", () => {
    loop("today", { deadline: cognitionSpendDay(NOW) });
    loop("overdue", { deadline: cognitionSpendDay(NOW - 3 * DAY) });
    loop("edge", { deadline: cognitionSpendDay(NOW + WINDOW) });
    expect(count()).toBe(3);
  });

  test("a deadline past the window's edge does not count", () => {
    loop("later", { deadline: cognitionSpendDay(NOW + WINDOW + DAY) });
    expect(count()).toBe(0);
  });

  test("a recently touched loop with no deadline is context but not due", () => {
    loop("touched", { at: NOW - DAY });
    const prime = readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg() });
    expect(prime.hasInputs).toBe(true);
    expect(prime.text).toContain("Task touched");
    expect(prime.dueLoopCount).toBe(0);
  });

  test("a recently touched loop due far ahead is listed but not counted", () => {
    loop("far", { at: NOW - DAY, deadline: cognitionSpendDay(NOW + 20 * DAY) });
    const prime = readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg() });
    expect(prime.text).toContain("Task far");
    expect(prime.dueLoopCount).toBe(0);
  });

  test("accepts ISO instants and { date } deadlines", () => {
    loop("instant", { deadline: new Date(NOW + DAY).toISOString() });
    loop("object", { deadline: { date: cognitionSpendDay(NOW + DAY) } });
    loop("garbage", { deadline: "not a date" });
    loop("bad-object", { deadline: { when: "tomorrow" } });
    expect(count()).toBe(2);
  });

  test("snoozed loops count; resolved loops never do", () => {
    const due = cognitionSpendDay(NOW);
    loop("open", { deadline: due });
    loop("snoozed", { deadline: due, state: "snoozed" });
    loop("done", { deadline: due, state: "done" });
    loop("dismissed", { deadline: due, state: "dismissed" });
    expect(count()).toBe(2);
  });

  test("ignored and withheld suggestions stay out of both deadlines and recent context", () => {
    const deadline = cognitionSpendDay(NOW);
    loop("ignored", { deadline, at: NOW });
    loop("withheld", { deadline, at: NOW, proposal: "withhold" });
    loop("dismissed", { deadline, at: NOW, state: "dismissed" });
    const origin = { surface: "tasks", runId: "user:tasks" } as const;
    const ignored = applyTaskCommand(db, { ...origin, kind: "ignore", id: "ignored" }, NOW);
    if (!ignored.ok || ignored.eventSeq === null) throw new Error("ignore failed");
    expect(ignored.loop).toMatchObject({ state: "open", accepted: false, ignored: true });
    const read = () => readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg({ primeMaxLoops: 1 }) });
    expect(read()).toMatchObject({ dueLoopCount: 0, omittedDueCount: 0, hasInputs: false });
    expect(read().text).not.toMatch(/Task (ignored|withheld|dismissed)/);

    expect(applyTaskCommand(db, { ...origin, kind: "undo", seq: ignored.eventSeq }, NOW).ok).toBe(
      true,
    );
    expect(read()).toMatchObject({ dueLoopCount: 1, omittedDueCount: 0 });
    expect(read().text).toContain('Task ignored" (open, suggestion');
    expect(read().text).not.toMatch(/Task (withheld|dismissed)/);
  });

  test("owned tasks, including adopted suggestions, win on the same day before the cap", () => {
    const deadline = cognitionSpendDay(NOW);
    loop("offered", { deadline, importance: 1, at: NOW });
    loop("accepted", { deadline, importance: 0.1 });
    loop("adopted", { deadline, importance: 0.2, proposal: "adopt" });
    const origin = { surface: "tasks", runId: "user:tasks" } as const;
    expect(applyTaskCommand(db, { ...origin, kind: "accept", id: "accepted" }, NOW).ok).toBe(true);
    for (const source of ["user", "note"] as const) {
      const task = { id: source, origin: source, title: source, deadline };
      expect(applyTaskCommand(db, { ...origin, kind: "create", ...task }, NOW).ok).toBe(true);
    }
    const read = (primeMaxLoops: number) =>
      readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg({ primeMaxLoops }) });
    const limited = read(4);
    expect(limited).toMatchObject({ dueLoopCount: 5, omittedDueCount: 1 });
    expect(limited.text).not.toContain("Task offered");
    expect(limited.text.match(/\(open, owned task/g)).toHaveLength(4);
    expect(limited.taskLines.lines.map((line) => line.id)).toEqual([
      "note",
      "user",
      "adopted",
      "accepted",
    ]);
    expect(read(5).text).toContain('Task offered" (open, suggestion');
  });

  test("send rechecks only the displayed tasks, even when timestamps are equal", () => {
    const deadline = cognitionSpendDay(NOW);
    loop("displayed", { deadline, at: NOW, importance: 1 });
    loop("omitted", { deadline, at: NOW });
    const config = cfg({ primeMaxLoops: 1 });
    const read = () => readDueSoonDeltaPrime(db, { now: NOW, cfg: config }).taskLines;
    const origin = { surface: "tasks", runId: "user:tasks" } as const;
    const snapshot = read();
    expect(snapshot.lines.map((line) => line.id)).toEqual(["displayed"]);
    expect(applyTaskCommand(db, { ...origin, kind: "ignore", id: "omitted" }, NOW).ok).toBe(true);
    expect(morningTaskLinesCurrent(db, snapshot, config)).toBe(true);
    expect(applyTaskCommand(db, { ...origin, kind: "accept", id: "displayed" }, NOW).ok).toBe(true);
    expect(morningTaskLinesCurrent(db, snapshot, config)).toBe(false);
    const accepted = read();
    expect(morningTaskLinesCurrent(db, accepted, config)).toBe(true);
    const complete = applyTaskCommand(db, { ...origin, kind: "complete", id: "displayed" }, NOW);
    expect(complete.ok).toBe(true);
    expect(morningTaskLinesCurrent(db, accepted, config)).toBe(false);
  });

  test("a review alone invalidates a displayed suggestion even when its ledger did not change", () => {
    loop("unchanged", { deadline: cognitionSpendDay(NOW) });
    const config = cfg();
    const snapshot = readDueSoonDeltaPrime(db, { now: NOW, cfg: config }).taskLines;
    expect(snapshot.lines).toHaveLength(1);
    // An indirect citation can queue review without unlinking a loop document.
    queueKnowledgeOwnerReview(db, "loop", "unchanged", NOW);
    expect(morningTaskLinesCurrent(db, snapshot, config)).toBe(false);
    advanceKnowledgeOwnerSync(db, 10, NOW);
    expect(morningTaskLinesCurrent(db, snapshot, config)).toBe(false);
  });

  test("counts every obligation and discloses exactly what the prompt cap omitted", () => {
    for (let i = 0; i < 5; i++) loop(`due${i}`, { deadline: cognitionSpendDay(NOW) });
    const capped = readDueSoonDeltaPrime(db, { now: NOW, cfg: cfg({ primeMaxLoops: 3 }) });
    expect(capped.dueLoopCount).toBe(5);
    expect(capped.omittedDueCount).toBe(2);
    expect(capped.text.match(/Task due\d/g)).toHaveLength(3);
    expect(capped.text).toContain("2 additional due or overdue loops omitted");
    expect(count(cfg({ primeMaxLoops: 12 }))).toBe(5);
  });
});
