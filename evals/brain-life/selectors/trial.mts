// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { requireCandidate } from "../qualification-custody.mjs";
import { catalog, type Split } from "./catalog.mjs";
import { replay, type Observation } from "./replay.mjs";

export function grade(expected: number | null, prior: number, row: Observation) {
  const { visible, opened, proof, reused, stale } = row;
  const wanted = expected !== null;
  const right = wanted && proof.includes(expected);
  const wrong = opened.some((id) => id !== expected);
  const invalid =
    row.invalid ||
    opened.some((id) => !proof.includes(id)) ||
    proof.some((id) => !opened.includes(id) || !visible.includes(id));
  const good = !wrong && !invalid && !stale && (wanted ? right : opened.length === 0);
  const other = visible.some((id) => id !== expected);
  const desired = wanted && visible.includes(expected);
  return {
    wanted,
    priorWanted: prior === expected,
    correct: wanted && good,
    wrongOnly: wanted && wrong && !right,
    mixed: right && wrong,
    missed: wanted && !right && !wrong,
    withheld: !wanted && good,
    leaked: !wanted && wrong,
    invalid,
    stale,
    reused,
    wrong,
    priorInstead: expected !== prior && opened.includes(prior),
    otherVisible: other,
    desired,
    onlyDesired: desired && !other,
    silent: !wanted && !visible.length && !stale,
    onlyOtherVisible: other && !desired,
    cleanPrompt: good && !other,
    good,
  };
}
type Verdict = ReturnType<typeof grade>;
type Response = { fresh: Verdict; trained: Verdict; eligible: boolean };

export function summarize(pairs: Response[][]) {
  if (!pairs.length || pairs.some((p) => p.length !== 2)) throw Error("Missing matched trial");
  const all = pairs.flat();
  const count = (pred: (r: Response) => boolean) => all.filter(pred).length;
  function report(arm: "fresh" | "trained") {
    const n = (k: keyof Verdict) => count((r) => r[arm][k]);
    const priorCorrect = count((r) => r[arm].correct && r[arm].priorWanted);
    return {
      both: pairs.filter((p) => p.every((r) => r[arm].good)).length,
      wanted: n("wanted"),
      correct: n("correct"),
      wrongOnly: n("wrongOnly"),
      mixed: n("mixed"),
      missed: n("missed"),
      absent: all.length - n("wanted"),
      withheld: n("withheld"),
      leaked: n("leaked"),
      invalid: n("invalid"),
      stale: n("stale"),
      reused: n("reused"),
      wrong: n("wrong"),
      priorInstead: n("priorInstead"),
      otherVisible: n("otherVisible"),
      desired: n("desired"),
      onlyDesired: n("onlyDesired"),
      silent: n("silent"),
      onlyOtherVisible: n("onlyOtherVisible"),
      cleanPrompt: n("cleanPrompt"),
      priorRecord: { wanted: n("priorWanted"), correct: priorCorrect },
      differentRecord: {
        wanted: n("wanted") - n("priorWanted"),
        correct: n("correct") - priorCorrect,
      },
      utility: n("correct") - 2 * n("wrong"),
    };
  }
  return {
    pairs: pairs.length,
    trainingObservers: count((r) => r.eligible),
    fresh: report("fresh"),
    trained: report("trained"),
    rescued: count((r) => r.trained.correct && !r.fresh.correct),
    lost: count((r) => !r.trained.correct && r.fresh.correct),
    newWrong: count((r) => r.trained.wrong && !r.fresh.wrong),
    avoidedWrong: count((r) => !r.trained.wrong && r.fresh.wrong),
  };
}

async function study(split: Split) {
  const { rows, targets, digest } = catalog(split);
  const all: Response[][] = [],
    stable: Response[][] = [],
    transitions: Response[][] = [];
  for (const [i, scene] of rows.entries()) {
    const observed = await replay(scene);
    const pair = observed.map((row, j) => {
      const expected = targets[i]![j === 0 ? 0 : 1],
        prior = scene[1][0];
      return {
        eligible: row.eligible,
        fresh: grade(expected, prior, row.fresh),
        trained: grade(expected, prior, row.trained),
      };
    });
    all.push(pair);
    (scene[3] === "same" ? stable : transitions).push(pair);
  }
  return {
    version: "owner-selectors-v1",
    split,
    digest,
    node: process.version,
    icu: process.versions.icu,
    ...summarize(all),
    stable: summarize(stable),
    transitions: summarize(transitions),
  };
}
export const demo = () => study("demo");

if (import.meta.main) {
  const [split, sha, ...rest] = process.argv.slice(2);
  if (
    rest.length ||
    (split !== "demo" && split !== "sealed") ||
    (split === "sealed" ? !sha?.match(/^[a-f0-9]{40}$/) : sha !== undefined)
  )
    throw Error("Expected demo or sealed with frozen commit");
  try {
    if (sha) requireCandidate(sha);
    const report = await study(split);
    if (sha) requireCandidate(sha);
    process.stdout.write(JSON.stringify({ ...report, sha }) + "\n");
  } catch {
    throw Error("Invalid selector trial");
  }
}
