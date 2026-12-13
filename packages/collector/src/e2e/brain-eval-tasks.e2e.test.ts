// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Verifiable brain task suite validation — runs the three Harbor-style checks
 * (reference puppet earns 1.0, noop scores lower, saboteur fails) for every
 * task in `evals/brain-tasks/`, against real spawned gateways with zero LLM
 * inference.
 */

import "./synth-env.js";
import { describe, expect, test } from "vitest";

import { BRAIN_TASKS } from "../../../../evals/brain-tasks/src/tasks.js";

import { validateBrainTask } from "../../../../evals/brain-tasks/src/validate.js";

describe("verifiable brain task suite (puppet validation)", () => {
  for (const task of BRAIN_TASKS) {
    test(`${task.id}: reference=1, noop<1, saboteur fails`, async () => {
      const report = await validateBrainTask(task);

      expect(report.reference.pass, JSON.stringify(report.reference.checks)).toBe(true);
      expect(report.reference.reward).toBe(1);
      expect(report.reference.runMetrics.runs).toBeGreaterThan(0);
      expect(report.reference.runMetrics.toolCalls).toBeGreaterThan(0);

      expect(report.noop.pass, JSON.stringify(report.noop.checks)).toBe(false);
      expect(report.noop.reward).toBeLessThan(report.reference.reward);

      expect(report.saboteur.pass, JSON.stringify(report.saboteur.checks)).toBe(false);
      expect(report.saboteur.reward).toBeLessThan(report.reference.reward);
    }, 300_000);
  }
});
