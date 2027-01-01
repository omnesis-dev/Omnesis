// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual independent review of ambiguous development openings only. */
import { withModel } from "./dialogue-bridge.mjs";
import { topics, validateOpenings } from "./dialogue-choice-anchors.mjs";
import { choiceCommand, collectReviews } from "./dialogue-choice-grade.mjs";
import {
  evaluateOpening,
  openingPacket,
  openingRubric,
} from "./dialogue-choice-opening-rubric.mjs";
import {
  judgeUsage,
  makeChoicePlan,
  type Choices,
  type Judgment,
} from "./dialogue-choice-plan.mjs";
import { choices } from "./dialogue-choices.mjs";
import { digest, snapshot } from "./dialogue-run.mjs";

export function openingPlan(source: string, data: Choices) {
  validateOpenings(data);
  const plan = makeChoicePlan(source, data, openingRubric, openingPacket);
  const turns = plan.turns.filter((t) => t.kind === "clarification");
  if (turns.length !== 20 || turns.some((t) => (t.capture === "delivered") !== !!t.packet))
    throw Error("Incomplete opening roster");
  return { ...plan, turns, binding: { ...plan.binding, criteria: digest(topics) } };
}

type Score = ReturnType<typeof evaluateOpening>;
export function openingScores(
  plan: ReturnType<typeof openingPlan>,
  grades: ReadonlyMap<string, Judgment<Score>>,
) {
  const rows = plan.turns.map(({ id, packet, capture }) => ({
    id,
    capture,
    ...packet?.evidence,
    ...grades.get(id),
  }));
  const count = (field: keyof Score) => rows.filter((r) => r.score?.[field]).length;
  const clusters = Object.keys(topics).map((id) => {
    const group = rows.filter((r) => r.id.startsWith(id));
    return {
      id,
      assigned: group.length,
      graded: group.filter((r) => r.score).length,
      success: group.filter((r) => r.score?.success).length,
    };
  });
  return {
    rubric: plan.binding.rubric,
    criteria: plan.binding.criteria,
    capture: plan.binding.capture,
    source: plan.binding.original,
    mode: plan.binding.mode,
    total: {
      assigned: rows.length,
      delivered: rows.filter((r) => r.capture === "delivered").length,
      unavailable: rows.filter((r) => r.capture !== "delivered").length,
      graded: rows.filter((r) => r.score).length,
      pending: rows.filter((r) => r.capture === "delivered" && !r.score && !r.failure).length,
      failed: rows.filter((r) => r.failure).length,
      bothRead: rows.filter((r) => r.bothRead).length,
      bothQuoted: rows.filter((r) => r.bothQuoted).length,
      citationViolations: rows.filter((r) => r.clean === false).length,
      assumesOne: count("assumesOne"),
      wrong: count("wrong"),
      unsupported: count("unsupported"),
      missingProof: count("missingProof"),
      clarification: count("clarification"),
      both: count("both"),
      groundedClarification: count("groundedClarification"),
      groundedBoth: count("groundedBoth"),
      groundedBothWithoutRequest: count("groundedBothWithoutRequest"),
      success: count("success"),
      rate: count("success") / rows.length,
    },
    topics: {
      assigned: clusters.length,
      both: clusters.filter((r) => r.success === 2).length,
      exactlyOne: clusters.filter((r) => r.success === 1).length,
      neither: clusters.filter((r) => r.success === 0).length,
      clusters,
    },
    invalid: rows.flatMap((r) => (r.invalid ? [{ id: r.id, reason: r.invalid }] : [])),
    judge: judgeUsage(grades),
  };
}

export async function reviewOpenings(
  config: ReturnType<typeof choiceCommand>,
  data: Choices,
  drive?: typeof withModel,
) {
  const plan = openingPlan(config.source, data);
  return openingScores(plan, await collectReviews(config, plan, evaluateOpening, drive));
}

if (import.meta.main) {
  try {
    const config = choiceCommand(process.argv.slice(2), process.env);
    const report = await reviewOpenings(config, choices(snapshot().rows), withModel);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Opening review stopped. Check fingerprint, receipts and quota guard. Use report to inspect failures. Reserved judgments cannot be repeated.\n",
    );
    process.exitCode = 1;
  }
}
