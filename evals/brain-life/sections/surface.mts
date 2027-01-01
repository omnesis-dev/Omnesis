// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { prepareSemanticCache, readSemanticVectors } from "../semantic.mjs";
import { syntheticEmbeddings } from "../synthetic-embeddings.mjs";
import { choices, type Input } from "./margins.mjs";
import { enrich, quantize, robustChoice, wording } from "./residual.mjs";
import { fit, recommend } from "./fit.mjs";
import {
  read,
  fitOnce,
  frontier,
  perturb,
  ridge,
  second,
  summarize,
  threshold,
} from "./selection.mjs";

type Row = ReturnType<typeof read>[number];
const training = ["d", "e", "f", "g", "h", "i"] as const;

function data(rows: Row[]) {
  const byId = new Map<string, string>();
  const queries = new Set<string>();
  for (const r of rows) {
    if (!r.sample.candidates.length) continue;
    queries.add(wording(r.sample));
    for (const { doc, body } of r.sample.candidates) {
      if (byId.has(doc) && byId.get(doc) !== body) throw Error("Conflicting input");
      byId.set(doc, body);
    }
  }
  return {
    docs: [...byId].map(([id, body]) => ({ id, body, title: "", channel: "notes" as const })),
    queries: [...queries],
  };
}

const books = [...training, "ink"];
export function leaveOneOut<T>(rows: T[][]) {
  if (rows.length !== 7 || rows.some((r) => !r.length)) throw Error("Incomplete training panel");
  return rows.map((_, i) => rows.flatMap((r, j) => (i === j ? [] : r)));
}
function measure(train: Row[], test: Row[], enumerate: typeof choices, panel: boolean) {
  const start = performance.now();
  const weights = panel
    ? leaveOneOut(
        books.map((b) => {
          const rows = train.filter((r) => r.book === b);
          return [
            ...rows.map((r) => ({ options: enumerate(r.sample), target: r.target })),
            ...perturb(rows, enumerate),
          ];
        }),
      ).map((fold, i) => {
        process.stderr.write("fit " + (i + 1) + " of 7\n");
        return fit(fold, ridge);
      })
    : [fitOnce(train)];
  const fitMs = performance.now() - start;
  const search = (r: Row) => {
    const options = enumerate(r.sample);
    return panel ? robustChoice(options, weights, second) : recommend(options, weights[0]!, second);
  };
  const rows = test.map((r) => ({ ...r, ...search(r) }));
  function view(selected: typeof rows) {
    const original = summarize(selected, "original");
    return {
      original,
      fixed: summarize(selected, threshold),
      matched: frontier(selected, original.bytes),
      double: frontier(selected, 2 * original.bytes),
      all: summarize(selected, 0),
    };
  }
  const ordinary = rows.filter((r) => r.mode === "ordinary");
  const samples: number[] = [];
  const active = ordinary.filter((r) => r.options.length > 1);
  if (!active.length) throw Error("Empty comparison");
  for (let i = 0; i < 25; i++)
    for (const r of active) {
      const at = performance.now();
      const result = search(r);
      if (i >= 5) samples.push(performance.now() - at);
      if (result.score !== r.score) throw Error("Unstable score");
    }
  samples.sort((a, b) => a - b);
  return {
    timing: {
      fitMs,
      eligible: active.length,
      n: samples.length,
      p50: samples[Math.ceil(samples.length * 0.5) - 1],
      p95: samples[Math.ceil(samples.length * 0.95) - 1],
    },
    ordinary: view(ordinary),
    books: Object.fromEntries(
      ["dune", "pool"].map((b) => [b, view(ordinary.filter((r) => r.book === b))]),
    ),
    short: view(rows.filter((r) => r.mode === "short")),
    busy: view(rows.filter((r) => r.mode === "busy")),
  };
}

async function run() {
  const [action, pairs, books, root, more] = process.argv.slice(2);
  if (!pairs || !books || !root || more !== undefined)
    throw Error("Expected prepare|measure and paths to short, long and cache");
  const short = read(pairs, training);
  const long = read(books, ["ink", "dune", "pool"]);
  const { docs, queries } = data([...short, ...long]);
  if (action === "prepare")
    return prepareSemanticCache(root, docs, queries, syntheticEmbeddings(), (kind, done, total) =>
      process.stderr.write(kind + " " + done + "/" + total + "\n"),
    );
  if (action !== "measure") throw Error("Unknown experiment");
  const cache = readSemanticVectors(root, docs, queries);
  const train = [...short, ...long.filter((r) => r.book === "ink")].filter(
    (r) => r.mode === "ordinary",
  );
  const test = long.filter((r) => r.book !== "ink");
  if (train.length !== 600 || test.length !== 360) throw Error("Incomplete split");
  const packed = quantize(cache.docs);
  const compare = (residual: boolean) =>
    measure(train, test, (s: Input) => enrich(s, packed, cache.requests, residual), true);
  return {
    stamp: cache.stamp,
    bytes: [...packed.values()].reduce((n, v) => n + v.byteLength, 0),
    single: measure(train, test, choices, false),
    panel: measure(train, test, choices, true),
    cosine: compare(false),
    geometry: compare(true),
  };
}
if (import.meta.main) process.stdout.write(JSON.stringify(await run()) + "\n");
