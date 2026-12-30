// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Offline selection study for small fictional notebooks. No model in tests.
import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { MODEL } from "../gateway.mjs";
import { argumentsFor } from "../manual-replay.mjs";
import { syntheticEmbeddings } from "../synthetic-embeddings.mjs";
import { sha } from "./selection.mjs";
import { banks, histories, readingProtocol } from "./surprise.mjs";
import type { Scene } from "./trial.mjs";

type Vector = readonly number[];
type Row = Scene["records"][number];
type Embeddings = Map<string, Vector>;
type Session = ReturnType<typeof argumentsFor>;
const sentence = new Intl.Segmenter("und", { granularity: "sentence" });
function units(r: Row) {
  return [
    r.title + "\n" + r.body,
    ...Array.from(sentence.segment(r.body), (s) => s.segment.trim()).filter(Boolean),
  ];
}
function fingerprint(r: Row) {
  return sha(r.title + "\n" + r.body);
}

export async function loadVectors(
  session: Session,
  scenes: Scene[],
  rules = readingProtocol(banks.parse(session.bank), "signal"),
  extra: string[] = [],
) {
  const strings = [
    ...new Set([...scenes.flatMap((s) => s.records.flatMap(units)), ...extra]),
  ].sort();
  const hash = sha(JSON.stringify([rules, MODEL, strings]));
  const file = join(session.root, "local.json");
  if (session.mode === "dry") {
    const embed = syntheticEmbeddings();
    const vectors: number[][] = [];
    const clock = performance.now();
    for (let i = 0; i < strings.length; i += 16)
      vectors.push(...(await embed(strings.slice(i, i + 16))));
    writeFileSync(
      file,
      JSON.stringify({ hash, vectors, ms: Math.round(performance.now() - clock) }),
      { flag: "wx", mode: 0o600 },
    );
  }
  if (!lstatSync(file).isFile()) throw Error("Expected a regular local cache");
  const { vectors, ms } = z
    .strictObject({
      hash: z.literal(hash),
      ms: z.int().nonnegative(),
      vectors: z.array(z.array(z.number()).length(1024)).length(strings.length),
    })
    .parse(JSON.parse(readFileSync(file, "utf8")));
  const index: Embeddings = new Map();
  for (const [i, s] of strings.entries()) {
    const v = vectors[i]!;
    const length = Math.hypot(...v);
    if (!(length > 0)) throw Error("Zero vector");
    index.set(
      s,
      v.map((x) => x / length),
    );
  }
  return {
    index,
    measure: {
      model: MODEL,
      strings: strings.length,
      ms,
      hash: sha(JSON.stringify(vectors)),
      floatBytes: 4 * 1024 * strings.length,
    },
  };
}

const sim = (a: Vector, b: Vector) => a.reduce((s, x, i) => s + x * b[i]!, 0);
const mean = (ns: number[]) => ns.reduce((s, x) => s + x, 0) / ns.length;
function pair(a: Vector[], b: Vector[]) {
  return mean(a.map((v) => Math.max(...b.map((w) => sim(v, w)))));
}
const words = (s: string) => new Set(s.toLocaleLowerCase("und").match(/[\p{L}\p{N}]{2,}/gu) ?? []);
function rarity(records: Row[]) {
  const [now, ...past] = records
    .toSorted((a, b) => a.hours - b.hours)
    .map((row) => ({ row, words: words(row.title + "\n" + row.body) }));
  return new Map(
    past.map(({ row, words }) => [
      row,
      [...words]
        .filter((w) => now!.words.has(w))
        .reduce(
          (t, w) =>
            t + Math.log((past.length + 1) / (1 + past.filter((p) => p.words.has(w)).length)),
          0,
        ),
    ]),
  );
}
export function earlierByWords(records: Row[]) {
  const score = rarity(records);
  return [...score.keys()].sort(
    (a, b) => score.get(b)! - score.get(a)! || fingerprint(a).localeCompare(fingerprint(b)),
  );
}
const methods = ["recent", "words", "whole", "margin", "parts", "focus", "blend"] as const;
type Method = (typeof methods)[number];
export function rank(records: Row[], index: Embeddings) {
  if (records.length < 3) throw Error("Insufficient history");
  const sorted = records.toSorted((a, b) => a.hours - b.hours);
  const [latest, ...past] = sorted.map((r) => {
    const strings = units(r);
    const [full, ...parts] = strings.map((s) => {
      const v = index.get(s);
      if (!v) throw Error("Missing embedding");
      return v;
    });
    return { r, full: full!, parts, tie: fingerprint(r) };
  });
  const lexical = rarity(records);
  const rows = past.map((item) => {
    const rest = past.filter((p) => p !== item);
    const whole = sim(latest!.full, item.full);
    const parts = pair(latest!.parts, item.parts);
    const adjusted = parts - mean(rest.map((p) => pair(p.parts, item.parts))) / 2;
    return {
      row: item.r,
      tie: item.tie,
      scores: {
        recent: -item.r.hours,
        words: lexical.get(item.r)!,
        whole,
        margin: whole - mean(rest.map((p) => sim(item.full, p.full))) / 2,
        parts,
        focus: adjusted,
        blend: 0,
      },
    };
  });
  const order = (m: Method) =>
    rows.toSorted((a, b) => b.scores[m] - a.scores[m] || a.tie.localeCompare(b.tie));
  // Rank fusion keeps cosine similarity, word overlap and historical
  // distinctiveness on comparable scales without learning thresholds.
  for (const method of ["words", "margin", "focus"] as const) {
    const sorted = order(method);
    for (const item of rows)
      item.scores.blend +=
        1 / (2 + sorted.findIndex((i) => i.scores[method] === item.scores[method]));
  }
  return (m: Method) => order(m).map((item) => item.row);
}

async function select(session: Session) {
  const cases = histories(banks.parse(session.bank));
  const { index, measure } = await loadVectors(session, cases);
  const lookup = cases.map((s) => ({ s, select: rank(s.records, index) }));
  const relevant = lookup.filter(({ s }) => s.pairs.length);
  const scores = Object.fromEntries(
    methods.map((m) => {
      const orders = relevant.map(
        ({ s, select }) => 1 + select(m).findIndex((d) => s.pairs[0]!.includes(d.id)),
      );
      if (orders.includes(0)) throw Error("Missing key");
      const quiet = lookup.filter(({ s }) => !s.pairs.length);
      const both = quiet.filter(
        ({ select }, i) =>
          orders[i]! <= 2 &&
          select(m)
            .slice(0, 2)
            .some((d) => relevant[i]!.s.pairs[0]!.includes(d.id)),
      ).length;
      return [m, { top: [1, 2, 3, 4].map((k) => orders.filter((n) => n <= k).length), both }];
    }),
  );
  return { lookup, stats: { bank: session.bank, measure, scores } };
}
if (import.meta.main) {
  const session = argumentsFor(["p", "q", "r", "s", "t", "u"] as const);
  if (session.mode === "--manual-gpt-6-luna") throw Error("Ranking uses only local vectors");
  const { stats } = await select(session);
  process.stdout.write(JSON.stringify(stats) + "\n");
}
