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
 * of ordinary searches that describe no picture, in units of how much those
 * searches vary among themselves. Similarity is linear in the query's vector,
 * so "closer than to the average ordinary search" is one comparison with the
 * difference of two vectors, and the scale follows the model. The score does
 * not depend on how many pictures there are.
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

/**
 * The least a picture must score to be a match. On 3,000 public photos,
 * searches that describe no picture leave a median of one photo above it, and
 * ones that do ("red car", "birthday cake") leave dozens.
 */
export const MATCH_THRESHOLD = 3;

/** From this score a match weighs as much as a text match of the same rank. */
const FULL_STRENGTH = 5;
const LEAST_STRENGTH = 0.2;

/**
 * How much a match counts beside text results, from {@link LEAST_STRENGTH} to
 * 1. A doubtful one then sits below the good text results instead of beside
 * the best, and still shows when the text found little.
 */
export function matchStrength(score: number): number {
  const position = (score - MATCH_THRESHOLD) / (FULL_STRENGTH - MATCH_THRESHOLD);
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

/** The slots scoring at least {@link MATCH_THRESHOLD}, best first, at most `limit`. */
export function matchingSlots(
  scores: Float32Array,
  limit: number,
): Array<{ slot: number; score: number }> {
  const matches: Array<{ slot: number; score: number }> = [];
  scores.forEach((score, slot) => {
    if (score >= MATCH_THRESHOLD) matches.push({ slot, score });
  });
  return matches.sort((a, b) => b.score - a.score || a.slot - b.slot).slice(0, limit);
}
