// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLogger, type DecisionCapability, type DecisionRequest } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { insertCognitionDecision, listDecisionsForRun } from "../storage/decisions.js";
import { BRAIN_DEFAULTS } from "../config.js";
import { TaskProposeGate } from "./task-propose.js";
import type { TaskProposeGateMode } from "../config.js";
import type { DecisionPayloadCapture } from "../decision-payload.js";
import type { InterestExample, OwnerInterest } from "../interest/lookup.js";
import type { CognitionDecisionRecord } from "../storage/decisions.js";
import type Database from "better-sqlite3";

const log = createLogger("test").child("task-propose");
const capture: DecisionPayloadCapture = {
  erasureGeneration: 0,
  subjects: [{ kind: "source", id: "doc_fixture" }],
};

const example = (source: string, text: string): InterestExample => ({
  text,
  source,
  basis: "words",
  ageDays: 3,
  similarity: 0.8,
});
const accepted = (text: string) => example("task_accepted", text);
const ignored = (text: string) => example("task_ignored", text);
const interestOf = (over: Partial<OwnerInterest>): OwnerInterest => ({
  positive: [],
  negative: [],
  statements: [],
  ...over,
});

describe("TaskProposeGate", () => {
  let path: string;
  let db: Database.Database;
  let score: number | "outage";
  let mode: TaskProposeGateMode;
  let interest: OwnerInterest | null;
  let lookups: string[];
  let asked: DecisionRequest[];
  let records: CognitionDecisionRecord[];
  let now = 1_000;
  let thresholds: { taskAdopt: number; taskWithhold: number };

  const decision: DecisionCapability = {
    modelId: "scripted-decision",
    decide: (request) => {
      asked.push(request);
      if (score === "outage") return Promise.reject(new Error("decision offline"));
      const [id] = Object.keys(request.questions);
      return Promise.resolve({
        model: "scripted-decision",
        answers: { [id!]: { type: "score", score } },
      });
    },
    dispose() {},
  };
  const gate = (withModel = true) =>
    new TaskProposeGate({
      getThresholds: () => thresholds,
      getDecision: () => (withModel ? decision : null),
      getMode: () => mode,
      interest: {
        lookup: (query) => {
          lookups.push(query.text);
          return Promise.resolve(interest);
        },
      },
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
  const judge = (target = gate()) =>
    target.judge({
      runId: "run_propose",
      loopId: "loop_new",
      documentId: null,
      title: "Renew the studio lease",
      description: "The landlord asked for an answer by Friday.",
    });

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    records = [];
    asked = [];
    lookups = [];
    mode = "enforce";
    score = 1;
    thresholds = BRAIN_DEFAULTS.thresholds;
    interest = interestOf({ positive: [accepted("Renew the gym membership")] });
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  test("filter never adopts and requires clear negative precedent before hiding a suggestion", async () => {
    mode = "filter";
    score = 2;
    expect((await judge()).enforced).toBe(false);
    score = 0;
    const negative = [ignored("Read the studio bulletin")];
    interest = interestOf({ negative });
    expect((await judge()).enforced).toBe(false);
    negative.push(ignored("Read the next studio bulletin"));
    expect(await judge()).toMatchObject({ tier: "withhold", enforced: true });
    expect(records.at(-1)?.enforced).toBe(true);
    interest = interestOf({ negative, positive: [accepted("Read the studio notice")] });
    expect((await judge()).enforced).toBe(false);
    interest = interestOf({
      statements: [
        { text: "Fewer bulletins", direction: "less", ageDays: 1, similarity: 0.9, basis: "words" },
      ],
    });
    expect((await judge()).enforced).toBe(true);
    score = "outage";
    expect(await judge()).toMatchObject({ tier: "suggest", enforced: false });
  });

  test("off asks nothing: no lookup, no model call, no row", async () => {
    mode = "off";
    expect(await judge()).toEqual({ tier: "suggest", enforced: false, reason: expect.any(String) });
    expect(lookups).toEqual([]);
    expect(asked).toEqual([]);
    expect(records).toEqual([]);
  });

  test("a suggestion nothing resembles is offered without a model call or a row", async () => {
    interest = null;
    expect((await judge()).tier).toBe("suggest");
    expect(lookups).toEqual([
      "Renew the studio lease\nThe landlord asked for an answer by Friday.",
    ]);
    expect(asked).toEqual([]);
    expect(records).toEqual([]);
  });

  test("no decision model means no judgement and no row", async () => {
    expect((await judge(gate(false))).tier).toBe("suggest");
    expect(asked).toEqual([]);
    expect(records).toEqual([]);
  });

  test("the model reads the task beside the owner's reactions, kept under the subjects", async () => {
    score = 2;
    await judge();
    expect(asked[0]!.state).toEqual({
      task: {
        title: "Renew the studio lease",
        description: "The landlord asked for an answer by Friday.",
      },
      owner_interest: interest,
    });
    expect(Object.keys(asked[0]!.questions)).toEqual(["tier"]);
    expect(records[0]!.payloadCapture).toBe(capture);
    const request = JSON.parse(records[0]!.payload!.requestJson) as {
      state: { owner_interest: OwnerInterest };
    };
    expect(request.state.owner_interest.positive[0]!.text).toBe("Renew the gym membership");
    expect(records[0]!.requestJson).toBeNull();
  });

  test("adopt needs something the owner wanted and nothing they did not", async () => {
    score = 2;
    interest = interestOf({
      positive: [accepted("Renew the gym membership"), accepted("Renew the van insurance")],
    });
    expect(await judge()).toEqual({
      tier: "adopt",
      enforced: true,
      reason: "Adopted: like 2 tasks you accepted or created",
    });
    interest = interestOf({
      positive: [accepted("Renew the gym membership")],
      negative: [ignored("Renew the magazine subscription")],
    });
    expect((await judge()).tier).toBe("suggest");
    interest = interestOf({ negative: [ignored("Renew the magazine subscription")] });
    expect((await judge()).tier).toBe("suggest");
    interest = interestOf({
      statements: [
        { text: "lease renewals", direction: "more", ageDays: 1, similarity: 0.7, basis: "words" },
      ],
    });
    expect(await judge()).toEqual({
      tier: "adopt",
      enforced: true,
      reason: "Adopted: like what you asked for more of",
    });
    // Every answer is a row; a tier the examples could not support was not acted on.
    expect(
      listDecisionsForRun(db, "run_propose").map((d) => [d.verdict, d.score, d.enforced]),
    ).toEqual([
      ["pass", 2, true],
      ["pass", 2, false],
      ["pass", 2, false],
      ["pass", 2, true],
    ]);
    expect(listDecisionsForRun(db, "run_propose")[0]).toMatchObject({
      purpose: "task-propose",
      lane: "tier",
      recordId: "loop_new",
      documentId: null,
      threshold: 1.5,
      rubricVersion: "task-propose-v3",
    });
  });

  test("reads the tier at the configured cuts, and ledgers the adoption cut", async () => {
    // Scored 1.6: adopted at the 1.5 default, only suggested once adoption needs 1.8.
    score = 1.6;
    expect((await judge()).tier).toBe("adopt");
    thresholds = { taskAdopt: 1.8, taskWithhold: 0.5 };
    expect((await judge()).tier).toBe("suggest");
    // Scored 0.6: suggested at the 0.5 default, withheld once withholding reaches 0.8.
    interest = interestOf({ negative: [ignored("Renew the parking permit")] });
    score = 0.6;
    expect((await judge()).tier).toBe("suggest");
    thresholds = { taskAdopt: 1.8, taskWithhold: 0.8 };
    expect((await judge()).tier).toBe("withhold");
    expect(
      listDecisionsForRun(db, "run_propose").map((d) => [d.score, d.threshold, d.verdict]),
    ).toEqual([
      [1.6, 1.5, "pass"],
      [1.6, 1.8, "pass"],
      [0.6, 1.8, "pass"],
      [0.6, 0.8, "skip"],
    ]);
  });

  test("a score equal to a cut falls on its upper side: adopted at the adoption cut, suggested at the withhold cut", async () => {
    thresholds = { taskAdopt: 1.8, taskWithhold: 0.8 };
    score = 1.8;
    expect((await judge()).tier).toBe("adopt");
    // An ignored example makes withholding reachable, so only the comparison keeps it suggested.
    interest = interestOf({ negative: [ignored("Renew the parking permit")] });
    score = 0.8;
    expect((await judge()).tier).toBe("suggest");
    score = 0.79;
    expect((await judge()).tier).toBe("withhold");
    expect(
      listDecisionsForRun(db, "run_propose").map((d) => [d.score, d.threshold, d.verdict]),
    ).toEqual([
      [1.8, 1.8, "pass"],
      [0.8, 1.8, "pass"],
      [0.79, 0.8, "skip"],
    ]);
  });

  test("withhold needs something the owner did not want", async () => {
    score = 0;
    expect((await judge()).tier).toBe("suggest");
    interest = interestOf({ negative: [ignored("Renew the magazine subscription")] });
    expect(await judge()).toEqual({
      tier: "withhold",
      enforced: true,
      reason: "Withheld: like 1 suggestion you ignored",
    });
    interest = interestOf({
      negative: [example("brief_not_interested", "Lease renewal reminders")],
    });
    expect((await judge()).reason).toBe("Withheld: like 1 item you did not want");
    expect(
      listDecisionsForRun(db, "run_propose").map((d) => [d.verdict, d.score, d.enforced]),
    ).toEqual([
      ["skip", 0, false],
      ["skip", 0, true],
      ["skip", 0, true],
    ]);
  });

  test("a middle score suggests, and is a pass", async () => {
    score = 1;
    expect(await judge()).toEqual({
      tier: "suggest",
      enforced: true,
      reason: "Suggested: no clear precedent",
    });
    expect(records.map((r) => [r.verdict, r.enforced])).toEqual([["pass", true]]);
  });

  test("shadow records the verdict without acting on it", async () => {
    mode = "shadow";
    score = 0;
    interest = interestOf({ negative: [ignored("Renew the magazine subscription")] });
    expect(await judge()).toEqual({
      tier: "withhold",
      enforced: false,
      reason: "Withheld: like 1 suggestion you ignored",
    });
    expect(records.map((r) => [r.verdict, r.enforced])).toEqual([["skip", false]]);
  });

  test("an outage is an unavailable row and the suggestion is offered", async () => {
    score = "outage";
    expect((await judge()).tier).toBe("suggest");
    expect(records.map((r) => [r.verdict, r.score, r.error])).toEqual([
      ["unavailable", null, "decision offline"],
    ]);
  });

  test("a failing lookup offers the suggestion", async () => {
    const failing = new TaskProposeGate({
      getThresholds: () => BRAIN_DEFAULTS.thresholds,
      getDecision: () => decision,
      getMode: () => mode,
      interest: { lookup: () => Promise.reject(new Error("ledger locked")) },
      recordDecision: () => Promise.resolve(),
      recordSpend: () => Promise.resolve(),
      clock: () => now,
      idGen: () => randomUUID(),
      log,
    });
    expect((await judge(failing)).tier).toBe("suggest");
    expect(asked).toEqual([]);
  });
});
