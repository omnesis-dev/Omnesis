// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger, type DecisionCapability } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { createOpenLoop, getOpenLoop, listOpenLoopLedger } from "../storage/open-loops.js";
import { applyTaskCommand, proposeTaskChange } from "../storage/tasks.js";
import { BRAIN_DEFAULTS } from "../config.js";
import { settleTaskProposals } from "./settle-proposals.js";
import { TaskChecks } from "./task-checks.js";
import type { ProposedTaskChange } from "../storage/types.js";
import type Database from "better-sqlite3";

const log = createLogger("test").child("settle-proposals");
const nowMs = Date.parse("2026-07-02T10:00:00.000Z");

describe("settleTaskProposals", () => {
  let path: string;
  let db: Database.Database;
  let sameTaskScore: number;
  let recorded: Array<{ documentId: string | null; recordId: string | null }>;
  let failRecord: boolean;

  const checks = new TaskChecks({
    getThresholds: () => BRAIN_DEFAULTS.thresholds,
    getDecision: (): DecisionCapability => ({
      modelId: "scripted-decision",
      decide: () =>
        Promise.resolve({
          model: "scripted-decision",
          answers: { same_task: { type: "score", score: sameTaskScore } },
        }),
      dispose() {},
    }),
    recordDecision: (record) =>
      failRecord
        ? Promise.reject(new Error("ledger unavailable"))
        : (recorded.push({ documentId: record.documentId, recordId: record.recordId }),
          Promise.resolve()),
    recordSpend: () => Promise.resolve(),
    clock: () => nowMs,
    idGen: () => randomUUID(),
    log,
  });

  const settle = (autoApply = true) =>
    settleTaskProposals({
      db,
      writeGate: directWriteGate(db),
      autoApply,
      taskChecks: checks,
      clock: () => nowMs,
      log,
    });

  function task(id: string, title: string, description = ""): void {
    createOpenLoop(
      db,
      { id, createdByRun: "r0", title, description, confidence: 0.8, importance: 0.5 },
      nowMs - 60_000,
    );
    applyTaskCommand(
      db,
      { surface: "tasks", runId: "user:tasks", kind: "accept", id },
      nowMs - 50_000,
    );
  }

  function propose(
    id: string,
    change: Pick<ProposedTaskChange, "kind" | "fields">,
    evidence: string[] = [],
  ): void {
    proposeTaskChange(
      db,
      id,
      { ...change, reason: "A newer source.", evidence, runId: "run_old", proposedAt: nowMs },
      nowMs - 40_000,
    );
  }

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    sameTaskScore = 3;
    recorded = [];
    failRecord = false;
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  test("an edit the policy now applies is applied as an undoable change", async () => {
    task("loop_a", "Find a 5K race");
    propose("loop_a", { kind: "edit", fields: { title: "Enter the Saturday morning 5K" } });
    expect(await settle()).toEqual({ applied: 1, withdrawn: 0 });
    expect(getOpenLoop(db, "loop_a")).toMatchObject({
      title: "Enter the Saturday morning 5K",
      proposedChange: null,
    });
    expect(listOpenLoopLedger(db, "loop_a").at(-1)!.event).toMatchObject({
      kind: "auto_applied",
      change: { kind: "edit", fields: ["title"] },
      note: "A newer source.",
    });
  });

  test("a proposal that no longer changes anything is withdrawn", async () => {
    task("loop_b", "Start the tax return");
    propose("loop_b", { kind: "edit", fields: { title: "Start the tax return" } });
    const ledgerBefore = listOpenLoopLedger(db, "loop_b").length;
    expect(await settle(false)).toEqual({ applied: 0, withdrawn: 1 });
    expect(getOpenLoop(db, "loop_b")!.proposedChange).toBeNull();
    expect(listOpenLoopLedger(db, "loop_b")).toHaveLength(ledgerBefore);
  });

  test("what still needs the user keeps waiting", async () => {
    task("loop_c", "Plan the workshop");
    propose("loop_c", { kind: "complete" });
    task("loop_d", "Book the venue");
    propose("loop_d", { kind: "edit", fields: { title: "Book a different venue" } });
    task("loop_e", "Review the Q4 budget");
    applyTaskCommand(
      db,
      {
        surface: "tasks",
        runId: "user:tasks",
        kind: "edit",
        id: "loop_e",
        fields: { description: "My own words." },
      },
      nowMs - 45_000,
    );
    propose("loop_e", { kind: "edit", fields: { description: "Different words." } });
    task("loop_f", "Call the accountant");
    propose("loop_f", { kind: "edit", fields: { title: "Email the accountant" } });
    sameTaskScore = 0;
    expect(await settle()).toEqual({ applied: 0, withdrawn: 0 });
    expect(await settle(false)).toEqual({ applied: 0, withdrawn: 0 });
    for (const id of ["loop_c", "loop_d", "loop_e", "loop_f"])
      expect(getOpenLoop(db, id)!.proposedChange).not.toBeNull();
    expect(getOpenLoop(db, "loop_e")!.description).toBe("My own words.");
  });

  test("withdraws uncertain wording without disturbing a consequential decision", async () => {
    task("loop_i", "Book the space");
    propose("loop_i", { kind: "edit", fields: { description: "Use the large room." } });
    task("loop_j", "Book the studio");
    propose("loop_j", { kind: "complete" });
    sameTaskScore = 1;
    expect(await settle()).toEqual({ applied: 0, withdrawn: 1 });
    expect(getOpenLoop(db, "loop_i")!.proposedChange).toBeNull();
    expect(getOpenLoop(db, "loop_j")!.proposedChange?.kind).toBe("complete");
  });

  test("a task without documents records its title check against the proposal's source", async () => {
    task("loop_g", "Do the 10K");
    propose("loop_g", { kind: "edit", fields: { title: "Run the harbour 10K" } }, ["doc_entry"]);
    expect(await settle()).toEqual({ applied: 1, withdrawn: 0 });
    expect(recorded).toEqual([{ documentId: "doc_entry", recordId: "loop_g" }]);
  });

  test("a verdict whose ledger row fails still decides the proposal", async () => {
    task("loop_h", "Do the 10K");
    propose("loop_h", { kind: "edit", fields: { title: "Run the harbour 10K" } }, ["doc_entry"]);
    failRecord = true;
    expect(await settle()).toEqual({ applied: 1, withdrawn: 0 });
    expect(getOpenLoop(db, "loop_h")!.title).toBe("Run the harbour 10K");
  });
});
