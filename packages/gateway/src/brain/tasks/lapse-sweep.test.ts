// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import {
  createOpenLoop,
  getOpenLoop,
  listOpenLoopLedger,
  updateOpenLoop,
  type CreateOpenLoopInput,
} from "../storage/open-loops.js";
import { applyTaskCommand, autoApplyTaskChange, proposeTaskChange } from "../storage/tasks.js";
import { runTaskLapsePass, type TaskLapseDeps } from "./lapse-sweep.js";
import { TaskQueryService } from "./views.js";
import type { DatedTask, LapsedVerdict } from "./task-checks.js";
import type Database from "better-sqlite3";

const NOW = new Date("2026-03-10T09:00:00").getTime();
const TODAY = "2026-03-10";
const YESTERDAY = "2026-03-09";

describe("runTaskLapsePass", () => {
  let path: string;
  let db: Database.Database;
  let now: number;
  let verdict: LapsedVerdict;
  let asked: string[];
  let known: Map<string, LapsedVerdict>;
  let cascaded: string[];
  /** Runs while the model is answering. */
  let whileAsked: (loopId: string) => void;

  const add = (id: string, input: Partial<CreateOpenLoopInput> = {}) =>
    createOpenLoop(
      db,
      {
        id,
        createdByRun: "run_1",
        title: `Task ${id}`,
        confidence: 0.9,
        importance: 0.5,
        deadline: { type: "on_day", date: YESTERDAY },
        ...input,
      },
      NOW - 1000,
    );

  const key = (loopId: string, task: DatedTask) => `${loopId}:${task.title}:${task.day}`;
  const pass = (over: Partial<TaskLapseDeps> = {}) =>
    runTaskLapsePass({
      db,
      autoApply: true,
      isEnabled: () => true,
      clock: () => (now += 1),
      log: createLogger("test"),
      refreshMirror: async (id) => void cascaded.push(`mirror:${id}`),
      checks: {
        knownLapsed: (_db, loopId, task) => known.get(key(loopId, task)) ?? null,
        lapsed: async ({ loopId, task }) => {
          asked.push(loopId);
          if (verdict !== "unavailable") known.set(key(loopId, task), verdict);
          whileAsked(loopId);
          return verdict;
        },
      },
      writeGate: {
        autoApplyTaskChange: async (id, change, at) => autoApplyTaskChange(db, id, change, at),
        proposeTaskChange: async (id, proposal, at) => proposeTaskChange(db, id, proposal, at),
        cancelScheduledRunsForLoop: async (id) => cascaded.push(`checks:${id}`),
        dropObservationsForResolvedLoop: async (id) => {
          cascaded.push(`observations:${id}`);
          return [];
        },
      },
      ...over,
    });
  const state = (id: string) => getOpenLoop(db, id)!.state;
  const user = { surface: "tasks", runId: "user:tasks" } as const;

  beforeEach(() => {
    path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    now = NOW;
    verdict = "lapsed";
    asked = [];
    known = new Map();
    cascaded = [];
    whileAsked = () => {};
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  });

  test("strikes a suggestion and an owned task, with a reason and the resolve cascade", async () => {
    add("suggested");
    add("owned", { origin: "user", deadline: { type: "by", date: YESTERDAY } });
    expect(await pass()).toEqual({ struck: 2, proposed: 0, more: false });
    expect([state("suggested"), state("owned")]).toEqual(["dismissed", "dismissed"]);
    expect(listOpenLoopLedger(db, "suggested").at(-1)).toMatchObject({
      note: "Struck by Omnesis: It was for Mon 9 Mar, which has passed.",
      event: { kind: "auto_applied", surface: "brain", change: { kind: "strike" } },
    });
    expect(cascaded).toEqual(
      ["owned", "suggested"].flatMap((id) => [
        `mirror:${id}`,
        `checks:${id}`,
        `observations:${id}`,
      ]),
    );
    const queries = new TaskQueryService(db);
    expect(queries.automaticChanges(TODAY).total).toBe(2);
    // The user's own task shows struck through today.
    expect(queries.view("today", TODAY).tasks.map((t) => t.row.id)).toEqual(["owned"]);
  });

  test("a task that is merely late stays, and is not asked about again", async () => {
    add("bill");
    verdict = "standing";
    await pass();
    await pass();
    expect(state("bill")).toBe("open");
    expect(asked).toEqual(["bill"]);
  });

  test("never asks about a task whose day is not over, or that has another plan", async () => {
    add("today", { deadline: { type: "on_day", date: TODAY } });
    add("estimate", { deadline: { type: "approximate", date: YESTERDAY } });
    add("undated", { deadline: null });
    add("replanned", { origin: "user", scheduledFor: "2026-03-12" });
    add("this-month", { origin: "user", scheduledFor: "2026-03" });
    add("someday", { origin: "user", scheduledFor: "someday" });
    add("ignored");
    applyTaskCommand(db, { ...user, kind: "ignore", id: "ignored" }, NOW);
    add("proposal", { origin: "user" });
    proposeTaskChange(
      db,
      "proposal",
      { kind: "complete", reason: "Done.", evidence: [], runId: "run_2", proposedAt: NOW },
      NOW,
    );
    expect(await pass()).toEqual({ struck: 0, proposed: 0, more: false });
    expect(asked).toEqual([]);
  });

  test("a plan for a day that has also passed does not keep the task", async () => {
    add("carried", { origin: "user", scheduledFor: YESTERDAY });
    await pass();
    expect(state("carried")).toBe("dismissed");
  });

  test("a strike the user undid, or a task they reopened, is left alone", async () => {
    add("undone");
    await pass();
    const seq = listOpenLoopLedger(db, "undone").at(-1)!.seq;
    expect(applyTaskCommand(db, { ...user, kind: "undo", seq }, now)).toMatchObject({ ok: true });
    add("reopened", { origin: "user" });
    applyTaskCommand(db, { ...user, kind: "complete", id: "reopened" }, now);
    applyTaskCommand(db, { ...user, kind: "reopen", id: "reopened" }, now);
    expect(await pass()).toMatchObject({ struck: 0 });
    expect([state("undone"), state("reopened")]).toEqual(["open", "open"]);
  });

  test("with automatic changes off, proposes on the user's own task once and still closes suggestions", async () => {
    add("owned", { origin: "user" });
    add("suggested");
    expect(await pass({ autoApply: false })).toEqual({ struck: 1, proposed: 1, more: false });
    expect(getOpenLoop(db, "owned")).toMatchObject({
      state: "open",
      proposedChange: { kind: "strike" },
    });
    applyTaskCommand(db, { ...user, kind: "keep", id: "owned" }, now);
    expect(await pass({ autoApply: false })).toEqual({ struck: 0, proposed: 0, more: false });
  });

  test("a task that changed while the model answered is not struck", async () => {
    add("moved");
    whileAsked = (id) =>
      void updateOpenLoop(db, id, { deadline: { type: "on_day", date: "2026-03-20" } }, NOW + 500);
    expect(await pass()).toMatchObject({ struck: 0 });
    expect(state("moved")).toBe("open");
  });

  test("an outage or a missing model strikes nothing and stops the pass", async () => {
    add("a");
    add("b");
    verdict = "unavailable";
    expect(await pass()).toEqual({ struck: 0, proposed: 0, more: false });
    expect(asked).toEqual(["a"]);
  });

  test("a backlog is worked through a few questions at a time", async () => {
    for (let i = 0; i < 7; i++) add(`t${i}`);
    expect(await pass()).toEqual({ struck: 5, proposed: 0, more: true });
    expect(await pass()).toEqual({ struck: 2, proposed: 0, more: false });
  });

  test("switching Tasks off while the model answers strikes nothing", async () => {
    add("a");
    let on = true;
    whileAsked = () => void (on = false);
    expect(await pass({ isEnabled: () => on })).toMatchObject({ struck: 0 });
    expect(state("a")).toBe("open");
  });
});
