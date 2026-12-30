// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Utility } from "./omission-choice.mjs";
import { scenes, type Scene } from "./omission-replay.mjs";

type Entry = Scene["original"];
function decide(model: Utility, { features, costs, original }: Scene) {
  const select = (keep: (v: Scene["features"][number]) => boolean) =>
    costs[features.reduce((mask, v) => (keep(v) ? mask | v.bits : mask), 0)]!;
  // A tiny retained update may save the directory header. If omitting
  // rows doesn't save bytes, use all of them. No grade enters this choice.
  const save = (e: Entry) => (e.bytes >= original.bytes ? original : e);
  const compact = select((v) => v.locked || v.rank === 0);
  const learned = select((v) => v.locked || v.rank === 0 || model.keep(v.x));
  const adaptive = select((v) => v.locked || model.keep(v.x));
  const best = costs
    .filter((e) => e.hits === original.hits && e.hints === original.hints)
    .sort((a, b) => a.bytes - b.bytes || b.rows - a.rows || a.mask - b.mask)[0]!;
  const safe = costs
    .filter(
      (e) =>
        e.hits === original.hits &&
        e.hints === original.hints &&
        (e.mask & compact.mask) === compact.mask,
    )
    .sort((a, b) => a.bytes - b.bytes || b.rows - a.rows || a.mask - b.mask)[0]!;
  return {
    original,
    prefix: select((v) => v.rank < 2),
    protected: save(compact),
    adaptive: save(adaptive),
    learned: save(learned),
    protectedOracle: safe,
    oracle: best,
  };
}

type Outcome = ReturnType<typeof decide>;

export function online(history: Scene[], model: Utility, train: boolean) {
  const out: Outcome[] = [];
  let at = -Infinity;
  const pending: Scene[] = [];
  for (const scene of history) {
    if (train && at > scene.now) throw Error("History reversed");
    if (train && scene.now !== at && pending.length) model.fit(pending.splice(0));
    at = scene.now;
    out.push(decide(model, scene));
    if (train) pending.push(scene);
  }
  if (pending.length) model.fit(pending);
  return out;
}

function summary(rows: Outcome[]) {
  const variants = [
    "original",
    "prefix",
    "protected",
    "adaptive",
    "learned",
    "protectedOracle",
    "oracle",
  ] as const;
  return variants.map((name) => {
    const sum = (fn: (e: Entry, f: Entry) => number | boolean) =>
      rows.reduce((n, r) => n + Number(fn(r[name], r.original)), 0);
    const tail = rows.map((r) => r[name].bytes).sort((a, b) => a - b);
    return {
      name,
      n: rows.length,
      subsets: sum((_, f) => f.mask + 1),
      wanted: sum((e) => e.wanted),
      hits: sum((e) => e.hits),
      complete: sum((e) => e.hits === e.wanted && e.wanted > 0),
      lostViews: sum((e, f) => e.hits < f.hits),
      lostParts: sum((e, f) => f.hits - e.hits),
      rows: sum((e) => e.rows),
      hints: sum((e) => e.hints),
      bytes: sum((e) => e.bytes),
      root: sum((e) => e.root),
      highlight: sum((e) => e.extra),
      p95: tail[Math.ceil(0.95 * tail.length) - 1],
      directoryGrowth: sum((e, f) => e.directory > f.directory),
      restoredBytes: sum((e, f) => e.directory - f.directory),
    };
  });
}

export function omissions() {
  const sample = scenes();
  const model = new Utility();
  return {
    early: summary(online(sample.early, model, true)),
    late: summary(online(sample.late, model, false)),
    blankLate: summary(online(sample.blankLate, model, false)),
    directLate: summary(online(sample.directLate, model, false)),
    blank: summary(online(sample.blank, model, false)),
    direct: summary(online(sample.direct, model, false)),
  };
}
if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("No options in offline replay");
  process.stdout.write(JSON.stringify(omissions()) + "\n");
}
