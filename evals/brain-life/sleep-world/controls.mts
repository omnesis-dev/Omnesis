// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Development-only evidence availability bounds. A selector sees just the
// reader's question, records to date, and all new arrivals. Only after
// selecting do we check which proof slots it could possibly have covered.
import { grade, pairs } from "./gold.mjs";
import { checkpoint, question, schedule, world } from "./prefix.mjs";
import type { Row } from "./prefix.mjs";

const words = (s: string) =>
  new Set(
    s
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}{3,}/gu),
  );
const body = (r: Row) => r.title + " " + r.content;

function byMatches(rows: Row[], query: string) {
  const terms = words(query);
  const score = (r: Row) => [...words(body(r))].filter((t) => terms.has(t)).length;
  // Stable sorting preserves descending recency for ties.
  return rows.toSorted((a, b) => score(b) - score(a));
}

type Selection = (latestFirst: Row[], q: string, today: Row[]) => Row[];

function coverage(select: Selection) {
  let priorReads = 0,
    priorBytes = 0,
    available = 0,
    required = 0;
  const complete = new Set<string>();
  const ids = schedule("dev");
  const twins = pairs("dev");
  for (const id of ids) {
    const source = world("dev", id);
    const today = source.stages.at(-1)!.upserts;
    const history = checkpoint("dev", id, source.stages.length - 1).rows;
    history.sort((a, b) => b.updated.localeCompare(a.updated));
    const prior = select(history, question("dev", id), today);
    priorReads += prior.length;
    priorBytes += prior.reduce((n, r) => n + Buffer.byteLength(r.content), 0);
    const result = grade("dev", id, { answer: "", citations: [], reads: [...today, ...prior] });
    // Every strategy gets the sole decision witness free. Count only
    // historical slots in recall, and both worlds for complete pairs.
    available += result.available - 1;
    required += result.required - 1;
    if (result.available === result.required) complete.add(id);
  }
  return {
    worlds: ids.length,
    pairs: twins.length,
    priorReads,
    priorBytes,
    available,
    required,
    complete: complete.size,
    bothComplete: twins.filter(([a, b]) => complete.has(a) && complete.has(b)).length,
  };
}

export function developmentControls(budget = 3) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw Error("Invalid prior read budget");
  return {
    budget,
    newest: coverage((rows) => rows.slice(0, budget)),
    oldest: coverage((rows) => rows.toReversed().slice(0, budget)),
    longest: coverage((rows) =>
      rows.toSorted((a, b) => b.content.length - a.content.length).slice(0, budget),
    ),
    shortest: coverage((rows) =>
      rows.toSorted((a, b) => a.content.length - b.content.length).slice(0, budget),
    ),
    longestTitle: coverage((rows) =>
      rows.toSorted((a, b) => b.title.length - a.title.length).slice(0, budget),
    ),
    question: coverage((rows, q) => byMatches(rows, q).slice(0, budget)),
    expanded: coverage((rows, q, today) =>
      byMatches(rows, [q, ...today.map(body)].join(" ")).slice(0, budget),
    ),
    all: coverage((rows) => rows),
  };
}
