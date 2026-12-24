// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What Omnesis makes of a possible duplicate, and whether its people start
 * ticked. The cases every client agrees on are in
 * `wire-fixtures/merge-suggestions.json`.
 */

/** What an automatic check's lane says. A held or unknown lane settled nothing. */
const LANE_STANCE = { merge: "same", distinct: "different", unavailable: "unchecked" };
const VERDICT_STANCE = { merge: "same", distinct: "different" };

/**
 * `same`, `different`, `unsure`, `unchecked`, or null when nothing has looked at
 * the pair. The judgement's lane is its answer; its `verdict` only says whether
 * the model replied. The assistant and the check that disagree leave it unsure.
 */
export function mergeStance({ adjudicationVerdict, judgement }) {
  const assistant = adjudicationVerdict ? VERDICT_STANCE[adjudicationVerdict] ?? "unsure" : null;
  const check = judgement ? LANE_STANCE[judgement.lane] ?? "unsure" : null;
  if (assistant && check && assistant !== check) return "unsure";
  return assistant ?? check;
}

/** Whether a group's people start ticked: nobody does unless every opinion on it is that they are the same. */
export const startsTicked = (candidates) =>
  candidates.every((candidate) => [null, "same"].includes(mergeStance(candidate)));
