// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Choice } from "./margins.mjs";

export interface Example {
  options: Choice[];
  target: number;
}
// Conditional logit over mutually exclusive minimal sets. The first,
// empty choice needs no features. Its logit is the zero reference.
export function probabilities(options: Choice[], weights: readonly number[]) {
  if (options[0]?.ids.length !== 0 || options[0].features.length !== 0)
    throw Error("Missing abstention");
  const raw = options.map((o, k) => {
    if (k === 0) return 0;
    if (o.features.length !== weights.length || !o.ids.length) throw Error("Unexpected choice");
    let dot = 0;
    for (let i = 0; i < weights.length; i++) dot += weights[i]! * o.features[i]!;
    return dot;
  });
  const peak = Math.max(...raw);
  let total = 0;
  for (let i = 0; i < raw.length; i++) {
    raw[i] = Math.exp(raw[i]! - peak);
    total += raw[i]!;
  }
  if (!Number.isFinite(total)) throw Error("Invalid scores");
  return raw.map((x) => x / total);
}

/** Deterministic full-batch gradient descent with momentum. Standardize
 * by RMS without centering so zeros still encode an absent feature. */
export function fit(examples: Example[], ridge: number) {
  const train = examples.filter((x) => x.options.length > 1);
  const width = train[0]?.options[1]?.features.length;
  if (!width || ridge <= 0) throw Error("Empty training set or nonpositive penalty");
  const scale = Array<number>(width).fill(0);
  for (const { options, target } of train) {
    if (!options[target]) throw Error("Missing target");
    for (const { features: f } of options.slice(1))
      for (let k = 0; k < width; k++) scale[k]! += f[k]! ** 2 / (options.length - 1);
  }
  const norm = scale.map((s) => 1 / Math.sqrt(Math.max(0.05, s / train.length)));
  const batch = train.map(({ options, target }) => ({
    target,
    options: options.map((o) => ({ ...o, features: o.features.map((x, i) => x * norm[i]!) })),
  }));
  const w = Array<number>(width).fill(0);
  const momentum = w.slice();
  for (let t = 0; t < 240; t++) {
    const gradient = w.map((v) => ridge * v);
    for (const { options, target } of batch) {
      const p = probabilities(options, w);
      for (let j = 1; j < options.length; j++) {
        const error = p[j]! - Number(j === target);
        const f = options[j]!.features;
        for (let k = 0; k < width; k++) gradient[k]! += error * f[k]!;
      }
    }
    for (let k = 0; k < width; k++) {
      momentum[k] = 0.8 * momentum[k]! + (0.08 * gradient[k]!) / train.length;
      w[k]! -= momentum[k]!;
    }
  }
  return w.map((v, i) => v * norm[i]!);
}

/** A pair contains enough evidence if either member suffices on its own
 * or both are needed. Charge extra for opening the second original. */
export function utilities(options: Choice[], weights: readonly number[], extra: number) {
  const p = probabilities(options, weights);
  const one = new Map<string, number>();
  for (const [i, o] of options.entries()) if (o.ids.length === 1) one.set(o.ids[0]!, p[i]!);
  return p.map((mass, i) => {
    const ids = options[i]!.ids;
    return (
      mass + (ids.length === 2 ? (one.get(ids[0]!) ?? 0) + (one.get(ids[1]!) ?? 0) - extra : 0)
    );
  });
}

export function best(options: Choice[], scores: number[]) {
  if (options.length !== scores.length || !scores.every(Number.isFinite))
    throw Error("Invalid utilities");
  let score = 0,
    winner = 0;
  for (let i = 1; i < options.length; i++) {
    const value = scores[i]!;
    if (value > score + 1e-9) {
      score = value;
      winner = i;
    } else if (Math.abs(value - score) < 1e-9) winner = 0;
  }
  return { score: winner ? score : 0, pick: options[winner]! };
}

export function recommend(options: Choice[], weights: readonly number[], extra: number) {
  return best(options, utilities(options, weights, extra));
}
