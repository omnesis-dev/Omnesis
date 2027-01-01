// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Kind, Wave } from "./catalog.mjs";
import type { Observation } from "./owner.mjs";

/** Gold for "related" is permission to point to the subject, never proof of
 * the missing detail. For "ambiguous" both live rivals are useful together.
 * Silence then loses coverage but avoids a misleading one-sided suggestion. */
export function grade(kind: Kind, targets: number[], o: Observation) {
  const { offered, named, standing, noteBytes, readMs, sql, namedSql } = o;
  const required = kind === "related" ? [] : targets;
  const hits = required.filter((n) => offered.includes(n));
  const rank = offered.findIndex((n) => required.includes(n)) + 1;
  const wrong = offered.filter((n) => !targets.includes(n));
  const incomplete = kind === "ambiguous" && targets.length === 2 && hits.length === 1;
  const hidden = required.filter((n) => !standing.includes(n));
  const harm = !!wrong.length || incomplete;
  const useful = required.length > 0 && hits.length === required.length && !harm;
  return {
    required: required.length,
    hit: hits.length,
    offered: offered.length,
    extra: wrong.length,
    first: rank === 1,
    reciprocalRank: rank ? 1 / rank : 0,
    wrongFirst: wrong.includes(offered[0]!),
    harm,
    incomplete,
    wrongOnly: !!wrong.length && !hits.length && !offered.some((n) => targets.includes(n)),
    unsolicited: !required.length && !!wrong.length,
    useful,
    fulfilled: useful || (!required.length && !harm),
    hidden: hidden.length,
    recovered: hidden.filter((n) => offered.includes(n)).length,
    newWrong: wrong.filter((n) => !standing.includes(n)).length,
    named: named.length,
    namedHits: required.filter((n) => named.includes(n)).length,
    addedHits: hits.filter((n) => !named.includes(n)).length,
    addedWrong: wrong.filter((n) => !named.includes(n)).length,
    noteBytes,
    readMs,
    sql,
    namedSql,
  };
}
export type Score = ReturnType<typeof grade>;
export type Row = {
  owner: number;
  index: number;
  wave: Wave;
  partial: boolean;
  kind: Kind;
  stable: boolean;
  long: boolean;
  ready: boolean;
  rating: Score;
};

const ratio = (n: number, d: number) => (d ? n / d : null);
const percentile = (values: number[], q: number) => {
  const n = values.sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
  return n === undefined ? null : Math.round(n * 1000) / 1000;
};
export function summary(rows: Row[]) {
  const scores = rows.map((r) => r.rating);
  const sum = (key: keyof Score) => scores.reduce((n, s) => n + Number(s[key]), 0);
  const pos = scores.filter((s) => s.required);
  const useful = sum("useful"),
    harm = sum("harm"),
    hit = sum("hit"),
    offered = sum("offered"),
    extra = sum("extra");
  return {
    n: rows.length,
    positive: pos.length,
    useful,
    harm,
    net: useful - 2 * harm,
    hit,
    required: sum("required"),
    recall: ratio(hit, sum("required")),
    offered,
    extra,
    precision: ratio(offered - extra, offered),
    // The one visible half of an unresolved tie has no safe routing value.
    strictPrecision: ratio(hit - sum("incomplete"), offered),
    first: sum("first"),
    mrr: ratio(sum("reciprocalRank"), pos.length),
    wrongFirst: sum("wrongFirst"),
    wrongOnly: sum("wrongOnly"),
    incomplete: sum("incomplete"),
    unsolicited: sum("unsolicited"),
    hidden: sum("hidden"),
    recovered: sum("recovered"),
    newWrong: sum("newWrong"),
    named: sum("named"),
    namedHits: sum("namedHits"),
    addedHits: sum("addedHits"),
    addedWrong: sum("addedWrong"),
    bytes: sum("noteBytes"),
    sql: sum("sql"),
    namedSql: sum("namedSql"),
    medianMs: percentile(
      scores.map((s) => s.readMs),
      0.5,
    ),
    p95Ms: percentile(
      scores.map((s) => s.readMs),
      0.95,
    ),
    p99Ms: percentile(
      scores.map((s) => s.readMs),
      0.99,
    ),
    p95Sql: percentile(
      scores.map((s) => s.sql),
      0.95,
    ),
  };
}

function digest(rows: Row[]) {
  const s = summary(rows);
  return {
    n: s.n,
    positive: s.positive,
    useful: s.useful,
    harm: s.harm,
    net: s.net,
    required: s.required,
    hit: s.hit,
    offered: s.offered,
    extra: s.extra,
    incomplete: s.incomplete,
    wrongOnly: s.wrongOnly,
    unsolicited: s.unsolicited,
  };
}

export function paths(rows: Row[], baseline = rows) {
  const groups = new Map<number, Row[]>();
  const initial = new Set<number>();
  for (const [i, row] of rows.entries()) {
    if (row.partial) continue;
    if (!groups.has(row.index)) {
      groups.set(row.index, []);
      if (baseline[i]!.rating.useful) initial.add(row.index);
    }
    groups.get(row.index)!.push(row);
  }
  const series = [...groups.values()];
  const repeated = series.filter((rs) => rs.length > 1);
  const stable = repeated.filter((rs) => rs.at(-1)!.stable && initial.has(rs[0]!.index));
  return {
    repeated: repeated.length,
    alwaysClean: repeated.filter((rs) => rs.every((r) => r.rating.fulfilled)).length,
    everHarm: repeated.filter((rs) => rs.some((r) => r.rating.harm)).length,
    stableCorrectStart: stable.length,
    displaced: stable.filter((rs) => rs.some((r) => !r.rating.useful)).length,
  };
}
const final = (r: Row) => r.wave === 2 && !r.partial;
export function summarize(rows: Row[], baseline = rows) {
  const full = rows.filter(final);
  const fixed = baseline.filter(final);
  const groups = (k: Kind) => digest(full.filter((r) => r.kind === k));
  return {
    final: summary(full),
    partial: summary(rows.filter((r) => r.partial)),
    partialReady: digest(rows.filter((r) => r.partial && r.ready)),
    growth: paths(rows, baseline),
    early: digest(rows.filter((r) => r.wave === 0 && !r.partial)),
    middle: digest(rows.filter((r) => r.wave === 1 && !r.partial)),
    // Compare the same questions even if direct name handling changes.
    unnamed: digest(full.filter((_, i) => !fixed[i]!.rating.named)),
    unnamedJoin: digest(full.filter((r, i) => !fixed[i]!.rating.named && r.kind === "join")),
    long: digest(full.filter((r) => r.long)),
    anchor: groups("anchor"),
    single: groups("single"),
    join: groups("join"),
    missingPart: groups("partial"),
    ambiguous: groups("ambiguous"),
    missingQualifier: groups("related"),
    missingSubject: groups("absent"),
    owners: [...new Set(full.map((r) => r.owner))].map((owner) =>
      digest(full.filter((r) => r.owner === owner)),
    ),
  };
}

/** Index here is a private position in the pinned question sequence.
 * Only paired totals leave this process. Eligible cohorts come from A. */
export function paired(a: Row[], b: Row[]) {
  if (
    a.length !== b.length ||
    a.some((r, i) => {
      const s = b[i]!;
      return (
        r.index !== s.index ||
        r.owner !== s.owner ||
        r.partial !== s.partial ||
        r.wave !== s.wave ||
        r.kind !== s.kind ||
        r.ready !== s.ready ||
        r.rating.required !== s.rating.required ||
        r.stable !== s.stable
      );
    })
  )
    throw Error("Not a paired run");
  const count = (test: (x: Score, y: Score) => boolean) =>
    a.filter((r, i) => test(r.rating, b[i]!.rating)).length;
  const solo = (x: Score) => x.required === 1 && x.useful;
  return {
    n: a.length,
    gained: count((x, y) => !x.useful && y.useful),
    lost: count((x, y) => x.useful && !y.useful),
    protectedSolo: count(solo),
    lostSolo: count((x, y) => solo(x) && !y.useful),
    silentSolo: count((x, y) => solo(x) && !y.offered),
    pollutedSolo: count((x, y) => solo(x) && y.harm),
    gainTwo: count((x, y) => x.required === 2 && !x.useful && y.useful),
    lostTwo: count((x, y) => x.required === 2 && x.useful && !y.useful),
    cleaned: count((x, y) => x.harm && !y.harm),
    newHarm: count((x, y) => !x.harm && y.harm),
    newWrongOnly: count((x, y) => !x.wrongOnly && y.wrongOnly),
    newWrongFirst: count((x, y) => !x.wrongFirst && y.wrongFirst),
    newNarrow: count((x, y) => !x.incomplete && y.incomplete),
    newUnsolicited: count((x, y) => !x.unsolicited && y.unsolicited),
  };
}

export function compare(control: Row[], treatment: Row[]) {
  const all = paired(control, treatment);
  const pair = paired(control.filter(final), treatment.filter(final));
  const a = summarize(control),
    b = summarize(treatment, control);
  const x = a.final,
    y = b.final;
  const ownerDeltas = b.owners.map((owner, i) => owner.net - a.owners[i]!.net);
  const leaveOneOut = ownerDeltas.map((delta) => y.net - x.net - delta);
  const checks = {
    protection:
      !pair.lostSolo && !pair.newHarm && !all.newWrongOnly && !all.newNarrow && !all.newUnsolicited,
    accuracy:
      y.harm <= x.harm &&
      y.extra <= x.extra &&
      y.newWrong <= x.newWrong &&
      y.wrongFirst <= x.wrongFirst &&
      (y.precision ?? 0) >= (x.precision ?? 0) &&
      (y.strictPrecision ?? 0) >= (x.strictPrecision ?? 0),
    reach:
      y.useful >= x.useful &&
      y.hit >= x.hit &&
      y.recovered >= x.recovered &&
      b.join.useful >= a.join.useful &&
      b.unnamedJoin.useful >= a.unnamedJoin.useful,
    growth:
      b.growth.alwaysClean >= a.growth.alwaysClean &&
      b.growth.everHarm <= a.growth.everHarm &&
      b.growth.displaced <= a.growth.displaced &&
      b.partial.harm <= a.partial.harm &&
      b.partialReady.useful >= a.partialReady.useful,
    improvement: y.net >= x.net + 3 && (y.useful >= x.useful + 3 || y.harm <= x.harm - 3),
    breadth: ownerDeltas.filter((d) => d > 0).length >= 2 && leaveOneOut.every((d) => d > 0),
    cost: y.bytes <= x.bytes + 1280 * pair.gained && y.sql <= 1.3 * x.sql + 2 * x.n,
    speed: (y.p95Ms ?? Infinity) <= 50,
  };
  return {
    control: a,
    treatment: b,
    pair,
    all,
    ownerDeltas,
    leaveOneOut,
    checks,
    passes: Object.values(checks).every(Boolean),
  };
}
