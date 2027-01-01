// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Query-independent record signatures plus sparse links between the
 * ORIGINALS. No corpus partition, topic, target count or rubric enters
 * the index. The host supplies only one live revision and its valid cue. */
import { routingTerms } from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { hash } from "../packet-study.mjs";
import { text, type Candidate, type Request } from "../sleep/catalog.mjs";
import type { Vectors } from "../sleep/rank.mjs";

const fanout = 5;
const postingLimit = 64;
const steps = 6;
const continuation = 0.25;

function links(history: Candidate[]) {
  const slots = history.length * fanout;
  const targets = new Uint32Array(slots);
  const weights = new Float32Array(slots);
  const postings = new Map<string, number[]>();
  const terms = history.map(({ row }, i) => {
    const words = new Set(routingTerms(text(row)));
    for (const word of words) {
      const list = postings.get(word);
      if (list) list.push(i);
      else postings.set(word, [i]);
    }
    return words;
  });
  // Cosine between binary IDF bags. A very common term still contributes
  // to the norm but never joins every record to every other one.
  const idf2 = (count: number) => Math.log((history.length + 1) / (count + 0.5)) ** 2;
  const length = terms.map((bag) =>
    Math.sqrt([...bag].reduce((n, word) => n + idf2(postings.get(word)!.length), 0)),
  );
  for (const [i, bag] of terms.entries()) {
    const sums = new Map<number, number>();
    for (const word of bag) {
      const list = postings.get(word)!;
      if (list.length > postingLimit || list.length < 2) continue;
      const value = idf2(list.length);
      for (const j of list) if (i !== j) sums.set(j, (sums.get(j) ?? 0) + value);
    }
    const nearest = [...sums]
      .map(([j, total]) => ({ j, score: total / (length[i]! * length[j]!) }))
      .sort((a, b) => b.score - a.score || a.j - b.j)
      .slice(0, fanout);
    for (const [k, { j, score }] of nearest.entries()) {
      targets[i * fanout + k] = j;
      weights[i * fanout + k] = score;
    }
  }
  return { targets, weights };
}

function signatures(history: Candidate[], docs: Vectors["docs"], width: number) {
  const codes = new Int8Array(history.length * width);
  const scales = new Float32Array(history.length);
  const full: Float32Array[] = [];
  const vector = (s: string) => {
    const v = docs.get(hash(s));
    if (!v || v.length !== width || !v.every(Number.isFinite)) throw Error("Invalid vector");
    return v;
  };
  let encoded = 0;
  for (const [i, { row, lead }] of history.entries()) {
    if (lead && (!lead.anchor.trim() || !row.content.includes(lead.anchor)))
      throw Error("Detached cue");
    const original = vector(text(row));
    const cue = lead && vector(lead.trigger);
    const example = lead && vector(lead.alternative);
    encoded += lead ? 4 : 1;
    const mixed = original.map((v, j) => (cue && example ? v + 0.5 * (cue[j]! + example[j]!) : v));
    let sum = 0,
      peak = 0;
    for (const x of mixed) {
      sum += x * x;
      peak = Math.max(peak, Math.abs(x));
    }
    if (!Number.isFinite(sum) || !peak) throw Error("Degenerate signature");
    const norm = Math.sqrt(sum);
    full.push(mixed.map((x) => x / norm));
    scales[i] = peak / (127 * norm);
    for (const [j, x] of mixed.entries()) codes[i * width + j] = Math.round((127 * x) / peak);
  }
  // Only the float control uses full. The compact policy uses codes
  // and scales. The original contrast policy also indexes exceptions.
  return { codes, scales, full, originalBytes: encoded * width * Float32Array.BYTES_PER_ELEMENT };
}

function normal(scores: number[]) {
  if (!scores.length) return [];
  const mean = scores.reduce((sum, x) => sum + x, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((sum, x) => sum + (x - mean) ** 2, 0) / scores.length);
  return scores.map((x) => (sd < 1e-8 ? 0 : (x - mean) / sd));
}

function distribution(scores: number[]) {
  const peak = scores.reduce((best, x) => Math.max(best, x), -Infinity);
  const unscaled = scores.map((x) => Math.exp(x - peak));
  const sum = unscaled.reduce((s, x) => s + x, 0);
  return unscaled.map((x) => x / sum);
}

// Move mass along original-to-original links, steering each step with
// the full scene. Each restart preserves an independent route to records
// with no incoming links. A disconnected record keeps its own mass.
function walk(graph: ReturnType<typeof links>, scores: number[], guided = true) {
  const initial = distribution(scores.map((x) => 1.5 * x));
  // No scene evidence means no reason to reward a popular document.
  if (scores.every((x) => x === scores[0])) return Array.from({ length: steps + 1 }, () => initial);
  const edges = scores.map((_, i) => {
    const ids: number[] = [],
      raw: number[] = [];
    for (let k = i * fanout; k < (i + 1) * fanout; k++) {
      const weight = graph.weights[k]!;
      if (!weight) break;
      const j = graph.targets[k]!;
      ids.push(j);
      raw.push(24 * weight + (guided ? scores[j]! : 0));
    }
    if (!ids.length) return [{ target: i, probability: 1 }];
    return distribution(raw).map((probability, j) => ({ target: ids[j]!, probability }));
  });
  const path = [initial];
  for (let hop = 0; hop < steps; hop++) {
    const current = path[hop]!;
    const next = initial.map((x) => (1 - continuation) * x);
    for (const [i, row] of edges.entries())
      for (const { target, probability } of row)
        next[target] = next[target]! + continuation * current[i]! * probability;
    path.push(next);
  }
  return path;
}

export function associate(
  { history, context }: Pick<Request, "history" | "context">,
  vectors: Vectors,
) {
  if (new Set(history.map((h) => h.row.id)).size !== history.length)
    throw Error("Duplicate original");
  const query = vectors.requests.get(context);
  if (!query?.length || !query.every(Number.isFinite)) throw Error("Missing scene");
  const graph = links(history);
  const { codes, scales, full, originalBytes } = signatures(history, vectors.docs, query.length);
  const scene = history.map(({ row }) =>
    vectors.docs.get(hash(text(row)))!.reduce((n, v, j) => n + v * query[j]!, 0),
  );
  const direct = full.map((row) => row.reduce((n, v, j) => n + v * query[j]!, 0));
  const scores = normal(
    history.map((_, i) => {
      let sum = 0;
      for (const [j, x] of query.entries()) sum += x * codes[i * query.length + j]!;
      return sum * scales[i]!;
    }),
  );
  const order = (values: number[]) =>
    values
      .map((score, i) => ({ score, i }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map(({ i }) => history[i]!.row);
  const path = walk(graph, scores);
  // Break the correspondence between signatures and links while
  // preserving every score, edge weight and graph degree.
  const permutation = history
    .map(({ row }, i) => ({ key: hash(row.id), i }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((x) => x.i);
  const displaced = walk(
    graph,
    permutation.map((i) => scores[i]!),
  )[steps]!;
  const shuffled = new Array<number>(history.length);
  permutation.forEach((i, k) => {
    shuffled[i] = displaced[k]!;
  });
  return {
    bytes: {
      original: originalBytes,
      pooled: codes.byteLength + scales.byteLength,
      graph: graph.targets.byteLength + graph.weights.byteLength,
    },
    orders: {
      scene: order(scene),
      float: order(direct),
      pooled: order(scores),
      one: order(path[1]!),
      two: order(path[2]!),
      unguided: order(walk(graph, scores, false)[steps]!),
      shuffled: order(shuffled),
      walk: order(path[steps]!),
    },
  };
}
