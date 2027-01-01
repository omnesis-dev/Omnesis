// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Change in the count of successful responses. Keep both histories of a
 * question together. Enumerating the sum distribution by convolution gives
 * the paired percentile bootstrap without randomness or a choice of seed.
 * This measures sensitivity to the stories, not to another model run. */
export function pairedGain(
  pairs: readonly (readonly [number, number])[],
  before: readonly boolean[],
  after: readonly boolean[],
) {
  if (!pairs.length) return null;
  const mass = new Map<number, number>();
  let gained = 0,
    lost = 0,
    swapped = 0,
    net = 0;
  for (const [a, b] of pairs) {
    const change = (i: number) => Number(after[i]) - Number(before[i]);
    const left = change(a),
      right = change(b),
      shift = left + right;
    if (!Number.isFinite(shift)) throw Error("Missing paired outcome");
    if (shift > 0) gained++;
    else if (shift < 0) lost++;
    else if (left) swapped++;
    net += shift;
    mass.set(shift, (mass.get(shift) ?? 0) + 1);
  }
  let distribution = new Map([[0, 1]]);
  for (let i = 0; i < pairs.length; i++) {
    const next = new Map<number, number>();
    for (const [total, probability] of distribution)
      for (const [shift, n] of mass)
        next.set(total + shift, (next.get(total + shift) ?? 0) + (probability * n) / pairs.length);
    distribution = next;
  }
  const outcomes = [...distribution.keys()].sort((a, b) => a - b);
  function quantile(p: number) {
    let sum = 0;
    return outcomes.find((n) => (sum += distribution.get(n)!) >= p) ?? outcomes.at(-1)!;
  }
  return {
    gained,
    lost,
    swapped,
    total: pairs.length,
    net,
    range95: [quantile(0.025), quantile(0.975)],
  };
}
