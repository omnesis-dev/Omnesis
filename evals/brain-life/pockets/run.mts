// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { isolate } from "../gateway.mjs";
import { hash } from "../interpretations/world.mjs";
import { chapters, history, requests } from "./cases.mjs";
import { compare, routes, type Row } from "./play.mjs";
import { gain, log, oracle, select, trainFull, trainOne, type Tree } from "./policy.mjs";

const methods = [...routes, "opening", "simple", "bandit", "full", "oracle"] as const;
type Method = (typeof methods)[number];
export function grade(rows: Row[], bandit: Tree, full: Tree) {
  function step(r: Row, method: Method) {
    switch (method) {
      case "opening":
        return r.ready;
      case "simple":
        return r.hints[0] ? r.direct : r.hints[2] ? r.wiki : r.guided;
      case "bandit":
        return r[select(bandit, r.hints)];
      case "full":
        return r[select(full, r.hints)];
      case "oracle":
        return r[oracle(r)];
      default:
        return r[method];
    }
  }
  const sum = (fn: (r: Row) => number) => rows.reduce((n, r) => n + fn(r), 0);
  const stats = methods.map((name) => {
    const gather = (fn: (x: Row["ready"], r: Row) => number) => sum((r) => fn(step(r, name), r));
    const count = (kind: string) => gather((x, r) => (r.kind === kind ? x.complete : 0));
    return {
      name,
      complete: gather((x) => x.complete),
      direct: count("direct"),
      indirect: count("indirect"),
      ambiguous: count("ambiguous"),
      new: gather((x, r) => Number(x.complete > r.direct.complete)),
      lost: gather((x, r) => Number(x.complete < r.direct.complete)),
      covered: gather((x) => x.covered),
      extra: gather((x) => x.extra),
      missingOpens: gather((x, r) => (r.need ? 0 : Number(x.originals > 0))),
      calls: gather((x) => x.calls),
      searches: gather((x) => x.searches),
      documents: gather((x) => x.originals + x.pages),
      bytes: gather((x) => x.bytes),
      combined: gather((x) => x.combined),
      totalBytes: gather((x, r) => r.context + (name === "opening" ? 0 : r.ready.bytes) + x.bytes),
      score: Number(gather((x) => gain(x)).toFixed(3)),
    };
  });
  return {
    questions: rows.length,
    answerable: sum((r) => Number(r.need > 0)),
    coverage: sum((r) => r.need),
    context: sum((r) => r.context),
    initialFetches: sum((r) => r.fetches),
    stats,
  };
}

// Fail if a later request or an indexed item repeats an earlier one,
// regardless of case, spacing, punctuation or canonical composition.
export function banks() {
  const seen = new Map<string, string>();
  return ["a", "b", "c"].map((file) => {
    const rows = chapters(
      JSON.parse(readFileSync(new URL("episodes-" + file + ".json", import.meta.url), "utf8")),
    );
    const h = history(rows),
      questions = requests(rows);
    for (const s of [
      ...h.pages.map((p) => p.title),
      ...[...h.rows.values()].map((r) => r.body),
      ...questions.map((r) => r.q),
    ]) {
      const x = s
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}]/gu, "");
      if (!x || (seen.has(x) && seen.get(x) !== file))
        throw Error("Repeated content across libraries");
      seen.set(x, file);
    }
    return { h, questions };
  });
}

// This diagnostic was specified after reading the primary comparison.
// Vary which training action was seen, fixing stories and test outcomes.
export function sensitivity(train: Row[], later: Row[], full: Tree) {
  const byName = (rows: Row[], t: Tree, name: Method) =>
    grade(rows, t, full).stats.find((r) => r.name === name)!;
  const samples = Array.from({ length: 64 }, (_, i) => {
    const bandit = trainOne(
      train.map((r) => log(i ? { ...r, random: hash("assignment/" + i + "/" + r.random) } : r)),
    );
    return byName(later, bandit, "bandit");
  });
  const original = trainOne(train.map(log));
  const range = (read: (x: (typeof samples)[number]) => number) => {
    const xs = samples.map(read).sort((a, b) => a - b);
    return [xs[0], (xs[31]! + xs[32]!) / 2, xs.at(-1)];
  };
  const comparisons = [...routes, "simple" as const].map((name) => {
    const rival = byName(later, original, name);
    const byStory = [...Map.groupBy(later, (r) => r.id).values()].map(
      (story) => byName(story, original, "bandit").score - byName(story, original, name).score,
    );
    return {
      name,
      wins: byStory.filter((d) => d > 0).length,
      losses: byStory.filter((d) => d < 0).length,
      betterSamples: samples.filter((r) => r.score > rival.score).length,
    };
  });
  return {
    comparisons,
    complete: range((t) => t.complete),
    bytes: range((t) => t.bytes),
    score: range((t) => t.score),
    noLoss: samples.filter((t) => !t.lost).length,
  };
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("Expected no arguments");
  const restore = isolate();
  try {
    const lives = banks();
    const play = (i: number) => compare(lives[i]!.h, lives[i]!.questions);
    const early = [...(await play(0)), ...(await play(1))];
    const bandit = trainOne(early.map(log)),
      full = trainFull(early);
    const report = (rows: Row[]) => grade(rows, bandit, full);
    const later = await play(2);
    process.stdout.write(
      JSON.stringify({
        bandit,
        full,
        development: report(early),
        later: report(later),
        sensitivity: sensitivity(early, later, full),
      }) + "\n",
    );
  } finally {
    restore();
  }
}
