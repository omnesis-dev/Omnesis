// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Expected } from "./types.js";

export interface Firing {
  firedAt: string;
  observedAt: string;
  externalIds: string[];
  payload: unknown;
  items?: unknown;
  key?: string;
  forced?: boolean;
}

function contains(value: unknown, subject: string): boolean {
  if (value && typeof value === "object")
    return Object.values(value).some((v) => contains(v, subject));
  return value === subject || (typeof value === "number" && String(value) === subject);
}

function matches(want: Expected, got: Firing) {
  const delta = Date.parse(got.observedAt) - Date.parse(want.at);
  return (
    !got.forced &&
    delta >= 0 &&
    delta <= (want.withinMs ?? 0) &&
    (want.evidence ?? []).every((id) => got.externalIds.includes(id)) &&
    (!want.subject || contains([got.items, got.payload, got.key], want.subject))
  );
}

// Maximum bipartite matching. A broad window must not consume the only
// candidate for a more specific expectation. Repeated firings remain distinct.
export function score(expected: Expected[], actual: Firing[], faults: string[] = []) {
  const owner = new Map<number, number>();
  function assign(i: number, seen: Set<number>): boolean {
    return actual.some((f, j) => {
      if (seen.has(j) || !matches(expected[i], f)) return false;
      seen.add(j);
      const previous = owner.get(j);
      if (previous !== undefined && !assign(previous, seen)) return false;
      owner.set(j, i);
      return true;
    });
  }
  const missed = expected.filter((_, i) => !assign(i, new Set()));
  const extra = actual.filter((_, i) => !owner.has(i));
  const duplicates = extra.filter((f) => expected.some((e) => matches(e, f))).length;
  // Count evidence on the one-to-one matches only. Unmatched expectations
  // also identify correct-time alarms that cited the wrong evidence.
  const anchored = (e: Expected) => !!e.evidence?.length || !!e.subject;
  const evidenceRequired = expected.filter(anchored).length;
  const evidenceMissed = missed.filter(anchored);
  return {
    evidenceRequired,
    evidenceMatched: evidenceRequired - evidenceMissed.length,
    wrongEvidence: evidenceMissed.filter((e) =>
      extra.some((f) => matches({ at: e.at, withinMs: e.withinMs }, f)),
    ).length,
    lateOrEarly: missed.filter(
      (e) => anchored(e) && extra.some((f) => matches({ ...e, at: f.observedAt }, f)),
    ).length,
    pass: !faults.length && !missed.length && !extra.length,
    faults,
    matched: owner.size,
    missed,
    extra,
    duplicates,
  };
}

export type Result = ReturnType<typeof score> & {
  id: string;
  family?: string;
  paths?: number;
  tags: string[];
  nodeTypes?: string[];
  frontier: boolean;
  compiled: boolean;
  installed: boolean;
  variant: string;
  sample: number;
  days: number;
};

export function summarize(rows: Result[]) {
  const sum = (f: (r: Result) => number) => rows.reduce((s, r) => s + f(r), 0);
  const tp = sum((r) => r.matched),
    fp = sum((r) => r.extra.length),
    fn = sum((r) => r.missed.length);
  const ratio = (n: number, d: number) => (d ? n / d : null);
  const count = (p: (r: Result) => boolean) => rows.filter(p).length;
  const passed = count((r) => r.pass);
  return {
    attempts: rows.length,
    passed,
    exact: ratio(passed, rows.length),
    compiled: count((r) => r.compiled),
    installed: count((r) => r.installed),
    operational: count((r) => r.installed && !r.faults.length),
    matched: tp,
    evidenceRequired: sum((r) => r.evidenceRequired),
    evidenceMatched: sum((r) => r.evidenceMatched),
    wrongEvidence: sum((r) => r.wrongEvidence),
    lateOrEarly: sum((r) => r.lateOrEarly),
    unexpected: fp,
    missed: fn,
    duplicates: sum((r) => r.duplicates),
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
    falseAlarmsPer100WatchDays: ratio(
      100 * fp,
      sum((r) => (r.installed ? r.days : 0)),
    ),
  };
}
