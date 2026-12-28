// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Telling a picture that shows what a query names from the nearest of many
 * that do not.
 *
 * Some picture is always nearest, and "invoice from the plumber" would put a
 * photo of a wall into its results. Raw similarity cannot separate the two:
 * its range differs from model to model, and some pictures sit close to any
 * words at all.
 *
 * So a picture is scored by how much closer it is to the query than to a set
 * of ordinary searches that describe no picture, and it matches when that is
 * more than those searches themselves reach, but for one comparison in a
 * thousand. Similarity is linear in the query's vector, so "closer than to the
 * average ordinary search" is one comparison with the difference of two
 * vectors. The bar follows the model: some give an unrelated picture a far
 * higher score now and then than others do. It does not depend on how many
 * pictures there are.
 */

/** Searches people make that no picture answers. Their average is the zero of the scale. */
export const REFERENCE_QUERIES: readonly string[] = [
  "invoice from the plumber march",
  "reset my password",
  "how do I renew my passport",
  "lease agreement deposit clause",
  "tax return deadline",
  "what did they say about the contract",
  "recipe conversion cups to grams",
  "flight refund policy",
  "birthday party guest list",
  "salary negotiation email",
  "unsubscribe newsletter",
  "heart rate last week",
  "book club next pick",
  "project deadline moved to friday",
  "mortgage interest rate",
];

/** The share of the ordinary searches' own scores that stays under the bar. */
const UNDER_THE_BAR = 0.999;
/** Fewer scores than this say nothing about one in a thousand. */
const ENOUGH_SCORES = 1000;
/**
 * The bar in units of how much the ordinary searches' scores vary: never
 * lower than the first, which is also the bar of a small library, and never
 * higher than the second, so that a library of the very invoices and
 * timetables those searches ask for does not put it out of reach.
 */
const LOWEST_BAR = 3;
const HIGHEST_BAR = 5;

/**
 * What a picture must score to match, from the ordinary searches' own scores;
 * 0 when they do not vary.
 *
 * On 2,700 public photos, against a fixed bar of 3 this cuts the unrelated
 * photos of an ordinary search from 19 to between 2 and 4 with
 * Qwen3-VL-Embedding, which finds the right photo as often. SigLIP2 loses it
 * from the first ten in one search of 200, and CLIP keeps its bar.
 */
export function matchBar(scores: Float32Array): number {
  if (scores.length === 0) return 0;
  let sum = 0;
  for (const score of scores) sum += score * score;
  const unit = Math.sqrt(sum / scores.length);
  if (scores.length < ENOUGH_SCORES) return LOWEST_BAR * unit;
  const reached = scores.toSorted()[Math.ceil(scores.length * UNDER_THE_BAR) - 1]!;
  return Math.min(HIGHEST_BAR * unit, Math.max(LOWEST_BAR * unit, reached));
}

/** At this many times the bar a match weighs as much as a text match of the same rank. */
const FULL_STRENGTH = 5 / 3;
const LEAST_STRENGTH = 0.2;

/**
 * How much a match counts beside text results, from {@link LEAST_STRENGTH} to
 * 1. A doubtful one then sits below the good text results instead of beside
 * the best, and still shows when the text found little.
 */
export function matchStrength(score: number, bar: number): number {
  const position = (score / bar - 1) / (FULL_STRENGTH - 1);
  return LEAST_STRENGTH + (1 - LEAST_STRENGTH) * Math.min(1, Math.max(0, position));
}

/** The element-wise mean of `vectors`. */
export function meanVector(vectors: readonly Float32Array[]): Float32Array {
  const mean = new Float32Array(vectors[0]?.length ?? 0);
  for (const vector of vectors) {
    for (let i = 0; i < mean.length; i++) mean[i]! += vector[i]! / vectors.length;
  }
  return mean;
}

export function difference(a: Float32Array, b: Float32Array): Float32Array {
  return a.map((value, i) => value - b[i]!);
}

/** The slots scoring at least `bar`, best first, at most `limit`. */
export function matchingSlots(
  scores: Float32Array,
  bar: number,
  limit: number,
): Array<{ slot: number; score: number }> {
  const matches: Array<{ slot: number; score: number }> = [];
  scores.forEach((score, slot) => {
    if (score >= bar) matches.push({ slot, score });
  });
  return matches.sort((a, b) => b.score - a.score || a.slot - b.slot).slice(0, limit);
}
