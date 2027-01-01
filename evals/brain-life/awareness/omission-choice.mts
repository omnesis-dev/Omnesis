// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Offline allocation experiment. Permutations share their subset
 * scores. For k earlier rows out of n-1, each preceding set has weight
 * 1 / (n choose 1) / ((n-1) choose k). */
import { z } from "zod";
import { common, words } from "@omnesis/gateway/src/brain/knowledge/orientation-openings.js";
import { BRIEF_HEADER } from "@omnesis/gateway/src/brain/knowledge/orientation-briefs.js";

const lines = z.array(z.array(z.string()).min(4)).max(3);
const block = z.strictObject({
  zone: z.string(),
  date: z.string(),
  Today: lines,
  "This week": lines,
  Timing: z.array(z.string()).min(1).max(2).optional(),
});
const count = (i: number) => {
  let n = 0;
  for (; i > 0; i >>= 1) n += i & 1;
  return n;
};
const factorial = [1, 1, 2, 6, 24, 120, 720];

export function credit(scores: readonly number[]) {
  const size = Math.log2(scores.length);
  if (!Number.isInteger(size) || size < 0 || size > 6 || !scores.every(Number.isFinite))
    throw Error("Expected all subsets of at most six highlights");
  return Array.from({ length: size }, (_, i) => {
    let sum = 0;
    const b = 1 << i;
    for (let prior = 0; prior < scores.length; prior++) {
      if (prior & b) continue;
      const k = count(prior);
      const delta = scores[prior | b]! - scores[prior]!;
      sum += (delta * factorial[k]! * factorial[size - 1 - k]!) / factorial[size]!;
    }
    return sum;
  });
}

// Compute indices in the retained list. Never let an old row number
// silently switch the referent of an overlap or a repeated wall time.
function relation(text: string, start: number, length: number) {
  if (
    !/^(Today|This week) (rows [123] & [123] overlap by [1-9]\d* min|row [123] starts [1-9]\d* min before row [123])$/u.test(
      text,
    )
  )
    throw Error("Unexpected timing phrase");
  const numbers = Array.from(text.matchAll(/(?:rows? |& )([123])\b/g));
  const ids = numbers.map((m) => Number(m[1]) - 1);
  if (ids.length !== 2 || ids[0] === ids[1] || ids.some((id) => id >= length))
    throw Error("Invalid timing endpoints");
  const bits = ids.reduce((mask, id) => mask | (1 << (id + start)), 0);
  return {
    bits,
    label(mask: number) {
      if ((bits & mask) !== bits) return [];
      return [
        text.replace(
          /(rows? |& )([123])\b/g,
          (_, lead: string, n: string) => lead + count((mask >> start) & ((1 << Number(n)) - 1)),
        ),
      ];
    },
  };
}

export function choices(extra: string, question: string) {
  if (extra && !extra.startsWith(BRIEF_HEADER)) throw Error("Unknown briefing");
  const wire: z.infer<typeof block> = extra
    ? block.parse(JSON.parse(extra.slice(BRIEF_HEADER.length)))
    : { zone: "", date: "", Today: [], "This week": [] };
  const cut = wire.Today.length;
  const all = [...wire.Today, ...wire["This week"]];
  const full = (1 << all.length) - 1;
  const timing = (wire.Timing ?? []).map((t) =>
    t.startsWith("Today ") ? relation(t, 0, cut) : relation(t, cut, all.length - cut),
  );
  const query = words(question);
  const terms = all.map((line) => words(line[2]! + " " + line[1]!));
  const features = all.map((line, i) => {
    const day = i < cut;
    const rank = day ? i : i - cut;
    const task = line.slice(3).some((ref) => ref.startsWith("loop:"));
    const wiki = line.slice(3).some((ref) => ref.startsWith("wiki:"));
    const links = line.slice(3);
    const paired = timing.some((t) => t.bits & (1 << i));
    const linked = all.some(
      (other, j) => i !== j && other.slice(3).some((ref) => links.includes(ref)),
    );
    const matches = common(terms[i]!, query);
    const width = Buffer.byteLength(JSON.stringify(line)) / 256;
    const peer = terms.some((t, j) => i !== j && common(t, terms[i]!) >= 2);
    return {
      bits: 1 << i,
      rank,
      locked: task || paired || linked || peer || links.length > 2 || matches > 0,
      x: [
        1,
        day,
        rank === 0,
        rank === 1,
        task,
        wiki,
        paired,
        linked,
        peer,
        width,
        query.size > 0,
        matches > 0,
        matches > 1,
      ].map(Number),
    };
  });
  const render = (mask: number) => {
    if (!Number.isInteger(mask) || mask < 0 || mask > full) throw Error("Invalid subset");
    const today = wire.Today.filter((_, i) => mask & (1 << i));
    const week = wire["This week"].filter((_, i) => mask & (1 << (i + cut)));
    const hints = timing.flatMap((t) => t.label(mask));
    const text = mask
      ? BRIEF_HEADER +
        JSON.stringify({
          zone: wire.zone,
          date: wire.date,
          Today: today,
          "This week": week,
          ...(hints.length ? { Timing: hints } : {}),
        })
      : "";
    return { text, rows: [...today, ...week], hints: hints.length };
  };
  if (render(full).text !== extra) throw Error("Lossy allocation");
  return { features, full, render, cut };
}

// Estimate fractional credit with ridge regression. All dimensions
// are public structural cues. Keep only sufficient statistics.
export class Utility {
  private gram: number[][] = [];
  private target: number[] = [];
  private weights: number[] = [];
  private rows = 0;
  fit(history: { features: ReturnType<typeof choices>["features"]; shares: number[] }[]) {
    for (const { features, shares } of history) {
      if (shares.length !== features.length) throw Error("Missing credit");
      for (const [row, { x }] of features.entries()) {
        if (!this.rows) {
          this.gram = x.map((_, i) => x.map((_, j) => Number(i === j)));
          this.target = x.map(() => 0);
        }
        this.rows++;
        for (const [i, v] of x.entries()) {
          this.target[i] = this.target[i]! + v * shares[row]!;
          const g = this.gram[i]!;
          for (const [j, w] of x.entries()) g[j] = g[j]! + v * w;
        }
      }
    }
    // I+X'X is positive definite, the diagonal is positive at each step.
    const m = this.gram.map((row, i) => [...row, this.target[i]!]);
    for (const [i, row] of m.entries()) {
      const d = row[i]!;
      if (!(d > 0)) throw Error("Singular fit");
      for (let j = i; j < row.length; j++) row[j] = row[j]! / d;
      for (const r of m) {
        if (r === row) continue;
        const a = r[i]!;
        for (let j = i; j < r.length; j++) r[j] = r[j]! - a * row[j]!;
      }
    }
    this.weights = m.map((row) => row.at(-1)!);
  }
  keep(x: number[]) {
    if (this.rows < 24) return true;
    if (x.length !== this.weights.length) throw Error("Changed model");
    return x.reduce((a, v, i) => a + v * this.weights[i]!, 0) >= 0.1;
  }
}
