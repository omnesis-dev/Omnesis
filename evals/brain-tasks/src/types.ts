// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Verifiable Brain task suite contract — each task pairs an invented synthetic
 * stimulus sequence with a deterministic end-state verifier that reads ONLY
 * through the admin API (`BrainObs`) and returns a scalar reward in `[0, 1]`
 * alongside per-run usage metrics.
 */

// eslint-disable-next-line no-restricted-imports -- evals tooling reaches into the collector e2e kit; evals/brain-tasks is not a workspace package
import type {
  BenchDoc,
  BrainObs,
  PuppetBehaviors,
  RunDto,
} from "../../../packages/collector/src/e2e/brain-bench/index.js";

/** One step of stimuli delivered to the gateway before settling. */
export interface BrainTaskStimulus {
  /** Documents pushed together in this step, then settled before the next step. */
  docs: readonly BenchDoc[];
}

/** One deterministic check contributing to a task's reward. */
export interface BrainTaskCheckResult {
  id: string;
  passed: boolean;
  weight: number;
  detail: string;
}

/** Per-run metrics collected from `/admin/brain/runs` after the task settles. */
export interface BrainTaskRunMetrics {
  runs: number;
  runsCompleted: number;
  runsFailed: number;
  contextExhaustions: number;
  contextExhaustionRate: number;
  promptTokens: number;
  outputTokens: number;
  outputTokensPerRun: number;
  toolCalls: number;
  toolCallsPerRun: number;
  toolErrors: number;
}

/** Result of grading one task's end state. */
export interface BrainTaskVerification {
  taskId: string;
  pass: boolean;
  /** Deterministic reward in `[0, 1]`. */
  reward: number;
  checks: BrainTaskCheckResult[];
  runMetrics: BrainTaskRunMetrics;
}

/** Context passed to a task's deterministic verifier. */
export interface BrainTaskVerifyContext {
  obs: BrainObs;
  /** Delivered document ids keyed by `externalId`. */
  docIds: ReadonlyMap<string, string>;
}

/** One self-contained, verifiable Brain task. */
export interface BrainTask {
  id: string;
  category: "extract" | "resolve" | "update" | "ambiguity" | "knowledge";
  description: string;
  /** In-tree synthetic universe name (defaults to `loops-test-life`). */
  universe: string;
  /** Ordered stimuli delivered and settled one step at a time. */
  stimuli: readonly BrainTaskStimulus[];
  /** Deterministic admin-API-only verifier returning reward in `[0, 1]`. */
  verify: (ctx: BrainTaskVerifyContext) => Promise<BrainTaskVerification>;
  /** Reference puppet behaviors that earn the maximum reward (`1.0`). */
  referenceBehaviors: PuppetBehaviors;
  /** Planted-defect saboteur behaviors that must fail (`pass === false`, `reward < 1`). */
  saboteurBehaviors: PuppetBehaviors;
}

/** Compute weighted reward in `[0, 1]` from a list of checks. */
export function scoreChecks(checks: readonly BrainTaskCheckResult[]): {
  pass: boolean;
  reward: number;
} {
  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  if (totalWeight <= 0) return { pass: true, reward: 1 };
  const earned = checks.reduce((sum, c) => sum + (c.passed ? c.weight : 0), 0);
  const reward = Math.max(0, Math.min(1, earned / totalWeight));
  return { pass: checks.every((c) => c.passed), reward };
}

/** Summarize settled runs from `/admin/brain/runs` into per-task run metrics. */
export function summarizeTaskRuns(runs: readonly RunDto[]): BrainTaskRunMetrics {
  const settled = runs.filter((r) => r.status === "completed" || r.status === "failed");
  const runsCompleted = settled.filter((r) => r.status === "completed").length;
  const runsFailed = settled.filter((r) => r.status === "failed").length;
  const contextExhaustions = settled.filter((r) => {
    const code = r.failureCode ?? null;
    const handoff = r.context?.handoffReason ?? null;
    return (
      code === "context_budget" ||
      code === "context_window_exceeded" ||
      handoff === "context_budget" ||
      handoff === "context_window_exceeded"
    );
  }).length;
  const promptTokens = settled.reduce((sum, r) => sum + (r.usage?.promptTokens ?? 0), 0);
  const outputTokens = settled.reduce((sum, r) => sum + (r.usage?.completionTokens ?? 0), 0);
  const toolCalls = settled.reduce((sum, r) => sum + (r.usage?.toolCalls ?? 0), 0);
  const toolErrors = settled.reduce((sum, r) => sum + (r.usage?.toolErrors ?? 0), 0);
  const total = settled.length;
  return {
    runs: total,
    runsCompleted,
    runsFailed,
    contextExhaustions,
    contextExhaustionRate: total === 0 ? 0 : contextExhaustions / total,
    promptTokens,
    outputTokens,
    outputTokensPerRun: total === 0 ? 0 : outputTokens / total,
    toolCalls,
    toolCallsPerRun: total === 0 ? 0 : toolCalls / total,
    toolErrors,
  };
}
