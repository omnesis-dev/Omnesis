// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Telling the voices of one recorded conversation apart.
 *
 * A recording arrives as one-minute chunks, and each chunk's audio is deleted
 * once it is transcribed, so the voices cannot be separated over the whole
 * recording at once. Instead each chunk is cut into short voice windows — the
 * stretches where one person speaks, split to at most `MAX_WINDOW_MS` — and
 * each window gets a voice vector (an embedding of how it sounds). When the
 * session's document is written, the windows of every chunk are grouped by
 * similarity into the session's speakers, and the vectors are deleted: they
 * never outlive the session's processing. The only voices recognised across
 * sessions are enrolled ones — the owner's, and those of people who read a
 * clip aloud for the owner to enrol: each clip becomes one mean vector
 * (`meanVoice`), and each session's new speakers are compared with them while
 * their vectors still exist (`matchVoices`).
 *
 * Pure: window cutting and grouping, shared by the worker subprocess and the
 * in-process replay separator.
 */

/** One stretch of a chunk where a single voice speaks; ms from the chunk's start. */
export interface VoiceWindow {
  startMs: number;
  endMs: number;
  /** The session's speaker (1-based), once the session's voices are grouped. */
  speaker?: number;
}

/** A chunk's voice windows, each with its vector (same order, same length). */
export interface SeparatedVoices {
  windows: VoiceWindow[];
  vectors: Float32Array[];
}

/** Separates voices on one chunk's audio and groups vectors into speakers. */
export interface VoiceSeparator {
  readonly name: string;
  /**
   * The embedding model the vectors come from. Vectors of different models
   * cannot be compared, so the owner's voice profile records it and is not
   * used with another.
   */
  readonly model: string;
  /** The chunk's voice windows and their vectors; empty when nobody spoke. */
  separate(
    audio: Uint8Array,
    mimeType: string,
    opts?: { signal?: AbortSignal },
  ): Promise<SeparatedVoices>;
  /**
   * Speaker index (0-based, numbered by first appearance) for each vector;
   * `durationsMs` is how long each vector's window lasts.
   */
  group(vectors: readonly Float32Array[], durationsMs: readonly number[]): Promise<number[]>;
  dispose(): Promise<void>;
}

/** A window longer than this is split, so one window rarely holds two voices. */
export const MAX_WINDOW_MS = 8_000;
/** A stretch shorter than this is too short for a reliable voice vector. */
export const MIN_WINDOW_MS = 1_000;
/**
 * Two groups of windows at least this similar (mean cosine similarity) are
 * the same speaker. Calibrated for the bundled 3D-Speaker ERes2Net model with
 * `evals/speakers`, which replays the device's chunking (about 18 s a chunk)
 * on public conversations and meetings of 2 to 4 speakers, together with the
 * size floor below. A split is the safer error, since the owner can name two
 * speakers as the same person.
 */
export const SAME_SPEAKER_SIMILARITY = 0.425;
/**
 * A speaker heard for less than this — or for less than
 * `MIN_SPEAKER_SHARE` of the session's voiced time, whichever is smaller —
 * is a window the model could not place (too short, noisy, or two voices
 * at once), not a person: its windows go to the most similar larger speaker.
 */
export const MIN_SPEAKER_MS = 8_000;
export const MIN_SPEAKER_SHARE = 0.15;
/**
 * In a long session the floor also grows to this share of the voiced time:
 * stray windows add up over half an hour, and a flat floor let each pile of
 * them become a speaker of its own. A participant who says less than this is
 * folded into someone else.
 */
export const LONG_SESSION_SPEAKER_SHARE = 0.05;

/**
 * A speaker whose mean vector is at least this similar to the owner's
 * enrolled voice is the owner. Calibrated with `evals/speakers` (RESULTS.md,
 * "Owner profile"): the owner's own speaker scored 0.80 or more and everybody
 * else 0.63 or less, and at 0.5 someone else was named owner in 17 % of
 * sessions the owner was not in, against none from 0.6 to 0.7. It sits at the
 * low end of that gap because an enrolment recorded on another device or in
 * another room scores lower than the eval's same-room profiles. The errors are
 * not symmetric: a missed match leaves the speaker for the owner to name, as
 * before, while a false one names somebody else as the owner.
 */
export const SELF_VOICE_SIMILARITY = 0.6;

/**
 * Cut the stretches a separator found (one voice each) into voice windows:
 * stretches shorter than `MIN_WINDOW_MS` are dropped, longer ones are split
 * evenly into pieces of at most `MAX_WINDOW_MS`.
 */
export function voiceWindows(
  stretches: readonly { startMs: number; endMs: number }[],
): VoiceWindow[] {
  const out: VoiceWindow[] = [];
  for (const { startMs, endMs } of stretches) {
    const length = endMs - startMs;
    if (length < MIN_WINDOW_MS) continue;
    const pieces = Math.ceil(length / MAX_WINDOW_MS);
    const step = length / pieces;
    for (let i = 0; i < pieces; i += 1) {
      out.push({
        startMs: Math.round(startMs + i * step),
        endMs: Math.round(i === pieces - 1 ? endMs : startMs + (i + 1) * step),
      });
    }
  }
  return out;
}

/**
 * Group voice vectors into speakers: average-linkage agglomerative clustering
 * on cosine similarity, stopping below `threshold`. With `durationsMs` (each
 * window's length), speakers too small to be a person are then folded into
 * the most similar larger one (see `MIN_SPEAKER_MS` and
 * `LONG_SESSION_SPEAKER_SHARE`). Returns a 0-based
 * speaker index per vector, numbered in order of first appearance.
 *
 * Uses the nearest-neighbour chain, which finds the same merges as the naive
 * algorithm for average linkage in O(n²) time — a four-hour recording has
 * about two thousand windows.
 */
export function groupVoices(
  vectors: readonly Float32Array[],
  threshold: number = SAME_SPEAKER_SIMILARITY,
  durationsMs?: readonly number[],
): number[] {
  const n = vectors.length;
  if (n === 0) return [];
  const unit = vectors.map(normalize);
  // Similarity between active clusters, kept up to date by Lance–Williams.
  const sim: Float64Array[] = unit.map((a) => {
    const row = new Float64Array(n);
    for (let j = 0; j < n; j += 1) row[j] = dot(a, unit[j]!);
    return row;
  });
  const size = new Array<number>(n).fill(1);
  const active = new Array<boolean>(n).fill(true);
  const merges: Array<{ a: number; b: number; similarity: number }> = [];
  const chain: number[] = [];
  let remaining = n;

  while (remaining > 1) {
    if (chain.length === 0) chain.push(active.indexOf(true));
    const top = chain[chain.length - 1]!;
    // The most similar other active cluster; prefer the previous chain link on a tie.
    const previous = chain.length > 1 ? chain[chain.length - 2]! : -1;
    let best = previous;
    let bestSim = previous >= 0 ? sim[top]![previous]! : -Infinity;
    for (let j = 0; j < n; j += 1) {
      if (!active[j] || j === top) continue;
      if (sim[top]![j]! > bestSim) {
        bestSim = sim[top]![j]!;
        best = j;
      }
    }
    if (best === previous) {
      // Reciprocal nearest neighbours: merge `previous` into `top`.
      chain.pop();
      chain.pop();
      merges.push({ a: top, b: previous, similarity: bestSim });
      const sa = size[top]!;
      const sb = size[previous]!;
      for (let j = 0; j < n; j += 1) {
        if (!active[j] || j === top || j === previous) continue;
        const s = (sa * sim[top]![j]! + sb * sim[previous]![j]!) / (sa + sb);
        sim[top]![j] = s;
        sim[j]![top] = s;
      }
      size[top] = sa + sb;
      active[previous] = false;
      remaining -= 1;
    } else {
      chain.push(best);
    }
  }

  // Cut the dendrogram: apply the merges at or above the threshold, most
  // similar first (average linkage is monotone, so the order is consistent).
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  for (const m of merges.sort((x, y) => y.similarity - x.similarity)) {
    if (m.similarity < threshold) break;
    parent[find(m.b)] = find(m.a);
  }
  const roots = unit.map((_, i) => find(i));
  const placed = durationsMs ? absorbSmallSpeakers(roots, unit, durationsMs) : roots;
  const label = new Map<number, number>();
  return placed.map((root) => {
    if (!label.has(root)) label.set(root, label.size);
    return label.get(root)!;
  });
}

/**
 * Move the windows of speakers below the size floor to the large speaker
 * whose mean vector is most similar. The longest speaker always counts as
 * large, so a recording where everyone is small keeps one speaker.
 */
function absorbSmallSpeakers(
  groups: readonly number[],
  unit: readonly Float32Array[],
  durationsMs: readonly number[],
): number[] {
  const time = new Map<number, number>();
  groups.forEach((g, i) => time.set(g, (time.get(g) ?? 0) + (durationsMs[i] ?? 0)));
  let total = 0;
  for (const t of time.values()) total += t;
  const floor = Math.max(
    Math.min(MIN_SPEAKER_MS, total * MIN_SPEAKER_SHARE),
    total * LONG_SESSION_SPEAKER_SHARE,
  );
  const longest = [...time].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const large = [...time].filter(([g, t]) => t >= floor || g === longest).map(([g]) => g);
  if (large.length === time.size) return [...groups];
  const centroid = new Map<number, Float32Array>();
  for (const g of large) {
    const sum = new Float32Array(unit[0]!.length);
    groups.forEach((x, i) => {
      if (x === g) unit[i]!.forEach((v, j) => (sum[j]! += v));
    });
    centroid.set(g, normalize(sum));
  }
  return groups.map((g, i) => {
    if (centroid.has(g)) return g;
    let best = large[0]!;
    for (const c of large) {
      if (dot(unit[i]!, centroid.get(c)!) > dot(unit[i]!, centroid.get(best)!)) best = c;
    }
    return best;
  });
}

/** The unit-length mean of unit-length vectors: one voice, summarised. */
export function meanVoice(vectors: readonly Float32Array[]): Float32Array {
  if (vectors.length === 0) return new Float32Array(0);
  const sum = new Float32Array(vectors[0]!.length);
  for (const v of vectors) normalize(v).forEach((x, j) => (sum[j]! += x));
  return normalize(sum);
}

/** An enrolled voice to look for among a grouping's speakers. */
export interface EnrolledVoice<K> {
  key: K;
  vector: Float32Array;
  /**
   * Profiles sharing an identity belong to the same person (the owner enrolled
   * on several devices, say): at most one of them names a speaker. Defaults to
   * this profile alone.
   */
  identity?: string;
}

/**
 * Which of a grouping's speakers are which enrolled voices. Each speaker's
 * mean vector is compared with every profile and pairs are taken most similar
 * first, so a voice (and every profile sharing its `identity`) names at most
 * one speaker and a speaker gets at most one voice: two enrolled people who
 * sound alike compete for a speaker rather than both naming it. A pair below
 * `threshold`, or a profile of another dimension, names nobody. Everyone is
 * held to the owner's threshold: a missed match leaves the speaker to be named
 * by hand, while a false one names the wrong person.
 */
export function matchVoices<K>(
  vectors: readonly Float32Array[],
  labels: readonly number[],
  profiles: readonly EnrolledVoice<K>[],
  threshold: number = SELF_VOICE_SIMILARITY,
): Array<{ key: K; label: number; similarity: number }> {
  if (profiles.length === 0) return [];
  const byLabel = new Map<number, Float32Array[]>();
  labels.forEach((label, i) => {
    const v = vectors[i];
    if (v) byLabel.set(label, [...(byLabel.get(label) ?? []), v]);
  });
  const pairs: Array<{ profile: number; label: number; similarity: number }> = [];
  for (const [label, group] of byLabel) {
    const dim = group[0]!.length;
    const mean = meanVoice(group.filter((v) => v.length === dim));
    profiles.forEach((p, profile) => {
      if (p.vector.length !== dim) return;
      const similarity = dot(mean, normalize(p.vector));
      if (similarity >= threshold) pairs.push({ profile, label, similarity });
    });
  }
  pairs.sort((a, b) => b.similarity - a.similarity);
  const usedLabels = new Set<number>();
  const usedIdentities = new Set<number | string>();
  const out: Array<{ key: K; label: number; similarity: number }> = [];
  for (const { profile, label, similarity } of pairs) {
    const entry = profiles[profile]!;
    const identity = entry.identity ?? profile;
    if (usedLabels.has(label) || usedIdentities.has(identity)) continue;
    usedLabels.add(label);
    usedIdentities.add(identity);
    out.push({ key: entry.key, label, similarity });
  }
  return out;
}

function normalize(v: Float32Array): Float32Array {
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  if (norm === 0) return new Float32Array(v.length);
  return v.map((x) => x / norm);
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i]! * b[i]!;
  return s;
}

/** Vectors packed into one buffer for storage, and back. */
export function packVectors(vectors: readonly Float32Array[]): Uint8Array | null {
  if (vectors.length === 0) return null;
  const dim = vectors[0]!.length;
  const out = new Float32Array(vectors.length * dim);
  vectors.forEach((v, i) => out.set(v, i * dim));
  return new Uint8Array(out.buffer);
}

export function unpackVectors(packed: Uint8Array, count: number): Float32Array[] {
  if (count === 0) return [];
  const aligned = new Float32Array(packed.byteLength / 4);
  new Uint8Array(aligned.buffer).set(packed);
  const dim = aligned.length / count;
  return Array.from({ length: count }, (_, i) => aligned.slice(i * dim, (i + 1) * dim));
}
