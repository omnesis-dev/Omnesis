// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fit, probabilities } from "./fit.mjs";

// No identifiers, topic/group labels, positions in a book, clocks or
// answer spans. Score independently from the expected set of originals.
export interface Item {
  title: string;
  content: string;
}
const terms = (s: string) =>
  new Set(
    (
      s
        .normalize("NFKD")
        .toLowerCase()
        .replace(/\p{M}/gu, "")
        .match(/[\p{L}\p{N}]+/gu) ?? []
    ).filter((w) => w.length >= 3 || /\p{N}/u.test(w)),
  );
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const ratio = (n: number, d: number) => n / Math.max(d, 1);
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t));

export function describe(question: string, items: Item[]) {
  const ask = terms(question);
  const docs = items.map((r) => terms(r.title + " " + r.content));
  const frequencies = new Map<string, number>();
  for (const words of docs)
    for (const word of words) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  const weight = (word: string) => Math.log(1 + docs.length / (frequencies.get(word) ?? 1));
  const cues = docs.map((doc) => overlap(ask, doc));
  const matches = cues.map((v) => sum(v.map(weight)));
  const earlier = new Set<string>();
  return docs.map((words, i) => {
    const hit = cues[i]!;
    const names = terms(items[i]!.title);
    const newCues = hit.filter((w) => !earlier.has(w));
    for (const w of hit) earlier.add(w);
    const related = docs.map((other, j) => {
      if (j === i) return 0;
      // A second document can share a telling clue with the first
      // without repeating the owner's question at all.
      const shared = overlap(words, other).filter((w) => !ask.has(w));
      return sum(shared.map(weight)) / Math.sqrt(1 + Math.min(other.size, words.size));
    });
    const mass = matches[i]!;
    return [
      1,
      i,
      1 / (i + 1),
      Number(i < 2),
      hit.length,
      ratio(hit.length, ask.size),
      mass,
      ratio(mass, Math.max(...matches)),
      Math.max(...matches) - mass,
      newCues.length,
      sum(newCues.map(weight)),
      hit.filter((w) => frequencies.get(w) === 1).length,
      overlap(names, ask).length,
      ratio(overlap(names, ask).length, names.size),
      Math.max(0, ...related),
      Math.max(0, ...related.slice(0, 2)),
      Math.max(
        0,
        ...docs.map((doc, j) => (i === j ? 0 : ratio(overlap(names, doc).length, names.size))),
      ),
    ];
  });
}

export type Labeled = { values: number[][]; needed: boolean[]; group: string };

const binary = (features: number[]) => [
  { ids: [], bytes: 0, features: [] },
  { ids: ["retain"], bytes: 0, features },
];
export function learn(rows: Labeled[]) {
  const examples = rows.flatMap(({ values, needed }) => {
    if (values.length !== needed.length) throw Error("Misaligned record labels");
    return values.map((v, i) => ({ options: binary(v), target: Number(needed[i]) }));
  });
  const weights = fit(examples, 2);
  return (values: number[][]) => values.map((v) => probabilities(binary(v), weights)[1]!);
}

// A required record ranked first or second is always safe. Each group
// contributes one minimum, even when it has many questions or no risk.
export function cutoff(rows: Labeled[], score: ReturnType<typeof learn>, risk = 0.05) {
  if (!rows.length || !(risk > 0 && risk < 1)) throw Error("Invalid calibration");
  const low = new Map<string, number>();
  for (const { values, needed, group } of rows) {
    const scores = score(values);
    if (
      scores.length !== needed.length ||
      scores.some((x) => !Number.isFinite(x) || x < 0 || x > 1)
    )
      throw Error("Invalid calibration scores");
    const uncertain = scores.filter((_, i) => i >= 2 && needed[i]);
    low.set(group, Math.min(low.get(group) ?? 1, ...uncertain));
  }
  const order = Math.floor((low.size + 1) * risk);
  const minima = [...low.values()].sort((a, b) => a - b);
  return { groups: low.size, order, threshold: order ? minima[order - 1]! : 0 };
}

export const arms = ["full", "two", "three", "four", "prefix", "select"] as const;
export type Arm = (typeof arms)[number];
export function keep(scores: number[], threshold: number, arm: Arm) {
  if (
    !(threshold >= 0 && threshold <= 1) ||
    scores.some((v) => !Number.isFinite(v) || v < 0 || v > 1)
  )
    throw Error("Invalid retention scores");
  const last = scores.findLastIndex((v) => v >= threshold);
  return scores.map((value, i) => {
    if (arm === "select") return i < 2 || value >= threshold;
    if (arm === "prefix") return i < 2 || i <= last;
    return i < { full: Infinity, two: 2, three: 3, four: 4 }[arm];
  });
}
