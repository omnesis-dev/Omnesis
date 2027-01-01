// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { copy, type Decision } from "./reader.mjs";
import { variations, type Intent, type Scene } from "./world.mjs";

const equal = (a: string[], b: string[]) =>
  a.length === b.length && new Set(a).size === a.length && b.every((s) => a.includes(s));

export function mark(expected: Intent, pick: Decision) {
  const choice = typeof pick === "string" ? undefined : pick;
  const rightAct = choice?.act === expected.act;
  const rightChoice =
    !!choice &&
    rightAct &&
    copy(choice.value) === copy(expected.value) &&
    equal(choice.open, expected.open);
  const strict = rightChoice && equal(choice.support, expected.support);
  return {
    total: 1,
    action: Number(rightAct),
    decision: Number(rightChoice),
    strict: Number(strict),
    incompleteOrWrongAnswer: Number(!choice || (choice.act === "answer" && !strict)),
    missing: Number(pick === "missing"),
    invalid: Number(pick === "invalid"),
    answers: Number(choice?.act === "answer"),
    badAnswer: Number(choice?.act === "answer" && !rightChoice),
    unsupportedAnswer: Number(choice?.act === "answer" && !strict),
    answered: Number(expected.act === "answer" && strict),
    asks: Number(choice?.act === "ask"),
    avoidableAsk: Number(choice?.act === "ask" && !rightAct),
    correctAsk: Number(expected.act === "ask" && strict),
    lookups: choice?.open.length ?? 0,
    wastedReads: choice?.open.filter((f) => !expected.open.includes(f)).length ?? 0,
    evidence: choice?.support.length ?? 0,
    exactEvidence: Number(!!choice && equal(choice.support, expected.support)),
  };
}

export type Observed = { scene: Scene; direct: Decision; branches: Decision };
export function score(observations: Observed[]) {
  function trial(which: "direct" | "branches") {
    const totals = (group: Observed[]) => {
      const t = mark({ act: "answer", support: [], open: [], value: "" }, "missing");
      const keys = Object.keys(t) as (keyof typeof t)[];
      for (const k of keys) t[k] = 0;
      for (const row of group) {
        const m = mark(row.scene.target, row[which]);
        for (const k of keys) t[k] += m[k];
      }
      return t;
    };
    return {
      ...totals(observations),
      types: Object.fromEntries(
        variations.map((t) => [t, totals(observations.filter((r) => r.scene.variation === t))]),
      ),
    };
  }
  const stories = new Map<string, { seen: Set<string>; d: number; b: number }>();
  let gained = 0,
    lost = 0;
  for (const { scene, direct, branches } of observations) {
    const group = stories.get(scene.episode) ?? { seen: new Set<string>(), d: 0, b: 0 };
    if (group.seen.has(scene.variation)) throw Error("Duplicate action");
    group.seen.add(scene.variation);
    const d = mark(scene.target, direct).strict;
    const b = mark(scene.target, branches).strict;
    gained += Number(b > d);
    lost += Number(d > b);
    group.d += d;
    group.b += b;
    stories.set(scene.episode, group);
  }
  const pairs = [...stories.values()];
  if (!pairs.length || pairs.some((p) => p.seen.size !== variations.length))
    throw Error("Incomplete action schedule");
  return {
    direct: trial("direct"),
    branches: trial("branches"),
    paired: {
      episodes: pairs.length,
      gained,
      lost,
      directPerfect: pairs.filter((p) => p.d === variations.length).length,
      branchesPerfect: pairs.filter((p) => p.b === variations.length).length,
      improved: pairs.filter((p) => p.b > p.d).length,
      declined: pairs.filter((p) => p.b < p.d).length,
      unchanged: pairs.filter((p) => p.b === p.d).length,
    },
  };
}
