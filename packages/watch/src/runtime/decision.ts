// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { forwardsDecisionEvidence, type DecisionNode } from "../dsl/schema.js";
import { evaluatePredicate } from "./evaluate.js";
import type { JudgeRequest, JudgeVerdict } from "./providers.js";

export function decisionRequest(
  node: DecisionNode,
): Pick<JudgeRequest, "proposition" | "decision" | "outputSchema"> {
  return {
    proposition: node.question,
    decision: {
      labels: node.labels,
      mode: node.mode ?? "enforce",
      fireWhen: node.fire_when,
      ...(node.escalate_below !== undefined ? { escalateBelow: node.escalate_below } : {}),
    },
    outputSchema: Object.fromEntries(node.labels.map((label) => [label, "number"])),
  };
}

interface DecisionOutcome {
  readonly fired: boolean;
  readonly detail: string;
  /** A blind review receives the incoming evidence even if no score is available. */
  readonly scores?: Record<string, number>;
}

/** A classifier cannot approve a watch by writing "fired" into its model response.
 * The predicate runs here, with the same semantics in live and scripted evaluation.
 */
export function decisionOutcome(node: DecisionNode, verdict: JudgeVerdict): DecisionOutcome {
  if (verdict.unanswered) {
    return { fired: forwardsDecisionEvidence(node), detail: "scores unavailable" };
  }
  // Counting replays have no score. Count every possible fallback for an
  // upper bound on independent reviews, without simulating a positive verdict.
  if (!verdict.fired) return { fired: forwardsDecisionEvidence(node), detail: "no scores" };
  const scores: Record<string, number> = {};
  let total = 0;
  for (const label of node.labels) {
    const value = verdict.output[label];
    if (
      !Object.hasOwn(verdict.output, label) ||
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      value > 1
    ) {
      return { fired: forwardsDecisionEvidence(node), detail: "invalid scores" };
    }
    scores[label] = value;
    total += value;
  }
  // Match the live scorer's rounding tolerance for an exclusive choice.
  if (Object.keys(verdict.output).length !== node.labels.length || Math.abs(total - 1) > 0.001) {
    return { fired: forwardsDecisionEvidence(node), detail: "invalid scores" };
  }

  const matched = evaluatePredicate(node.fire_when, scores);
  const uncertain =
    node.escalate_below !== undefined && Math.max(...Object.values(scores)) < node.escalate_below;
  if (node.mode === "shadow") {
    return { fired: true, detail: matched ? "shadow: would pass" : "shadow: would hold" };
  }
  if (uncertain) return { fired: true, detail: "uncertain: escalated" };
  return {
    fired: matched,
    detail: matched ? "scores passed" : "scores held",
    ...(forwardsDecisionEvidence(node) ? {} : { scores }),
  };
}
