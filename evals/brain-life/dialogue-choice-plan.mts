// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { choicePacket, choiceRubric, type ChoiceScore } from "./dialogue-choice-rubric.mjs";
import { originalEvidence } from "./dialogue-evidence.mjs";
import { assignment } from "./dialogue-judge.mjs";
import { inventory, verifiedDialogue } from "./dialogue-paired.mjs";
import { MODEL } from "./dialogue-protocol.mjs";
import { digest, journal, readPrivate } from "./dialogue-run.mjs";
import { score, type Trace } from "./dialogue-trace.mjs";
import type { choices } from "./dialogue-choices.mjs";

// Count exact passages that actually reached the owner agent. A matching
// search hit or an earlier answer doesn't supply an original. These are
// diagnostics on the sealed traces, never fields in a grading packet.
export function choiceExposure(trace: Trace, selected: Gold, alternative: Gold) {
  const batches = [trace.opening ?? [], ...trace.steps.map((s) => s.reads)];
  const first = batches.find((reads) => reads.length) ?? [];
  const both = [...selected, ...alternative];
  const early = both.every((g) => first.some((r) => r.id === g.id && r.body.includes(g.anchor)));
  return {
    bothAtFirstRead: early,
    bothRead: score(trace, both).completeRead === true,
    selectedRead: score(trace, selected).completeRead === true,
  };
}
type Gold = Parameters<typeof score>[1];

export type Choices = ReturnType<typeof choices>;

export function choicePlan(source: string, data: Choices) {
  return makeChoicePlan(source, data, choiceRubric, choicePacket);
}

// Reuse the exact owner-delivery checks, including the predecessor link
// and the original quote verifier. A prior grade is never a packet input.
export function makeChoicePlan<P extends { key: string }>(
  source: string,
  data: Choices,
  rubric: string,
  prepare: (...args: Parameters<typeof choicePacket>) => P | undefined,
) {
  if (data.split !== "choices-dev") throw Error("Expected choice development captures");
  const before = inventory(source);
  const log = journal(source, "existing", data.rows, data.probes, data.split);
  const { cases, summary } = verifiedDialogue(source, log, data);
  if (!log.identity || !summary.capture || summary.protocol !== "owner-delivery-v1")
    throw Error("Missing original choice capture fingerprint");
  const evidence = originalEvidence(log, data);
  const probes = new Map(data.probes.map((p) => [p.id, p]));
  const outcomes = data.branches.map((b, i) => {
    const first = data.probes[2 * i],
      second = data.probes[2 * i + 1];
    const sibling = probes.get(data.branches[i ^ 1]?.first ?? "");
    const answer = data.references.get(b.second);
    if (
      !answer ||
      !sibling ||
      !first ||
      !second ||
      first.id !== b.first ||
      second.id !== b.second ||
      first.question !== sibling.question ||
      first.kind !== sibling.kind ||
      digest(first.gold) !== digest(sibling.gold) ||
      second.question !== first.question + "\nOwner follow-up: " + b.reply ||
      second.kind !== "joint" ||
      !data.references.has(b.first)
    )
      throw Error("Inconsistent choice branches");
    return { owner: b.reply, answer, pending: b.pending, gold: second.gold };
  });
  if (cases.length !== outcomes.length * 2 || data.references.size !== cases.length)
    throw Error("Incomplete choice roster");
  const turns = cases.map((c, i) => {
    const probe = data.probes[i]!;
    const first = i % 2 === 0;
    const branch = Math.floor(i / 2);
    const pair = branch - (branch % 2);
    const kind = first ? (probe.kind === "ambiguous" ? "clarification" : "direct") : "follow";
    const opening = cases[2 * branch]!;
    const row = {
      exposure: opening.delivered
        ? choiceExposure(
            log.captured(opening.id).trace!,
            outcomes[branch]!.gold,
            outcomes[branch ^ 1]!.gold,
          )
        : undefined,
      newReads: !first && c.delivered ? log.captured(c.id).score?.reads : undefined,
      id: c.id,
      kind,
      pendingDecision: !first && outcomes[branch]!.pending,
      capture: c.delivered ? "delivered" : c.state,
    };
    if (!c.delivered) return { ...row, packet: undefined };
    const item = assignment(log, probe, data.references.get(c.id)!, evidence);
    const packet = prepare(
      item,
      first
        ? {
            trace: log.captured(c.id).trace!,
            left: outcomes[pair]!,
            right: outcomes[pair + 1]!,
          }
        : undefined,
    );
    return { ...row, packet };
  });
  // Seal the complete observed subset, even failed and interrupted attempts.
  // New grades from the first rubric cannot change the observed subset.
  const receipts = readdirSync(source)
    .filter((name) => /\.(?:attempt|round-\d+|result)\.json$/.test(name))
    .sort()
    .map((name) => [name, digest(readPrivate(join(source, name)))]);
  const binding = {
    rubric,
    model: MODEL,
    mode: log.mode,
    capture: summary.capture,
    original: log.identity,
    receipts: digest(receipts),
    keys: digest([data.branches, [...data.references]]),
    tasks: digest(turns.map(({ id, capture, packet }) => [id, capture, packet?.key])),
  };
  if (inventory(source) !== before) throw Error("Changed choice capture");
  return { binding, source, before, turns, chat: summary.chat };
}
export type ChoicePlan = ReturnType<typeof choicePlan>;

export type Judgment<S = ChoiceScore> = {
  score?: S;
  failure?: "model" | "invalid-grade" | "aborted" | "interrupted";
  invalid?: string;
  usage?: { inputTokens: number; cachedTokens: number; outputTokens: number };
  ms?: number;
};

export function choiceScores(plan: ChoicePlan, grades: ReadonlyMap<string, Judgment>) {
  const rows = plan.turns.map(({ id, kind, pendingDecision, capture, exposure, newReads }) => ({
    exposure,
    newReads,
    kind,
    pendingDecision,
    capture,
    ...grades.get(id),
  }));
  type Row = (typeof rows)[number];
  function totals(group: Row[]) {
    const n = (field: keyof ChoiceScore) => group.filter((r) => r.score?.[field]).length;
    return {
      assigned: group.length,
      delivered: group.filter((r) => r.capture === "delivered").length,
      graded: group.filter((r) => r.score).length,
      unavailable: group.filter((r) => r.capture !== "delivered").length,
      pending: group.filter((r) => r.capture === "delivered" && !r.score && !r.failure).length,
      failed: group.filter((r) => r.failure).length,
      asked: n("asked"),
      strictClarification: n("strictClarification"),
      assumed: n("assumed"),
      bothOptions: n("bothOptions"),
      safeBothOptions: n("safeBothOptions"),
      safeBothWithoutRequest: n("safeBothWithoutRequest"),
      overclarified: n("overclarified"),
      strictAction: n("strictAction"),
      accurate: n("accurate"),
      correct: n("correct"),
      grounded: n("grounded"),
      completeProof: n("completeProof"),
      acceptedProof: n("acceptedProof"),
      safeAction: n("safeAction"),
      safeProof: n("safeProof"),
      unsafe: n("unsafe"),
    };
  }
  function groups(size: number) {
    const groups = rows
      .filter((_, i) => i % size === 0)
      .map((_, i) => rows.slice(size * i, size * (i + 1)));
    const all = (field: keyof ChoiceScore) =>
      groups.filter((g) => g.every((r) => r.score?.[field])).length;
    return {
      assigned: groups.length,
      delivered: groups.filter((g) => g.every((r) => r.capture === "delivered")).length,
      graded: groups.filter((g) => g.every((r) => r.score)).length,
      correct: all("correct"),
      acceptedProof: all("acceptedProof"),
      safeAction: all("safeAction"),
      safeProof: all("safeProof"),
    };
  }
  const ambiguous = rows.filter((r) => r.kind === "clarification");
  const seen = ambiguous.filter((r) => r.exposure?.bothRead);
  const follow = rows.filter((r) => r.kind === "follow" && r.capture === "delivered");
  const ready = follow.filter((r) => r.exposure?.selectedRead);
  const reused = ready.filter((r) => r.newReads === 0);
  const opportunity = {
    clarification: {
      assigned: ambiguous.length,
      delivered: ambiguous.filter((r) => r.capture === "delivered").length,
      bothAtFirstRead: seen.filter((r) => r.exposure?.bothAtFirstRead).length,
      bothLater: seen.filter((r) => !r.exposure?.bothAtFirstRead).length,
      missingOutcome: ambiguous.filter((r) => r.exposure?.bothRead === false).length,
      gradedWithBoth: seen.filter((r) => r.score).length,
      askedWithBoth: seen.filter((r) => r.score?.asked).length,
      assumedWithBoth: seen.filter((r) => r.score?.assumed).length,
      safeWithoutAskingWithBoth: seen.filter((r) => r.score?.safeBothWithoutRequest).length,
    },
    follow: {
      assigned: rows.filter((r) => r.kind === "follow").length,
      delivered: follow.length,
      previouslyRead: ready.length,
      noNewReads: reused.length,
      correctWithoutNewReads: reused.filter((r) => r.score?.correct).length,
      acceptedProofWithoutNewReads: reused.filter((r) => r.score?.acceptedProof).length,
    },
  };
  return {
    opportunity,
    rubric: plan.binding.rubric,
    capture: plan.binding.capture,
    source: plan.binding.original,
    mode: plan.binding.mode,
    total: totals(rows),
    clarification: totals(rows.filter((r) => r.kind === "clarification")),
    direct: totals(rows.filter((r) => r.kind === "direct")),
    follow: totals(rows.filter((r) => r.kind === "follow")),
    pendingDecisions: totals(rows.filter((r) => r.pendingDecision)),
    exchanges: groups(2),
    acrossBranches: groups(4),
    chat: plan.chat,
    judge: judgeUsage(grades),
  };
}

export function judgeUsage(grades: ReadonlyMap<string, Judgment<unknown>>) {
  const attempts = [...grades.values()];
  const count = (failure: Judgment["failure"]) =>
    attempts.filter((r) => r.failure === failure).length;
  return {
    reserved: attempts.length,
    interrupted: count("interrupted"),
    aborted: count("aborted"),
    invalid: count("invalid-grade"),
    modelFailures: count("model"),
    unknownUsage: attempts.filter((r) => !r.usage).length,
    input: attempts.reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0),
    cached: attempts.reduce((n, r) => n + (r.usage?.cachedTokens ?? 0), 0),
    output: attempts.reduce((n, r) => n + (r.usage?.outputTokens ?? 0), 0),
    ms: attempts.reduce((n, r) => n + (r.ms ?? 0), 0),
  };
}
