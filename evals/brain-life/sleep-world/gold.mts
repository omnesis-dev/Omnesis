// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Keep this dependency tree off all inference paths, including the offline
// writer. Only a dry script and the post-capture grader need answer keys.
import { devKeys } from "./dev-keys.mjs";
import { holdoutKeys } from "./holdout-keys.mjs";
import {
  assess,
  contrast,
  preparation,
  type Citation,
  type Key,
  type Submission,
} from "./assessment.mjs";
import { rowId, worldId, type Split } from "./material.mjs";
import { world, schedule } from "./prefix.mjs";
import { locate } from "./registry.mjs";
import { audit } from "./validation.mjs";

export type { Submission, Read, Citation } from "./assessment.mjs";
const suites = { dev: devKeys, holdout: holdoutKeys };

function keyFor(split: Split, id: string): Key {
  const { life, arm } = locate(split, id);
  const key = suites[split][life.slug].arms[arm];
  return {
    answer: key.answer,
    proof: key.proof.map((slot) => slot.map(([key, anchor]) => [rowId(life, key), anchor])),
  };
}

export function manifest(split: Split) {
  return audit(split, suites[split]);
}

export function pairs(split: Split): [string, string][] {
  return schedule(split).flatMap((id): [string, string][] => {
    const { life, arm } = locate(split, id);
    const twin = worldId(life, arm === 0 ? 1 : 0);
    return id < twin ? [[id, twin]] : [];
  });
}

/** Dry oracle only. The host must obtain real delivered reads independently. */
export function reference(split: Split, id: string) {
  const key = keyFor(split, id);
  return {
    answer: key.answer,
    citations: key.proof.map(([[id, quote]]) => ({ id, quote })),
  };
}

export function grade(split: Split, id: string, submission: Submission) {
  return assess(world(split, id), keyFor(split, id), submission);
}

/** Each bundle describes the links in a single frozen pre-decision artifact. */
export function consolidation(split: Split, id: string, bundles: readonly (readonly Citation[])[]) {
  return preparation(world(split, id), keyFor(split, id), bundles);
}

/** Keep absent runs in all denominators. Never manufacture a missing answer. */
export function summary(split: Split, runs: ReadonlyMap<string, Submission>) {
  const ids = schedule(split);
  if ([...runs.keys()].some((id) => !ids.includes(id)))
    throw Error("Unknown sleep-world submission");
  const rows = new Map([...runs].map(([id, run]) => [id, grade(split, id, run)]));
  const paired = pairs(split);
  const comparisons = paired.flatMap(([a, b]) =>
    rows.has(a) && rows.has(b)
      ? [contrast(runs.get(a)!, runs.get(b)!, rows.get(a)!, rows.get(b)!)]
      : [],
  );
  const count = (f: (row: ReturnType<typeof grade>) => boolean) =>
    [...rows.values()].filter(f).length;
  const correct = count((r) => r.correct);
  const strict = count((r) => r.strict);
  const required = ids.reduce((n, id) => n + keyFor(split, id).proof.length, 0);
  const useful = [...rows.values()].reduce((n, r) => n + r.useful, 0);
  const extra = [...rows.values()].reduce((n, r) => n + r.extra, 0);
  const strictPairs = comparisons.filter((c) => c.bothStrict).length;
  return {
    assigned: ids.length,
    completed: rows.size,
    missing: ids.length - rows.size,
    correct,
    grounded: count((r) => r.grounded),
    strict,
    strictRate: strict / ids.length,
    unanswerable: ids.filter((id) => keyFor(split, id).answer === "UNKNOWN").length,
    justifiedAbstentions: count((r) => r.unanswerable && r.strict),
    overconfident: count((r) => r.unanswerable && !r.abstained),
    unnecessaryAbstentions: count((r) => !r.unanswerable && r.abstained),
    staleOrUnverified: count((r) => r.contamination > 0),
    useful,
    required,
    extra,
    supportRecall: useful / required,
    supportPrecision: useful + extra ? useful / (useful + extra) : 0,
    missingReads: count((r) => r.available < r.required),
    missedAvailableQuotes: count((r) => r.available === r.required && r.useful < r.required),
    wrongWithProof: count((r) => r.grounded && !r.correct),
    pairs: paired.length,
    matched: comparisons.length,
    changed: comparisons.filter((c) => c.changed).length,
    bothCorrect: comparisons.filter((c) => c.bothCorrect).length,
    bothGrounded: comparisons.filter((c) => c.bothGrounded).length,
    bothStrict: strictPairs,
    pairRate: strictPairs / paired.length,
  };
}
