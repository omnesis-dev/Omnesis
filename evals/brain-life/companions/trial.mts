// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { parseArgs } from "node:util";
import { bank, controls, type Episode, type Change } from "./histories.mjs";
import { fixture, type Engine } from "./fixture.mjs";

type Answer = Awaited<ReturnType<ReturnType<typeof fixture>["answer"]>>;
const score = () => ({
  first: 0,
  both: 0,
  calls: 0,
  firstReads: 0,
  firstCharacters: 0,
  reads: 0,
  searches: 0,
  characters: 0,
});
function add(target: ReturnType<typeof score>, answer: Answer) {
  for (const key of Object.keys(target) as (keyof typeof target)[]) target[key] += answer[key];
}

export function difference(baseline: readonly string[], test: readonly string[], second: string) {
  return {
    changed: Number(baseline.length !== test.length || test.some((id, i) => id !== baseline[i])),
    newlySelected: Number(!baseline.includes(second) && test.includes(second)),
  };
}

export async function evaluate(cases: Episode[], engine: Engine, change: Change, packed = false) {
  if (cases.length < 2) throw Error("Need an independent rotation");
  const room = (i: number) =>
    fixture(
      cases[i]!,
      engine,
      packed ? [1, 2, 3].slice(0, cases.length - 1).map((j) => cases[(i + j) % cases.length]!) : [],
    );
  const warm = room(cases.length - 1);
  try {
    await warm.teach(change);
    if (change === "competing") await warm.compete();
    await warm.advance(change);
  } finally {
    warm.close();
  }
  let rotated = warm.cache;
  const off = score(),
    unrelated = score(),
    matched = score();
  let repeated: number | undefined;
  let earned = 0,
    rivals = 0,
    changed = 0,
    newlySelected = 0,
    rotatedChanges = 0,
    removed = 0,
    gains = 0,
    losses = 0;
  for (let i = 0; i < cases.length; i++) {
    const history = room(i);
    try {
      const taught = await history.teach(change);
      earned += Number(taught);
      if (change === "competing" && taught) rivals += Number(await history.compete());
      const direct = await history.advance(change);
      if (direct !== undefined) repeated = (repeated ?? 0) + Number(direct);
      const cold = await history.answer();
      const shuffled = await history.answer(rotated);
      const active = await history.answer(history.cache);
      rotated = history.cache;
      add(off, cold);
      add(unrelated, shuffled);
      add(matched, active);
      const diff = difference(cold.ids, active.ids, history.peer);
      changed += diff.changed;
      newlySelected += diff.newlySelected;
      rotatedChanges += difference(cold.ids, shuffled.ids, history.peer).changed;
      gains += Number(!cold.first && active.first);
      losses += Number(cold.first && !active.first);
      removed += Number(change === "withdrawal" && active.ids.includes(history.peer));
    } finally {
      history.close();
    }
  }
  const controlsOnly = {
    engine,
    packed,
    change,
    earned,
    ...(change === "competing" ? { rivals } : {}),
    ...(repeated === undefined ? {} : { repeated }),
    changed,
    newlySelected,
    rotatedChanges,
    removed,
  };
  // Prior witnesses need not answer an altered question. Score movement,
  // not relevance to the original question, in every drift condition.
  if (
    !["independent", "ambient", "separate", "guided", "repeat", "repeat-arrival"].includes(change)
  )
    return controlsOnly;
  return { ...controlsOnly, gains, losses, off, unrelated, matched };
}
export async function run(sweep = false) {
  const cases = bank();
  const runs = [];
  for (const engine of ["memory", "fts5"] as const) {
    runs.push(await evaluate(cases, engine, "independent"));
    if (sweep) {
      runs.push(await evaluate(cases, engine, "independent", true));
      for (const change of controls)
        if (change !== "independent") runs.push(await evaluate(cases, engine, change));
    }
  }
  return {
    histories: cases.length,
    records: cases.reduce((sum, e) => sum + e.records.length, 0),
    languages: new Set(cases.map((x) => x.language)).size,
    runs,
  };
}
if (import.meta.main) {
  const { values } = parseArgs({ options: { sweep: { type: "boolean" } } });
  process.stdout.write(JSON.stringify(await run(values.sweep), null, 2) + "\n");
}
