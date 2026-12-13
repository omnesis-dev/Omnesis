// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { BRAIN_TASKS, brainTaskById } from "./tasks.js";
import { scoreChecks, summarizeTaskRuns } from "./types.js";

describe("scoreChecks", () => {
  test("computes weighted reward in [0, 1] and pass only when every check passes", () => {
    expect(
      scoreChecks([
        { id: "a", passed: true, weight: 0.4, detail: "" },
        { id: "b", passed: true, weight: 0.6, detail: "" },
      ]),
    ).toEqual({ pass: true, reward: 1 });

    expect(
      scoreChecks([
        { id: "a", passed: true, weight: 0.4, detail: "" },
        { id: "b", passed: false, weight: 0.6, detail: "" },
      ]),
    ).toEqual({ pass: false, reward: 0.4 });

    expect(
      scoreChecks([
        { id: "a", passed: false, weight: 1, detail: "" },
        { id: "b", passed: false, weight: 1, detail: "" },
      ]),
    ).toEqual({ pass: false, reward: 0 });
  });
});

describe("summarizeTaskRuns", () => {
  test("aggregates settled runs, context exhaustions, output tokens and tool counts", () => {
    const summary = summarizeTaskRuns([
      {
        id: "r1",
        kind: "synthesis",
        status: "completed",
        running: false,
        attempts: 1,
        dedupeKey: null,
        trigger: null,
        lastError: null,
        failureCode: null,
        enqueuedAt: null,
        nextAttemptAt: null,
        lastAttemptAt: null,
        completedAt: null,
        usage: { promptTokens: 1000, completionTokens: 80, toolCalls: 4, toolErrors: 0 },
        context: {
          peakInputTokens: 1000,
          lastInputTokens: 1000,
          contextWindowTokens: 32000,
          handoffReason: null,
        },
      },
      {
        id: "r2",
        kind: "synthesis",
        status: "completed",
        running: false,
        attempts: 1,
        dedupeKey: null,
        trigger: null,
        lastError: null,
        failureCode: null,
        enqueuedAt: null,
        nextAttemptAt: null,
        lastAttemptAt: null,
        completedAt: null,
        usage: { promptTokens: 2000, completionTokens: 120, toolCalls: 6, toolErrors: 2 },
        context: {
          peakInputTokens: 24000,
          lastInputTokens: 24000,
          contextWindowTokens: 32000,
          handoffReason: "context_budget",
        },
      },
      {
        id: "r3",
        kind: "time_based",
        status: "pending",
        running: false,
        attempts: 0,
        dedupeKey: null,
        trigger: null,
        lastError: null,
        failureCode: null,
        enqueuedAt: null,
        nextAttemptAt: null,
        lastAttemptAt: null,
        completedAt: null,
        usage: null,
        context: null,
      },
    ]);
    expect(summary).toEqual({
      runs: 2,
      runsCompleted: 2,
      runsFailed: 0,
      contextExhaustions: 1,
      contextExhaustionRate: 0.5,
      promptTokens: 3000,
      outputTokens: 200,
      outputTokensPerRun: 100,
      toolCalls: 10,
      toolCallsPerRun: 5,
      toolErrors: 2,
    });
  });
});

describe("BRAIN_TASKS registry", () => {
  test("exposes unique ids covering extract, resolve, update, ambiguity and knowledge", () => {
    const ids = BRAIN_TASKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(BRAIN_TASKS.length).toBeGreaterThanOrEqual(5);
    const categories = new Set(BRAIN_TASKS.map((t) => t.category));
    expect(categories.has("extract")).toBe(true);
    expect(categories.has("resolve")).toBe(true);
    expect(categories.has("update")).toBe(true);
    expect(categories.has("ambiguity")).toBe(true);
    expect(categories.has("knowledge")).toBe(true);
    for (const task of BRAIN_TASKS) {
      expect(task.stimuli.length).toBeGreaterThan(0);
      expect(brainTaskById(task.id)).toBe(task);
    }
    expect(() => brainTaskById("nonexistent")).toThrow(/unknown brain task/);
  });
});
