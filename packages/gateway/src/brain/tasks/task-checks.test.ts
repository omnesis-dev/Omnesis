// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger, type DecisionCapability } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { insertCognitionDecision, listDecisionsForRun } from "../storage/decisions.js";
import { BRAIN_DEFAULTS } from "../config.js";
import { TaskChecks } from "./task-checks.js";
import type { DecisionPayloadCapture } from "../decision-payload.js";
import type { OwnerInterest } from "../interest/lookup.js";
import type { CognitionDecisionRecord } from "../storage/decisions.js";
import type Database from "better-sqlite3";

const log = createLogger("test").child("task-checks");
const capture: DecisionPayloadCapture = {
  erasureGeneration: 0,
  subjects: [{ kind: "node", id: "loop_node" }],
};

describe("TaskChecks ledger", () => {
  let path: string;
  let db: Database.Database;
  let score: number | "outage";
  let records: CognitionDecisionRecord[];
  let interest: OwnerInterest | null;
  let lookups: string[];
  let now = 1_000;
  let thresholds: { sameTask: number; taskNoteNew: number; taskLapsed: number };

  const decision: DecisionCapability = {
    modelId: "scripted-decision",
    decide: (request) => {
      if (score === "outage") return Promise.reject(new Error("decision offline"));
      const [id] = Object.keys(request.questions);
      return Promise.resolve({
        model: "scripted-decision",
        answers: { [id!]: { type: "score", score } },
      });
    },
    dispose() {},
  };
  const checks = (withModel = true, withInterest = false) =>
    new TaskChecks({
      getThresholds: () => thresholds,
      getDecision: () => (withModel ? decision : null),
      ...(withInterest
        ? {
            interest: {
              lookup: (query) => {
                lookups.push(query.text);
                return Promise.resolve(interest);
              },
            },
          }
        : {}),
      recordDecision: (record) => {
        records.push(record);
        insertCognitionDecision(db, record);
        return Promise.resolve();
      },
      capturePayload: () => capture,
      recordSpend: () => Promise.resolve(),
      clock: () => (now += 1),
      idGen: () => randomUUID(),
      log,
    });
  const rename = (target: TaskChecks) =>
    target.sameTask({
      runId: "run_checks",
      loopId: "loop_fixture",
      documentId: null,
      before: { title: "Book the hall", description: "" },
      after: { title: "Book the main hall", description: "" },
    });

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    records = [];
    interest = null;
    lookups = [];
    thresholds = BRAIN_DEFAULTS.thresholds;
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  test("judges at the configured thresholds and ledgers them", async () => {
    // Scored 1.5: unclear at the default of 2, the same one once the cut is 1.5.
    score = 1.5;
    expect(await rename(checks())).toBe("unclear");
    thresholds = { sameTask: 1.5, taskNoteNew: 1, taskLapsed: 2 };
    expect(await rename(checks())).toBe("same");
    // Scored 0.6: a repeat at the default of 1, a new note once the cut is 0.5.
    const note = (target: TaskChecks) =>
      target.noteIsNew({
        runId: "run_checks",
        loopId: "loop_fixture",
        documentId: null,
        task: { title: "Book the hall", description: "" },
        recentNotes: ["Asked for the deposit amount."],
        note: "Asked about the deposit.",
      });
    score = 1;
    expect(await note(checks())).toBe(true);
    thresholds = { sameTask: 1.5, taskNoteNew: 1.2, taskLapsed: 2 };
    expect(await note(checks())).toBe(false);
    expect(
      listDecisionsForRun(db, "run_checks").map((d) => [d.lane, d.threshold, d.verdict]),
    ).toEqual([
      ["same_task", 2, "skip"],
      ["same_task", 1.5, "pass"],
      ["adds_new", 1, "pass"],
      ["adds_new", 1.2, "skip"],
    ]);
  });

  test("every verdict, outage included, is a row even when no document anchors the task", async () => {
    score = 3;
    expect(await rename(checks())).toBe("same");
    score = 0;
    expect(await rename(checks())).toBe("different");
    score = "outage";
    expect(await rename(checks())).toBe("unavailable");
    expect(listDecisionsForRun(db, "run_checks").map((d) => [d.verdict, d.documentId])).toEqual([
      ["pass", null],
      ["skip", null],
      ["unavailable", null],
    ]);
    expect(listDecisionsForRun(db, "run_checks")[0]).toMatchObject({
      purpose: "task-check",
      lane: "same_task",
      recordId: "loop_fixture",
      requestJson: null,
    });
  });

  test("the exact question and answer go to the payload store under the task's subjects", async () => {
    score = 3;
    await rename(checks());
    expect(records[0]!.payloadCapture).toBe(capture);
    const request = JSON.parse(records[0]!.payload!.requestJson) as {
      state: { after: { title: string } };
      questions: Record<string, unknown>;
    };
    expect(request.state.after.title).toBe("Book the main hall");
    expect(Object.keys(request.questions)).toEqual(["same_task"]);
    expect(JSON.parse(records[0]!.payload!.responseJson!)).toMatchObject({
      answers: { same_task: { score: 3 } },
    });
  });

  test("the owner's reactions to things like the new title or the note go in the state, when there are any", async () => {
    score = 3;
    interest = {
      positive: [
        {
          text: "Book the hall for the review",
          source: "task_accepted",
          ageDays: 2,
          similarity: 0.7,
          basis: "words",
        },
      ],
      negative: [],
      statements: [],
    };
    await rename(checks(true, true));
    expect(lookups).toEqual(["Book the main hall"]);
    const request = () =>
      JSON.parse(records.at(-1)!.payload!.requestJson) as { state: Record<string, unknown> };
    expect(request().state.owner_interest).toEqual(interest);
    expect(records.at(-1)!.rubricVersion).toBe("task-check-v4");

    await checks(true, true).noteIsNew({
      runId: "run_checks",
      loopId: "loop_fixture",
      documentId: null,
      task: { title: "Book the hall", description: "" },
      recentNotes: ["Quote requested"],
      note: "The hall confirmed the date.",
    });
    expect(lookups.at(-1)).toBe("The hall confirmed the date.");
    expect(request().state.owner_interest).toEqual(interest);

    // Nothing resembling it, or no lookup at all, leaves the request without the key.
    interest = null;
    await rename(checks(true, true));
    expect(request().state).not.toHaveProperty("owner_interest");
    await rename(checks());
    expect(request().state).not.toHaveProperty("owner_interest");
    expect(lookups).toHaveLength(3);
  });

  test("a failing lookup leaves the check to judge without it", async () => {
    score = 3;
    const failing = new TaskChecks({
      getThresholds: () => BRAIN_DEFAULTS.thresholds,
      getDecision: () => decision,
      interest: { lookup: () => Promise.reject(new Error("ledger locked")) },
      recordDecision: (record) => {
        records.push(record);
        return Promise.resolve();
      },
      capturePayload: () => capture,
      recordSpend: () => Promise.resolve(),
      clock: () => (now += 1),
      idGen: () => randomUUID(),
      log,
    });
    expect(await rename(failing)).toBe("same");
    const request = JSON.parse(records[0]!.payload!.requestJson) as {
      state: Record<string, unknown>;
    };
    expect(request.state).not.toHaveProperty("owner_interest");
  });

  test("a day that passed is judged once per wording, day and model, and an outage is asked again", async () => {
    const task = {
      title: "Carry the parade banner",
      description: "",
      day: "2026-03-02",
      type: "on_day",
    };
    const target = checks();
    const ask = () =>
      target.lapsed({ runId: null, loopId: "loop_l", documentId: null, task, today: "2026-03-03" });
    score = "outage";
    expect(await ask()).toBe("unavailable");
    expect(target.knownLapsed(db, "loop_l", task)).toBeNull();
    score = 1.9;
    expect(await ask()).toBe("standing");
    expect(target.knownLapsed(db, "loop_l", task)).toBe("standing");
    // The stored score is read at the current cut.
    thresholds = { ...thresholds, taskLapsed: 1.5 };
    expect(target.knownLapsed(db, "loop_l", task)).toBe("lapsed");
    expect(target.knownLapsed(db, "loop_l", { ...task, day: "2026-03-09" })).toBeNull();
    expect(
      target.knownLapsed(db, "loop_l", { ...task, title: "Carry the parade flag" }),
    ).toBeNull();
    expect(target.knownLapsed(db, "loop_other", task)).toBeNull();
    expect(records.at(-1)).toMatchObject({ runId: null, lane: "lapsed", recordId: "loop_l" });
  });

  test("no decision model means no decision and no row", async () => {
    expect(await rename(checks(false))).toBe("unchecked");
    expect(records).toEqual([]);
  });
});
