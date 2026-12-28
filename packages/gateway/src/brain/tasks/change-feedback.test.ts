// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { applyTaskCommand, autoApplyTaskChange, proposeTaskChange } from "../storage/tasks.js";
import { readChangeFeedback } from "./change-feedback.js";
import { planTaskAutoApply } from "./auto-apply.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let path: string;
const now = Date.parse("2026-08-03T12:00:00Z");
const actor = { surface: "tasks", runId: "user:tasks" } as const;
const target = {
  id: "target",
  title: "File the new report",
  description: "",
  deadline: null,
  state: "open" as const,
};
const proposal = { kind: "complete", evidence: [], runId: "run_one", reason: "Filed." } as const;
const feedback = (enabled = true) => readChangeFeedback(db, target, now, enabled);

function create(id: string, title: string) {
  const result = applyTaskCommand(
    db,
    { ...actor, kind: "create", id, title, origin: "user" },
    now - 100,
  );
  if (!result.ok) throw new Error(result.message);
  return result.eventSeq;
}

function react(id: string, kind: "keep" | "confirm_proposal") {
  create(id, "File the annual report");
  expect(proposeTaskChange(db, id, { ...proposal, evidence: [], proposedAt: now }, now)).toBe(true);
  const result = applyTaskCommand(db, { ...actor, kind, id }, now);
  if (!result.ok || !result.eventSeq) throw new Error("missing reaction");
  return result.eventSeq;
}

beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  create(target.id, target.title);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
});

test("a reversed automatic completion prompts on similar work until two later confirmations", () => {
  const basedOnSeq = create("source", "File the draft report");
  const applied = autoApplyTaskChange(db, "source", { ...proposal, evidence: [], basedOnSeq }, now);
  if (!applied.applied) throw new Error("could not complete");
  expect(applyTaskCommand(db, { ...actor, kind: "undo", seq: applied.seq }, now).ok).toBe(true);
  const plan = () =>
    planTaskAutoApply({
      ...feedback(),
      loop: target,
      enabled: true,
      proposal: { kind: "complete" },
      evidence: { basis: "explicit", fact: "Filed." },
    });
  expect(plan().eligible).toBe(false);
  expect([...feedback().cautious]).toEqual(["state"]);
  expect(
    readChangeFeedback(db, { ...target, title: "Send the report" }, now, true).cautious.size,
  ).toBe(0);
  const cancelled = react("a", "confirm_proposal");
  expect(applyTaskCommand(db, { ...actor, kind: "undo", seq: cancelled }, now).ok).toBe(true);
  react("b", "confirm_proposal");
  expect(plan().eligible).toBe(false);
  react("c", "confirm_proposal");
  expect(plan().eligible).toBe(true);
});

test("learning respects opt-out, owner erasure and undo of a refusal", () => {
  const seq = react("a", "keep");
  expect(feedback(false).cautious.size).toBe(0);
  expect(feedback().cautious.has("state")).toBe(true);
  expect(applyTaskCommand(db, { ...actor, kind: "undo", seq }, now).ok).toBe(true);
  expect(feedback().cautious.size).toBe(0);
  react("b", "keep");
  db.exec("INSERT INTO knowledge_node_tombstones VALUES ('b',1)");
  expect(feedback().cautious.size).toBe(0);
});
