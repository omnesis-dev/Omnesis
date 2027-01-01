// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { best, utilities } from "./fit.mjs";
import { choices, type Choice, type Input } from "./margins.mjs";
import { pack, similarity } from "./contrast.mjs";

export function wording({ title, question }: Input) {
  return (
    (title ? question.replaceAll(title, " ") : question).replace(/\s+/gu, " ").trim() || question
  );
}

export function quantize(docs: Map<string, Float32Array>) {
  return new Map(
    [...docs].map(([id, vector]) => {
      const v = pack([vector]);
      if (!v) throw Error("Empty direction");
      return [id, v] as const;
    }),
  );
}

function correlation(a: Int8Array, b: Int8Array) {
  if (!a.length || a.length !== b.length) throw Error("Mismatched originals");
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    aa += x * x;
    bb += y * y;
    dot += x * y;
  }
  if (!aa || !bb) throw Error("Empty original");
  return dot / Math.sqrt(aa * bb);
}

// x and y are cosines with the question. r is the originals' cosine.
// The unconstrained projection is on the positive cone only with
// nonnegative coefficients. On its boundary, either original can suffice.
export function projection(x: number, y: number, r: number) {
  if (![x, y, r].every(Number.isFinite)) throw Error("Invalid angles");
  const single = Math.max(0, x, y);
  const det = 1 - r * r;
  if (det <= 1e-8 || x <= r * y || y <= r * x) return single;
  // Use the same order after swapping the two members.
  const hi = Math.max(x, y),
    lo = Math.min(x, y);
  return Math.min(1, Math.sqrt(hi * hi + (lo - r * hi) ** 2 / det));
}

export function enrich(
  input: Input,
  docs: ReadonlyMap<string, Int8Array>,
  queries: ReadonlyMap<string, Float32Array>,
  residual: boolean,
): Choice[] {
  const options = choices(input);
  if (options.length === 1) return options;
  const q = queries.get(wording(input));
  if (!q) throw Error("Missing question");
  const ids = [...new Set(input.candidates.map((c) => c.doc))];
  const sims = new Map(
    ids.map((id) => {
      const doc = docs.get(id);
      if (!doc) throw Error("Missing original");
      return [id, similarity(q, doc)] as const;
    }),
  );
  const avg = [...sims.values()].sort((a, b) => a - b).reduce((a, b) => a + b, 0) / sims.size;
  return options.map((o) => {
    const [a, b] = o.ids;
    if (!a) return o;
    const x = sims.get(a)!,
      y = b ? sims.get(b)! : x;
    const hi = Math.max(x, y),
      lo = Math.min(x, y);
    const outside = ids.filter((id) => id !== a && id !== b).map((id) => sims.get(id)!);
    const fields = [lo, hi, lo - avg, hi - avg, hi - (outside.length ? Math.max(...outside) : 0)];
    const features = o.features.concat(
      fields,
      fields.map((v) => (b ? v : 0)),
    );
    if (residual) {
      const r = b ? correlation(docs.get(a)!, docs.get(b)!) : 0;
      const span = b ? projection(x, y, r) : Math.max(0, x);
      features.push(span, span - Math.max(0, hi), r);
    }
    return { ...o, features };
  });
}

/** Estimate the same option in each fold before choosing. Taking the
 * runner-up prediction of seven winners would compare different sets. */
export function robustChoice(options: Choice[], weights: number[][], extra: number) {
  if (weights.length !== 7) throw Error("Expected seven fits");
  const votes = weights.map((w) => utilities(options, w, extra));
  return best(
    options,
    options.map((_, i) => votes.map((v) => v[i]!).sort((a, b) => a - b)[1]!),
  );
}
