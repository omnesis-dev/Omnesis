// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash } from "../interpretations/world.mjs";
import { routes, type Route, type Row } from "./play.mjs";

type Logged = { hints: boolean[]; fold: number; choice: Route; value: number };
type Reward = Record<Route, number>;
type Decision = Pick<Logged, "hints" | "choice"> & { reward: Reward };
export type Tree = Route | { test: number; yes: Tree; no: Tree };
function values(fn: (route: Route) => number): Reward {
  return { direct: fn("direct"), guided: fn("guided"), wiki: fn("wiki"), pair: fn("pair") };
}

export function gain(x: Row["direct"]) {
  return (
    x.complete -
    0.03 * x.calls -
    0.008 * x.searches -
    0.003 * (x.originals + x.pages) -
    (0.02 * x.bytes) / 10000
  );
}
// A separate deterministic randomization per question. Never use an
// answer, source id, question type or a search result as the context.
export function log(r: Row): Logged {
  const choice = routes[Number.parseInt(r.random[0]!, 16) % routes.length]!;
  return {
    fold: parseInt(hash("fold/" + r.id).slice(0, 8), 16) % 4,
    hints: r.hints,
    choice,
    value: gain(r[choice]),
  };
}

function estimate(items: Logged[], r: Logged): Reward {
  const train = items.filter((s) => s.fold !== r.fold);
  return values((route) => {
    const examples = train.filter((s) => s.choice === route);
    // Smooth a local average with four observations at the global
    // action mean. A closer context contributes more to prediction.
    let score = 0,
      n = 4;
    for (const x of examples) {
      const d = x.hints.filter((v, i) => v !== r.hints[i]).length;
      const w = 1 / (1 + d);
      score += (w + 4 / examples.length) * x.value;
      n += w;
    }
    const predicted = score / n;
    return predicted + (route === r.choice ? routes.length * (r.value - predicted) : 0);
  });
}

function best(g: Reward) {
  return routes.reduce((a, b) => (g[a] >= g[b] ? a : b));
}

function solve(items: Decision[], depth: number): { score: number; tree: Tree } {
  const total = values((route) => items.reduce((t, s) => t + s.reward[route], 0));
  const leaf = best(total);
  let chosen: { score: number; tree: Tree } = { score: total[leaf], tree: leaf };
  if (!depth) return chosen;
  for (const test of items[0]!.hints.keys()) {
    const yes = items.filter((r) => r.hints[test]),
      no = items.filter((r) => !r.hints[test]);
    if (
      [yes, no].some((half) =>
        routes.some((route) => half.filter((r) => r.choice === route).length < 4),
      )
    )
      continue;
    const left = solve(yes, depth - 1),
      right = solve(no, depth - 1);
    const score = left.score + right.score - 1;
    if (score > chosen.score) chosen = { score, tree: { test, yes: left.tree, no: right.tree } };
  }
  return chosen;
}

export function trainOne(items: Logged[]): Tree {
  if (!items.length || routes.some((k) => items.filter((r) => r.choice === k).length < 4))
    return "direct";
  return solve(
    items.map((r) => ({ ...r, reward: estimate(items, r) })),
    2,
  ).tree;
}
// Separate comparator for learning with the same tree class and support
// constraints but knowing the results for all the training actions.
export function trainFull(items: Row[]): Tree {
  if (!items.length) return "direct";
  return solve(
    items.map((r) => ({ ...log(r), reward: values((a) => gain(r[a])) })),
    2,
  ).tree;
}
export function select(tree: Tree, hints: boolean[]): Route {
  if (typeof tree === "string") return tree;
  return select(hints[tree.test] ? tree.yes : tree.no, hints);
}
export function oracle(r: Row) {
  return best(values((a) => gain(r[a])));
}
