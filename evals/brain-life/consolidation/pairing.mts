// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Candidate construction has no import of a request, question or rubric.
 * Each fresh original may bridge to an older original, even if both
 * arrived during one period. Nobody can point to a same-day witness. */
import { routingTerms } from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { hash } from "../packet-study.mjs";
import type { Episode, History, Window } from "./timeline.mjs";

export type Bank = Map<string, Float32Array>;
export type Pair = { earlier: Episode; later: Episode; strength: number };
export const names = (p: Pair) => [p.earlier.key, p.later.key];
export const key = (p: Pair) => names(p).join("/");
export const width = 6;
const body = ({ row }: Episode) => row.title + "\n" + row.content;

export function documents(values: Iterable<string>) {
  return [...new Set(values)]
    .sort()
    .map((body) => ({ id: hash(body), title: "", channel: "history", body }));
}
export function inventory(h: History) {
  const pool = new Set<string>();
  for (const window of h.windows.values())
    for (const episode of window.current) {
      pool.add(body(episode));
      const lead = episode.lead;
      if (lead) for (const text of [lead.trigger, lead.alternative, lead.exception]) pool.add(text);
    }
  return documents(pool);
}

export function dot(a: Float32Array, b: Float32Array) {
  if (!a || !b || !a.length || a.length !== b.length)
    throw Error("Missing or incompatible embedding");
  let x = 0;
  for (let i = 0; i < a.length; i++) x += a[i]! * b[i]!;
  if (!Number.isFinite(x) || Math.abs(x) > 1.001) throw Error("Expected normalized vectors");
  return x;
}
function unit(mix: Float32Array) {
  const norm = Math.sqrt(mix.reduce((n, v) => n + v * v, 0));
  if (!Number.isFinite(norm) || norm < 1e-6) throw Error("Invalid composite");
  return mix.map((v) => v / norm);
}
function composite(episode: Episode, bank: Bank) {
  const from = (s: string) => bank.get(hash(s))!;
  const original = from(body(episode));
  const lead = episode.lead;
  if (!lead)
    return {
      original,
      trigger: original,
      possible: original,
      exception: original,
      scope: original,
    };
  const t = from(lead.trigger),
    q = from(lead.alternative),
    e = from(lead.exception);
  if ([original, t, q, e].some((x) => !x?.length || x.length !== original.length))
    throw Error("Incomplete episode");
  const possible = unit(t.map((v, i) => 0.55 * v + 0.45 * q[i]!));
  const scope = unit(original.map((v, i) => 0.55 * v + 0.3 * t[i]! + 0.15 * q[i]! - 0.12 * e[i]!));
  return { original, trigger: t, possible, exception: e, scope };
}
type Profile = ReturnType<typeof composite>;
function agreement(a: Profile, b: Profile) {
  // One episode may actually instantiate a condition, or the exception,
  // imagined while indexing another episode. Both are useful leads for
  // checking originals. Neither implies that the facts agree.
  const applied = Math.max(dot(a.trigger, b.original), dot(b.trigger, a.original));
  const limit = Math.max(dot(a.exception, b.possible), dot(b.exception, a.possible));
  return (dot(a.scope, b.scope) + dot(a.possible, b.possible) + applied + limit) / 4;
}
function overlap(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const word of a) if (b.has(word)) n++;
  return n / Math.sqrt(a.size * b.size);
}
function neighbours(map: Map<string, number[]>, name: string, s: number) {
  const best = map.get(name) ?? [];
  best.push(s);
  best.sort((a, b) => b - a);
  if (best.length > 3) best.pop();
  map.set(name, best);
}
function mean(scores: number[]) {
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

// The raw-only control cannot depend on even the presence of a v2 note.
function bare(e: Episode): Episode {
  return { row: e.row, key: e.stamp, stamp: e.stamp, arrived: e.arrived, depends: [e.stamp] };
}
function rawWindow(w: Window): Window {
  return { ...w, current: w.current.map(bare) };
}

function cache<T>(features: (e: Episode) => T, compare: (a: T, b: T) => number) {
  // Only cache per-source features and pairwise dot products. Never
  // cache a decision or a neighbourhood across different live sets.
  const singles = new Map<string, T>();
  const scores = new Map<string, number>();
  function view(e: Episode) {
    if (!singles.has(e.key)) singles.set(e.key, features(e));
    return singles.get(e.key)!;
  }
  return (a: Episode, b: Episode) => {
    const id = a.key + "/" + b.key;
    if (!scores.has(id)) scores.set(id, compare(view(a), view(b)));
    return scores.get(id)!;
  };
}
export function selector(bank?: Bank) {
  const similarity = bank
    ? cache((e) => composite(e, bank), agreement)
    : cache((e) => new Set(routingTerms(body(e))), overlap);
  return (window: Window): Pair[] => {
    const left = new Map<string, number[]>(),
      right = new Map<string, number[]>();
    const candidates: Pair[] = [];
    const { current, fresh } = bank ? window : rawWindow(window);
    for (const later of current) {
      if (!fresh.has(later.row.id)) continue;
      for (const earlier of current) {
        if (earlier.arrived >= later.arrived) continue;
        const s = similarity(earlier, later);
        neighbours(left, earlier.key, Math.max(0, s));
        neighbours(right, later.key, Math.max(0, s));
        if (s > 0) candidates.push({ earlier, later, strength: s });
      }
    }
    // Blend affinity with the two-sided local margin. A generic hub
    // close to every fresh record should earn less than a specific match.
    for (const p of candidates) {
      const local = mean(left.get(p.earlier.key)!) + mean(right.get(p.later.key)!);
      p.strength = 0.5 * p.strength + 0.5 * (2 * p.strength - local);
    }
    candidates.sort((a, b) => b.strength - a.strength || key(a).localeCompare(key(b)));
    const chosen: Pair[] = [];
    const degree = new Map<string, number>();
    const represented = new Set<string>();
    for (const p of candidates) {
      if (chosen.length === width || p.strength <= 0) break;
      if (represented.has(p.later.key) || names(p).some((id) => (degree.get(id) ?? 0) >= 2))
        continue;
      represented.add(p.later.key);
      for (const id of names(p)) degree.set(id, (degree.get(id) ?? 0) + 1);
      chosen.push(p);
    }
    // Providers never see the ranking or hidden keys. Break ties by
    // visible coordinates, then use ordinary source order.
    return chosen.sort(
      (a, b) =>
        a.later.arrived - b.later.arrived ||
        a.earlier.arrived - b.earlier.arrived ||
        a.later.row.id.localeCompare(b.later.row.id) ||
        a.earlier.row.id.localeCompare(b.earlier.row.id),
    );
  };
}
