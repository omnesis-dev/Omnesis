// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Paired local rankers. None consumes the synthetic rubric, the topic
 * partition, the desired number of witnesses or the opposite timeline. */
import { routingTerms } from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { hash } from "../packet-study.mjs";
import { text, texts, type Request } from "./catalog.mjs";
import type { Row } from "../sleep-world/prefix.mjs";

export type Vectors = { docs: Map<string, Float32Array>; requests: Map<string, Float32Array> };
export const methods = [
  "recent",
  "terms",
  "dense",
  "activity",
  "hybrid",
  "dream",
  "positive",
  "rotated",
  "contrast",
  "diverse",
  "all",
] as const;
export type Method = (typeof methods)[number];
function cosine(a: Float32Array, b: Float32Array) {
  if (!a || !b || !a.length || a.length !== b.length) throw Error("Incompatible vector");
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}
function center(values: number[]) {
  // Scores from alternate representations have different baselines.
  if (!values.length) return [];
  const mean = values.reduce((n, v) => n + v, 0) / values.length;
  const spread = Math.sqrt(values.reduce((n, v) => n + (v - mean) ** 2, 0) / values.length);
  return values.map((v) => (spread < 1e-8 ? 0 : (v - mean) / spread));
}
function lexical(query: string, docs: string[]) {
  const terms = docs.map((d) => new Set(routingTerms(d)));
  const total = terms.length;
  const idf = new Map(
    routingTerms(query).map((t) => {
      const frequency = terms.filter((d) => d.has(t)).length;
      return [t, Math.log((total + 1) / (frequency + 0.5))];
    }),
  );
  return terms.map((d) => [...d].reduce((n, t) => n + (idf.get(t) ?? 0), 0));
}

export function rank(r: Request, v: Vectors) {
  const q = v.requests.get(r.question)!;
  const c = v.requests.get(r.context)!;
  const docs = r.history.map((t) => text(t.row));
  const original = docs.map((t) => v.docs.get(hash(t))!);
  const similarity = (vector: Float32Array) => 0.6 * cosine(vector, q) + 0.4 * cosine(vector, c);
  const terms = center(lexical(r.question, docs));
  const scene = center(lexical(r.context, docs));
  const dense = center(original.map((x) => cosine(x, q)));
  const activity = center(original.map(similarity));
  const base = activity.map((score, i) => 0.7 * score + 0.2 * terms[i]! + 0.1 * scene[i]!);
  const notes = r.history.flatMap((item, i) => {
    if (!item.lead) return [];
    const fields = texts(item);
    const score = (s: string) => similarity(v.docs.get(hash(s))!);
    const trigger = score(fields.trigger!);
    const example = score(fields.related!);
    const negative = score(fields.exception!);
    return [{ i, meaning: 0.5 * (trigger + example), best: Math.max(trigger, example), negative }];
  });
  const meaning = center(notes.map((n) => n.meaning));
  // Local ablations keep the same coefficients. Rotation breaks the
  // link to the exception without borrowing cues from other timelines.
  const positiveScores = center(notes.map((n) => n.best));
  const rotatedScores = center(
    notes.map((n, i) => n.best - notes[(i + 1) % notes.length]!.negative),
  );
  const margins = center(notes.map((n) => n.best - n.negative));
  const dream = base.slice(),
    positive = base.slice(),
    rotated = base.slice(),
    contrast = base.slice();
  for (const [j, n] of notes.entries()) {
    // Retain the ordinary document score. A skipped note neither earns a
    // bonus nor loses its chance to dispute a well-indexed rival.
    dream[n.i] += 0.8 * meaning[j]!;
    positive[n.i] += 0.6 * meaning[j]! + 0.35 * positiveScores[j]!;
    rotated[n.i] += 0.6 * meaning[j]! + 0.35 * rotatedScores[j]!;
    contrast[n.i] += 0.6 * meaning[j]! + 0.35 * margins[j]!;
  }
  function order(scores: number[], discount = false) {
    const pending = new Set(scores.keys());
    const redundancy = scores.map(() => 0);
    const result: Row[] = [];
    while (pending.size) {
      let best = -1,
        top = -Infinity;
      for (const i of pending) {
        const value = scores[i]! - redundancy[i]!;
        if (value > top) {
          best = i;
          top = value;
        }
      }
      if (!pending.delete(best)) throw Error("Invalid score");
      result.push(r.history[best]!.row);
      // Downweight alternatives which echo an already chosen source.
      if (discount && result.length <= 8)
        for (const i of pending)
          redundancy[i] = Math.max(redundancy[i]!, 1.5 * cosine(original[i]!, original[best]!));
    }
    return result;
  }
  const recent = r.history.map((p) => p.row);
  return {
    recent,
    terms: order(terms),
    dense: order(dense),
    activity: order(activity),
    hybrid: order(base),
    dream: order(dream),
    positive: order(positive),
    rotated: order(rotated),
    contrast: order(contrast),
    diverse: order(contrast, true),
    all: recent,
  } satisfies Record<Method, Row[]>;
}
export const openingSize = 4;
export function deliver(
  r: Request,
  order: ReturnType<typeof rank>,
  method: Method,
  cap = openingSize,
) {
  if (!Number.isInteger(cap) || cap < 1 || cap > 8) throw Error("Invalid opening size");
  const previous = method === "all" ? order.all : order[method].slice(0, cap);
  // Equalize order and hide the rank and the number of matches.
  return [...r.slate, ...previous].sort(
    (a, b) => a.updated.localeCompare(b.updated) || a.id.localeCompare(b.id),
  );
}
