// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { fit, recommend } from "./fit.mjs";
import { choices, type Input } from "./margins.mjs";

const id = z.string().min(1);
const nat = z.number().int().nonnegative();
const assignment = z.strictObject({
  id,
  book: id,
  mode: z.enum(["ordinary", "short", "busy"]),
  opened: z.array(id),
  bytes: nat,
});
const input = z.strictObject({
  id,
  question: id,
  gate: id,
  title: id.nullable(),
  pageId: id.nullable(),
  headerBytes: nat,
  budgetUnits: nat,
  candidates: z
    .array(
      z.strictObject({
        doc: id,
        claimId: id,
        section: z.string(),
        claim: id,
        body: id,
        heading: z.string().nullable(),
        units: nat,
        bytes: nat,
      }),
    )
    .max(16),
});
const gold = z.strictObject({
  id,
  kind: id,
  page: id.nullable(),
  need: z.array(id),
  quotes: z.array(id),
});
function load<T extends z.ZodType>(dir: string, name: string, schema: T) {
  return readFileSync(join(dir, name + ".jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((s) => schema.parse(JSON.parse(s)));
}

const development = ["d", "e", "f", "g", "h", "i", "ink"];
const holdout = ["dune", "pool"];
export function read(dir: string, books: string[]) {
  const jobs = load(dir, "assignment", assignment);
  const x = load(dir, "candidates", input);
  const y = load(dir, "gold", gold);
  if (
    new Set(jobs.map((j) => j.id)).size !== jobs.length ||
    x.length !== jobs.length ||
    y.length !== jobs.length
  )
    throw Error("Assignment count");
  return jobs.flatMap(({ id, mode, book, opened, bytes }, i) => {
    if (!books.includes(book)) return [];
    const v = x[i]!,
      key = y[i]!;
    if (id !== v.id || id !== key.id || key.need.length !== key.quotes.length)
      throw Error("Assignment alignment");
    if (
      v.candidates.some((c) =>
        key.need.some((doc, j) => c.doc === doc && !c.body.includes(key.quotes[j]!)),
      )
    )
      throw Error("Incorrect evidence");
    if (
      v.budgetUnits !== 1500 ||
      v.headerBytes !== 300 ||
      new Set(key.need).size !== key.need.length ||
      new Set(opened).size !== opened.length
    )
      throw Error("Invalid budget or repeated document");
    if (opened.some((doc) => !v.candidates.some((c) => c.doc === doc)))
      throw Error("Opening outside subject");
    if (v.pageId !== null && v.pageId !== key.page) throw Error("Wrong subject");
    // Construct and score all legal sets before the answer key chooses
    // the correct outcome. An unreachable key trains the abstention.
    const sample: Input = {
      gate: v.gate,
      question: v.question,
      title: v.title,
      headerBytes: v.headerBytes,
      budgetUnits: v.budgetUnits,
      candidates: v.candidates.map(({ doc, section, claim, body, units, bytes }) => ({
        doc,
        section,
        claim,
        body,
        units,
        bytes,
      })),
    };
    const options = choices(sample);
    const target = Math.max(
      0,
      options.findIndex(
        (o) => o.ids.length === key.need.length && key.need.every((doc) => o.ids.includes(doc)),
      ),
    );
    return [{ id, book, mode, options, target, key, opened, bytes, sample }];
  });
}
type Row = ReturnType<typeof read>[number];

// Fit on neighborhoods of different sizes. Draw extra topic competitors
// from this training book only. For each supported set remove one needed
// member and keep a separate, deliberately unanswerable example.
function perturb(book: Row[]) {
  const byDoc = new Map<string, Input["candidates"][number]>();
  for (const r of book)
    for (const c of r.sample.candidates) if (!byDoc.has(c.doc)) byDoc.set(c.doc, c);
  const pool = [...byDoc.values()].map((item) => ({
    item,
    terms: bag(item.claim + " " + item.body),
  }));
  function bag(text: string) {
    return new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  }
  return book
    .filter((r) => r.options.length > 1)
    .flatMap(({ sample, key }) => {
      const qs = bag(sample.question);
      const seen = new Set(sample.candidates.map((r) => r.doc));
      const extra = pool
        .filter((x) => !seen.has(x.item.doc))
        .map((x) => ({ item: x.item, score: [...qs].filter((t) => x.terms.has(t)).length }))
        .sort((a, b) => b.score - a.score || a.item.body.localeCompare(b.item.body, "en"))
        .slice(0, Math.max(0, Math.min(6, 16 - sample.candidates.length)))
        .map((x) => x.item);
      const larger = sample.candidates.concat(extra);
      const variant = (candidates: Input["candidates"], complete: boolean) => {
        const options = choices({ ...sample, candidates });
        const target = complete
          ? Math.max(
              0,
              options.findIndex(
                (r) => r.ids.length === key.need.length && r.ids.every((d) => key.need.includes(d)),
              ),
            )
          : 0;
        return { options, target };
      };
      return [
        variant(larger, true),
        ...key.need.slice(0, 1).map((id) =>
          variant(
            larger.filter((x) => x.doc !== id),
            false,
          ),
        ),
      ];
    });
}

function predict(rows: Row[], w: readonly number[], charge: number) {
  return rows.map((r) => ({ ...r, ...recommend(r.options, w, charge) }));
}
type Forecast = ReturnType<typeof predict>[number];
export function summarize(rows: Forecast[], threshold: number | "original") {
  const s = {
    total: rows.length,
    answerable: 0,
    possible: 0,
    complete: 0,
    opened: 0,
    partial: 0,
    wrong: 0,
    missing: 0,
    needed: 0,
    docs: 0,
    bytes: 0,
  };
  for (const r of rows) {
    const keep = threshold === "original" || r.score >= threshold;
    const ids = threshold === "original" ? r.opened : keep ? r.pick.ids : [];
    const need = r.key.need;
    if (need.length) s.answerable++;
    if (r.target) s.possible++;
    if (!ids.length) continue;
    s.bytes += threshold === "original" ? r.bytes : r.pick.bytes;
    s.docs += ids.length;
    s.opened++;
    const have = need.filter((d) => ids.includes(d)).length;
    s.needed += have;
    if (!need.length) s.missing++;
    else if (have === need.length) s.complete++;
    else if (have) s.partial++;
    else s.wrong++;
  }
  return s;
}

// One fixed operating point. Equal-byte selection is an offline
// frontier ordered by scores only. It cannot decide an online budget.
const ridge = 0.5;
const second = 0.05;
const threshold = 0.6;
function fitOnce(training: Row[]) {
  const augmented = development.flatMap((b) => perturb(training.filter((r) => r.book === b)));
  return fit([...training, ...augmented], ridge);
}

function report(rows: Forecast[]) {
  const original = summarize(rows, "original");
  const model = summarize(rows, threshold);
  const ordered = rows.filter((r) => r.pick.ids.length).sort((a, b) => b.score - a.score);
  let used = 0,
    count = 0;
  for (let i = 0; i < ordered.length;) {
    let j = i;
    while (j < ordered.length && ordered[j]!.score === ordered[i]!.score)
      used += ordered[j++]!.pick.bytes;
    if (used > original.bytes) break;
    count = i = j;
  }
  // Keep the denominator, including ineligible subjects and whole tie groups.
  const keep = new Set(ordered.slice(0, count));
  const matched = summarize(
    rows.map((r) => ({ ...r, score: keep.has(r) ? 1 : 0 })),
    1,
  );
  return { original, model, matched, ungated: summarize(rows, 0) };
}

function time(rows: Row[], weights: readonly number[]) {
  const samples: number[] = [];
  const active = rows.filter((r) => r.options.length > 1);
  if (!active.length) throw Error("No eligible questions");
  let count = 0;
  for (let i = 0; i < 25; i++) {
    for (const r of active) {
      const start = performance.now();
      const choice = recommend(choices(r.sample), weights, second);
      if (i >= 5) {
        samples.push(performance.now() - start);
        count += Number(choice.score >= threshold);
      }
    }
  }
  samples.sort((a, b) => a - b);
  return {
    active: active.length,
    n: samples.length,
    accepted: count,
    p50: samples[Math.ceil(samples.length * 0.5) - 1],
    p95: samples[Math.ceil(samples.length * 0.95) - 1],
  };
}

function run(action: string, short: string, long: string) {
  const train = [...read(short, development.slice(0, 6)), ...read(long, ["ink"])].filter(
    (r) => r.mode === "ordinary",
  );
  if (
    train.length !== 600 ||
    development.some(
      (book) => train.filter((r) => r.book === book).length !== (book === "ink" ? 60 : 90),
    )
  )
    throw Error("Incomplete development");
  if (action === "develop") {
    const ink = train.filter((r) => r.book === "ink");
    const folds = [...new Set(ink.map((r) => r.key.page))];
    const cv = folds.flatMap((page) =>
      predict(
        ink.filter((r) => r.key.page === page),
        fitOnce(train.filter((r) => r.book !== "ink" || r.key.page !== page)),
        second,
      ),
    );
    return { development: report(cv) };
  }
  if (action !== "compare") throw Error("Use develop or compare with two candidate exports");
  const w = fitOnce(train);
  const test = read(long, holdout);
  if (
    test.length !== 360 ||
    holdout.some((book) =>
      ["ordinary", "short", "busy"].some(
        (mode) => test.filter((r) => r.book === book && r.mode === mode).length !== 60,
      ),
    )
  )
    throw Error("Incomplete comparison");
  const forecast = predict(test, w, second);
  const ordinary = forecast.filter((r) => r.mode === "ordinary");
  return {
    ordinary: report(ordinary),
    books: Object.fromEntries(
      holdout.map((book) => [book, report(ordinary.filter((r) => r.book === book))]),
    ),
    shorter: report(forecast.filter((r) => r.mode === "short")),
    busy: report(forecast.filter((r) => r.mode === "busy")),
    timing: time(ordinary, w),
  };
}
if (import.meta.main) {
  const [action, short, long, ...extra] = process.argv.slice(2);
  if (!action || !short || !long || extra.length) throw Error("Use action and two exports");
  process.stdout.write(JSON.stringify(run(action, short, long)) + "\n");
}
