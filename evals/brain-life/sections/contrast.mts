// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fit, probabilities, type Example } from "./fit.mjs";

// Each experimental index uses only one packed vector per original.
// Similarities include the effect of quantization in every comparison.
export function pack(vectors: Float32Array[], subtract: Float32Array[] = []) {
  const n = vectors[0]?.length;
  if (!n || [...vectors, ...subtract].some((v) => v.length !== n))
    throw Error("Misaligned vectors");
  const mean = (rows: Float32Array[], k: number) =>
    rows.reduce((s, r) => s + r[k]!, 0) / Math.max(1, rows.length);
  const diff = Array.from({ length: n }, (_, k) => mean(vectors, k) - mean(subtract, k));
  const peak = Math.max(...diff.map(Math.abs));
  if (!Number.isFinite(peak)) throw Error("Invalid vector");
  return peak < 1e-10 ? null : Int8Array.from(diff, (x) => Math.round(127 * (x / peak)));
}

export function similarity(unit: Float32Array, packed: Int8Array) {
  if (unit.length !== packed.length) throw Error("Misaligned lookup");
  let length = 0,
    dot = 0;
  for (let i = 0; i < unit.length; i++) {
    const b = packed[i]!;
    length += b * b;
    dot += unit[i]! * b;
  }
  if (!length || !Number.isFinite(dot)) throw Error("Invalid lookup");
  return dot / Math.sqrt(length);
}

export type Trial = { features: number[]; complete: boolean };
export function calibrate(rows: Trial[]) {
  if (!rows.length) throw Error("Empty calibration");
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const stats = rows[0]!.features.map((_, i) => {
    const xs = rows.map((r) => r.features[i]!);
    const center = avg(xs);
    return { center, sd: Math.sqrt(avg(xs.map((x) => (x - center) ** 2))) };
  });
  const binary = (features: number[]) => {
    if (features.length !== stats.length || features.some((x) => !Number.isFinite(x)))
      throw Error("Invalid calibration inputs");
    const scaled = features.map((x, i) => {
      const { center, sd } = stats[i]!;
      return sd < 1e-9 ? 0 : (x - center) / sd;
    });
    return [
      { features: [], ids: [], bytes: 0 },
      { features: [1, ...scaled], ids: ["open"], bytes: 0 },
    ];
  };
  const training: Example[] = rows.map((r) => ({
    options: binary(r.features),
    target: Number(r.complete),
  }));
  const coefficients = fit(training, 2);
  return (features: number[]) => probabilities(binary(features), coefficients)[1]!;
}

// Only questions the first-stage selector actually proposes are scored.
export function discrimination(rows: Array<{ score: number; complete: boolean }>) {
  const good = rows.filter((r) => r.complete),
    bad = rows.filter((r) => !r.complete);
  let concordance = 0;
  for (const pos of good)
    for (const neg of bad)
      concordance += pos.score === neg.score ? 0.5 : Number(pos.score > neg.score);
  return {
    positive: good.length,
    negative: bad.length,
    auc: good.length && bad.length ? concordance / (good.length * bad.length) : null,
    brier: rows.length
      ? rows.reduce((s, r) => s + (r.score - Number(r.complete)) ** 2, 0) / rows.length
      : null,
  };
}
