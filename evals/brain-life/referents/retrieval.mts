// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { common, words } from "@omnesis/gateway/src/brain/knowledge/orientation-openings.js";
import type { OrientationCandidate } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";
import type { VectorBank } from "../archive/vectors.mjs";
import type { Archive } from "./fixture.mjs";
import type { Hint } from "./boundaries.mjs";

function cosine(a: Float32Array, b: Float32Array) {
  let aa = 0,
    bb = 0,
    ab = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    aa += x * x;
    bb += y * y;
    ab += x * y;
  }
  return ab / Math.sqrt(aa * bb);
}
type Feature = {
  text: string;
  terms: Set<string>;
  body: number;
  positive?: number;
  negative?: number;
};
export type Index = Map<string, Feature>;

// Compute expensive features outside the scripted turn. No background
// worker or external service runs inside the reader. Treat these times
// as the cost of using a warm index with an already embedded question.
export async function index(
  bank: VectorBank,
  pages: Archive["pages"],
  question: string,
  labels: Hint[],
) {
  const data = pages.flatMap(({ facts }, i) =>
    facts.map((text, j) => ({ text, ref: "wiki:chapter" + i + "#claim:s" + j })),
  );
  const v = await bank.embed(data.map((d) => d.text));
  const [q, ...values] = await bank.warm([
    question,
    ...labels.flatMap((t) => [t.answers, t.missing]),
  ]);
  if (!q) throw Error("No question vector");
  const features: Index = new Map();
  data.forEach(({ ref, text }, i) => {
    const key = labels.findIndex((t) => t.ref === ref && text === t.text);
    const raw = { text, terms: words(text), body: cosine(q, v[i]!) };
    features.set(
      ref,
      key < 0
        ? raw
        : {
            ...raw,
            positive: cosine(q, values[2 * key]!),
            negative: cosine(q, values[2 * key + 1]!),
          },
    );
  });
  return features;
}

// A forecast is never sufficient on its own. Only live, verified,
// independent observations in the gateway's shortlist can be returned.
// Even a reused reference needs its own exact text.
export function candidates(entries: OrientationCandidate[], table: Index, question: string) {
  const query = words(question);
  return entries.flatMap((row) => {
    if (row.kind !== "fact" || !row.subject) return [];
    const item = table.get(row.subject);
    if (!item || item.text !== row.text) return [];
    const hits = common(item.terms, query);
    return [
      {
        row,
        body: item.body,
        positive: item.positive,
        negative: item.negative,
        hits,
        coverage: hits / Math.max(1, query.size),
      },
    ];
  });
}
export type Choice = ReturnType<typeof candidates>[number];

// Contrast compares a question a record can answer to one it cannot.
// The other arms isolate the benefit of the generated key, body agreement,
// confidence cutoffs and the boundary question.
export const methods = [
  "none",
  "terms",
  "body",
  "confidentBody",
  "forecast",
  "agreement",
  "contrast",
  "near",
] as const;
export type Method = (typeof methods)[number];

export function select(pool: Choice[], method: Method) {
  if (method === "none") return;
  const score = (c: Choice) => {
    if (method === "terms") return c.hits;
    if (method === "body" || method === "confidentBody") return c.body;
    return c.positive;
  };
  const ranked = pool
    .flatMap((item) => {
      const n = score(item);
      return n === undefined ? [] : [{ item, n }];
    })
    .sort((a, b) => b.n - a.n);
  const first = ranked[0];
  if (!first) return;
  const { item, n } = first;
  const rival = ranked[1]?.n ?? 0;
  if (n <= rival) return;
  if (method === "terms")
    return n >= 4 && item.coverage >= 0.75 && n >= rival + 2 ? item : undefined;
  if (method === "body" || method === "forecast") return item;
  if (method === "confidentBody") return n >= 0.8 && n - rival >= 0.05 ? item : undefined;
  if (item.body < 0.72 || pool.some((p) => p !== item && p.body >= item.body)) return;
  if (method === "agreement") return n - rival >= 0.06 ? item : undefined;
  if (item.negative === undefined) return;
  const margin = n - Math.max(rival, item.negative);
  if (method === "near") return n >= 0.925 && margin >= 0.025 ? item : undefined;
  return margin >= 0.06 ? item : undefined;
}
