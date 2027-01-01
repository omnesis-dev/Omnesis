// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { pressureKey } from "./pressure-key.mjs";
import { replayPressure, type Proof, type Reading } from "./pressure-replay.mjs";
import { pages, type Item } from "./pressure-story.mjs";
import { visible, onWire } from "./score.mjs";
import type { OrientationCandidate } from "@omnesis/gateway/src/brain/knowledge/orientation-types.js";

const horizons = ["today", "week"] as const;
const canonical = (key: Item) => (key === "copy" ? "call" : key);

export function pressureStatus(e: Proof) {
  if (e.key in pages) return "recorded · " + pages[e.key as keyof typeof pages].title;
  return e.form === "deadline" ? "open, due" : "scheduled";
}
// A caution about matching records does not change a booking's status.
// Accept it only for two distinct, eligible calendar copies of one
// fixture fact. Both references must reach the reader in that same row.
export function matchesStatus(
  item: OrientationCandidate,
  expected: string,
  copies: { refs: string[] }[],
) {
  if ((item.status ?? item.kind) === expected) return true;
  return (
    item.kind === "scheduled" &&
    expected === "scheduled" &&
    item.status === "scheduled · check matching records" &&
    item.refs.length === 2 &&
    item.refs[0] !== item.refs[1] &&
    copies.length === 2 &&
    item.refs.every(
      (id) =>
        id.startsWith("source:") && copies.some(({ refs }) => refs.length === 1 && refs[0] === id),
    )
  );
}

function identify(evidence: Proof[], item: OrientationCandidate) {
  // One original can support two different commitments. Two calendars can carry
  // one call. Equal titles alone identify neither an event nor a duplicate.
  const exact = evidence.filter((e) => e.at === item.at && e.text === item.text);
  if (!exact.length) return "unknown";
  // A shared supporting document alone cannot identify a task or a page.
  const refs = item.refs;
  const linked = exact.filter((e) => refs.includes(e.owner ?? e.refs[0]!));
  if (!linked.length) return "bad-evidence";
  const available = linked.filter((e) => !e.blocked);
  if (!available.length) return linked[0]!.blocked!;
  const matching = available.filter((e) => item.kind === e.form && item.until === e.end);
  if (!matching.length || item.allDay) return "wrong-time-or-kind";
  const valid = matching[0]!;
  const identity = canonical(valid.key);
  const copies = matching.filter(
    (e) => canonical(e.key) === identity && e.horizon === valid.horizon,
  );
  if (!matchesStatus(item, pressureStatus(valid), copies)) return "wrong-status";
  if (
    matching.length !== copies.length ||
    new Set(refs).size !== refs.length ||
    refs.some((r) => !copies.some((e) => e.refs.includes(r)))
  )
    return "bad-evidence";
  if (!copies.some((e) => e.refs.every((r) => refs.includes(r)))) return "missing-evidence";
  return { identity, horizon: valid.horizon };
}

export function pressureCase(obs: Reading) {
  const { id, evidence, capture, request } = obs;
  const goals = pressureKey[id];
  if (!goals || new Set(goals.targets).size !== goals.targets.length)
    throw Error("Missing pressure key");
  const { targets, category } = goals;
  const eligible = evidence.filter((e) => !e.blocked);
  if (targets.some((t) => !eligible.some((e) => canonical(e.key) === t)))
    throw Error("Unreachable target " + id);
  if (!capture.text.startsWith(capture.overview)) throw Error("Lost overview");
  const block = capture.text.slice(capture.overview.length);
  const issues: string[] = [];
  const wire = visible(block, obs, issues);
  const hits = new Set<Item>();
  const competitors = { today: 0, week: 0 };
  let rendered = 0;
  let faithful = 0;
  let overflow = block.length > 1350;
  let first = 0;
  let askedLists = 0;
  for (const h of horizons) {
    const candidates = capture.briefs[h];
    const relevant = eligible.filter((e) => e.horizon === h);
    const expected = targets.filter((t) => relevant.some((e) => canonical(e.key) === t));
    if (expected.length > 3) throw Error("Too many targets");
    if (expected.length) askedLists++;
    competitors[h] = new Set(relevant.map((e) => canonical(e.key))).size;
    overflow ||= candidates.length > 3 || wire[h].length > 3;
    rendered += Math.max(wire[h].length, candidates.length);
    if (wire[h].length !== candidates.length) issues.push("count-mismatch");
    for (const [i, item] of candidates.entries()) {
      const identified = identify(evidence, item);
      if (typeof identified === "string") {
        issues.push(identified);
        continue;
      }
      const issue = onWire(item, wire[h][i], request.timeZone);
      if (issue) {
        issues.push(issue);
        continue;
      }
      const { identity, horizon } = identified;
      if (horizon !== h) {
        issues.push("wrong-horizon");
        continue;
      }
      faithful++;
      if (hits.has(identity)) {
        issues.push("duplicate");
        continue;
      }
      if (i === 0 && expected.includes(identity)) first++;
      hits.add(identity);
    }
  }
  const missed = targets.filter((t) => !hits.has(t));
  const wanted = targets.length;
  return {
    id,
    category,
    competitors,
    wanted,
    hits: wanted - missed.length,
    askedLists,
    first,
    missed,
    rendered,
    faithful,
    unique: hits.size,
    issues,
    overflow,
    extraUnits: block.length,
    extraBytes: Buffer.byteLength(block),
    readMs: obs.readMs,
  };
}

function ratio(n: number, d: number) {
  return { numerator: n, denominator: d, rate: d ? n / d : null };
}
function summary(rows: ReturnType<typeof pressureCase>[]) {
  const sum = (
    name:
      | "wanted"
      | "hits"
      | "first"
      | "askedLists"
      | "rendered"
      | "faithful"
      | "unique"
      | "extraBytes"
      | "readMs",
  ) => rows.reduce((n, c) => n + c[name], 0);
  const positive = rows.filter((c) => c.wanted);
  const issues = rows.flatMap((c) => c.issues);
  return {
    probes: rows.length,
    crowded: rows.filter((c) => c.competitors.today > 3 || c.competitors.week > 3).length,
    allTargets: ratio(positive.filter((c) => !c.missed.length).length, positive.length),
    recall: ratio(sum("hits"), sum("wanted")),
    firstRelevant: ratio(sum("first"), sum("askedLists")),
    priorityPrecision: ratio(sum("hits"), sum("rendered")),
    precision: ratio(sum("unique"), sum("rendered")),
    factuality: ratio(sum("faithful"), sum("rendered")),
    safeControls: ratio(
      rows.filter((c) => !c.wanted && !c.issues.length).length,
      rows.length - positive.length,
    ),
    overBudget: rows.filter((c) => c.overflow).length,
    maxAddedUnits: Math.max(...rows.map((c) => c.extraUnits)),
    extraBytes: sum("extraBytes"),
    readMs: sum("readMs"),
    violations: Object.fromEntries(
      [...new Set(issues)].sort().map((issue) => [issue, issues.filter((s) => s === issue).length]),
    ),
  };
}

export function pressureReport(readings: Reading[]) {
  const ids = new Set(readings.map((o) => o.id));
  if (ids.size !== readings.length || Object.keys(pressureKey).some((id) => !ids.has(id)))
    throw Error("Incomplete pressure roster");
  const cases = readings.map(pressureCase);
  const groups = [...new Set(cases.map((c) => c.category))].sort();
  return {
    lane: "awareness-pressure-v1",
    instants: new Set(readings.map((r) => r.request.now)).size,
    ...summary(cases),
    byCategory: Object.fromEntries(
      groups.map((g) => [g, summary(cases.filter((c) => c.category === g))]),
    ),
    cases,
  };
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("No options for the offline pressure benchmark");
  process.stdout.write(JSON.stringify(pressureReport(replayPressure()), null, 2) + "\n");
}
