// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Routing only. Return whole current originals, never pair labels, search
 * hypotheses, inferred truth values or the writer's proposed quotes. */
import { hash } from "../packet-study.mjs";
import { version } from "../sleep/chronicle.mjs";
import { dot, type Bank, type Pair } from "./pairing.mjs";
import type { Request } from "../sleep/catalog.mjs";
import type { Row } from "../sleep-world/material.mjs";
import type { Active, Route } from "./proposal.mjs";

export type Edge = Pair & { signal: number };
const neutral = (p: Pair): Edge => ({
  earlier: p.earlier,
  later: p.later,
  strength: p.strength,
  signal: 0,
});
const clip = (x: number) => Math.min(1, Math.max(0, x));
function standardized(scores: number[]) {
  if (scores.length < 4) return;
  const mean = scores.reduce((n, x) => n + x, 0) / scores.length;
  const spread = Math.sqrt(scores.reduce((n, x) => n + (x - mean) ** 2, 0) / scores.length);
  return spread >= 1e-6 ? (x: number) => (x - mean) / spread : undefined;
}

function signals(links: Route[], lookup: (cue: string) => number) {
  const cues = links.map(({ link }) => {
    const use = lookup(link.use);
    return { use, margin: use - lookup(link.exception) };
  });
  // Compare specificity within this observer, not against a universal
  // cosine threshold. Require both a positive cue and a positive margin.
  const affinity = standardized(cues.map((c) => c.use));
  const specific = standardized(cues.map((c) => c.margin));
  return cues.map(({ use, margin }) => {
    if (use <= 0 || margin <= 0) return 0;
    if (!affinity || !specific) return clip(2 * use) * clip(4 * margin);
    const a = affinity(use),
      b = specific(margin);
    return a > 0 && b > 0 ? clip((a + b) / 4) : 0;
  });
}

// Negative control on live witnesses only. Exchange earlier endpoints
// across two nominations, preferring similar observation dates. No row
// crosses a timeline. Keep the number of edges, each endpoint's degree,
// direction, later endpoint, strength and query signal. Never fabricate
// a quote or ask the writer to reason over the resulting placebo links.
export function mispair(links: Edge[], nominations: Pair[]) {
  const key = (edge: Pair) => edge.earlier.stamp + "/" + edge.later.stamp;
  const unavailable = new Set([...nominations, ...links].map(key));
  const used = new Set<number>();
  const shuffled = links.slice();
  const proposals: { i: number; j: number; gap: number }[] = [];
  for (const [i, a] of links.entries()) {
    for (let j = i + 1; j < links.length; j++) {
      const b = links[j]!;
      if (a.earlier.arrived >= b.later.arrived || b.earlier.arrived >= a.later.arrived) continue;
      proposals.push({ i, j, gap: Math.abs(a.earlier.arrived - b.earlier.arrived) });
    }
  }
  for (const { i, j } of proposals.sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j)) {
    if (used.has(i) || used.has(j)) continue;
    const a = links[i]!,
      b = links[j]!;
    const x = { ...a, earlier: b.earlier },
      y = { ...b, earlier: a.earlier };
    if (unavailable.has(key(x)) || unavailable.has(key(y))) continue;
    shuffled[i] = x;
    shuffled[j] = y;
    used.add(i);
    used.add(j);
    unavailable.add(key(x));
    unavailable.add(key(y));
  }
  return { shuffled, swapped: used.size };
}

export function routing(
  active: Active,
  req: Pick<Request, "question" | "context">,
  queries: Bank,
  cues: Bank,
) {
  const q = queries.get(req.question)!;
  const c = queries.get(req.context)!;
  function affinity(s: string) {
    const v = cues.get(hash(s))!;
    return 0.6 * dot(q, v) + 0.4 * dot(c, v);
  }
  const weights = standardized(active.paired.map((p) => p.strength));
  const scaled = (p: Pair) => ({
    ...neutral(p),
    strength: p.strength * (weights ? clip(0.5 + weights(p.strength) / 2) : 1),
  });
  const votes = signals(active.linked, affinity);
  const linked = active.linked.map((p, i) => ({ ...scaled(p), signal: votes[i]! }));
  const { shuffled, swapped } = mispair(linked, active.paired);
  return {
    swapped,
    edges: {
      sparse: active.sparse.map(neutral),
      naive: active.paired.map(neutral),
      paired: active.paired.map(scaled),
      filtered: linked.map(neutral),
      linked,
      shuffled,
    },
  };
}
export type Routing = ReturnType<typeof routing>;
export type Method = keyof Routing["edges"];

// Assign one bounded reward only when both originals fit. A node may
// earn it once. Exact maximization on a bounded shortlist by enumerating
// feasible disjoint link sets and greedily filling ordinary rank slots.
const shortlist = 8;
const value = (index: number) => 1 / Math.sqrt(1 + index);
export function choose(
  order: Row[],
  edges: Edge[],
  cap: number,
  support?: Map<string, number>,
): Row[] {
  if (!Number.isInteger(cap) || cap < 1 || cap > 8) throw Error("Invalid opening width");
  const positions = new Map(order.map((r, i) => [version(r), i]));
  if (positions.size !== order.length || new Set(order.map((row) => row.id)).size !== order.length)
    throw Error("Repeated original");
  const schedule = edges
    .flatMap(({ earlier, later, signal, strength }) => {
      const a = positions.get(earlier.stamp),
        b = positions.get(later.stamp);
      if (
        a === undefined ||
        b === undefined ||
        a === b ||
        earlier.arrived >= later.arrived ||
        !Number.isFinite(strength) ||
        strength < 0 ||
        !Number.isFinite(signal) ||
        signal < 0 ||
        signal > 1
      )
        throw Error("Stale or invalid nomination");
      const anchor = Math.min(a, b);
      // A very specific joint cue can recover two otherwise distant
      // records. Ordinary associations need a top-eight seed.
      if (anchor >= shortlist && signal < 0.8) return [];
      const partner = a > b ? earlier : later;
      const backing = support ? support.get(partner.stamp) : anchor;
      if (
        backing === undefined ||
        !Number.isInteger(backing) ||
        backing < 0 ||
        backing > Math.max(a, b)
      )
        throw Error("Inconsistent support rank");
      const bonus = value(backing) * Math.min(0.5, strength) + 0.6 * signal;
      if (!bonus) return [];
      return [{ a, b, bonus }];
    })
    .sort((x, y) => y.bonus - x.bonus || x.a - y.a || x.b - y.b)
    .slice(0, shortlist);
  if (!schedule.length || order.length <= cap) return order.slice(0, cap);

  const taken = new Set<number>();
  let best: number[] = [],
    maximum = -Infinity;
  function visit(start: number, gain: number) {
    const indices = new Set(taken);
    // Always preserve the strongest individual match.
    indices.add(0);
    for (let i = 1; indices.size < cap; i++) indices.add(i);
    const sorted = [...indices].sort((a, b) => a - b);
    const score = sorted.reduce((n, i) => n + value(i), gain);
    if (score > maximum + 1e-12) {
      best = sorted;
      maximum = score;
    }
    for (let k = start; k < schedule.length; k++) {
      const { a, b, bonus } = schedule[k]!;
      if (taken.has(a) || taken.has(b)) continue;
      const keep = !taken.has(0) && a !== 0 && b !== 0;
      if (taken.size + 2 + Number(keep) > cap) continue;
      taken.add(a);
      taken.add(b);
      visit(k + 1, gain + bonus);
      taken.delete(a);
      taken.delete(b);
    }
  }
  visit(0, 0);
  return best.map((i) => order[i]!);
}
