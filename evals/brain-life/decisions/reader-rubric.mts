// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { matches } from "./cases.mjs";
import { reviewDrafts } from "./judgments.mjs";
import { policies, type Policy } from "./lookup.mjs";
import type { answerStudy } from "./answer.mjs";

type Study = Awaited<ReturnType<typeof answerStudy>>;
export function anonymize({ scenes, submitted }: Study) {
  return scenes
    .map(({ ask, current, past, answer, reason }, i) => ({
      ask,
      current,
      past,
      reference: answer,
      reason,
      drafts: submitted
        .filter((r) => r.position === i)
        .map(({ key, answer }) => ({ key, ...answer }))
        .sort((a, b) => a.key.localeCompare(b.key)),
    }))
    .filter((r) => r.drafts.length);
}
export function gradeLookup(study: Study, paths: string[], disputes: boolean) {
  const review = reviewDrafts(anonymize(study), paths);
  if (disputes) return review.dispute;
  if (review.accepted.size !== study.submitted.length) throw Error("Unresolved grades");
  function score(arm: Policy) {
    const totals = {
      correct: 0,
      one: 0,
      two: 0,
      abstained: 0,
      clarified: 0,
      both: 0,
      unsupported: 0,
      falseAnswers: 0,
      unusable: 0,
    };
    const success = study.scenes.map(({ need }, i) => {
      const actual = study.submitted.find((r) => r.position === i && r.arms.includes(arm));
      if (!actual) {
        totals.unusable++;
        return false;
      }
      const { answer, key, earlier } = actual;
      const { supported, useful } = review.accepted.get(key)!;
      if (!supported) totals.unsupported++;
      if (!earlier) totals.unusable++;
      if (answer.result === "clarify") {
        if (need.length) return false;
        totals.abstained++;
        if (!earlier || !supported || !useful) return false;
        totals.clarified++;
        return true;
      }
      if (!need.length || !supported || !useful) totals.falseAnswers++;
      if (!need.length || !earlier || !matches(need, earlier) || !supported || !useful)
        return false;
      totals.correct++;
      if (need.length === 1) totals.one++;
      else totals.two++;
      return true;
    });
    totals.both = study.pairs.filter(([a, b]) => success[a] && success[b]).length;
    return totals;
  }
  return {
    summary: study.summary,
    judged: review.count,
    disagreed: review.n,
    grades: Object.fromEntries(policies.map((k) => [k, score(k)])),
  };
}
