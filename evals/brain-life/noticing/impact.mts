// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Prospective retrieval experiment. Neither a forecast nor a judgment
// is visible to the reader. Equal prompts share a single paid request.
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { decisionRequest, decisionSchema, resolveDecision } from "./decide.mjs";
import { batches, load, predict, rules, scenarios, type Batch } from "./predict.mjs";
import { sha } from "./selection.mjs";
import { loadVectors, rank } from "./signal.mjs";
import type { Scene } from "./trial.mjs";

type Row = Scene["records"][number];
type Vector = readonly number[];
type Plan = Map<string, string>;
type Vectors = Map<string, Vector>;
function text(r: Row) {
  return r.title + "\n" + r.body;
}
function dot(a: Vector, b: Vector) {
  if (!a || !b || a.length !== b.length) throw Error("Incomplete vector cache");
  return a.reduce((s, x, i) => s + x * b[i]!, 0);
}

/** Give a previously imagined message weight only for how much more
 * similar it is to this arrival than to routine old notes. A proposal
 * for a cue can move one old record, never replace its words. */
export function anticipate(past: Row[], arrival: Row, keys: Plan, cache: Vectors) {
  const scored = past
    .flatMap((record) => {
      const phrase = keys.get(record.id);
      if (!phrase) return [];
      const future = cache.get(phrase)!;
      const surprise =
        dot(future, cache.get(text(arrival))!) -
        Math.max(...past.filter((r) => r !== record).map((r) => dot(future, cache.get(text(r))!)));
      return surprise > 0 ? [{ record, surprise }] : [];
    })
    .sort((a, b) => b.surprise - a.surprise);
  const boosted = past.map((record, i) => {
    const j = scored.findIndex((x) => x.record === record);
    return { record, score: 1 / (2 + i) + (j >= 0 ? 0.5 / (2 + j) : 0) };
  });
  return boosted.sort((a, b) => b.score - a.score).map((r) => r.record);
}
const methods = ["all", "four", "anticipated"] as const;
type Arm = (typeof methods)[number];
type Input = ReturnType<typeof decisionRequest>;
type Case = { scene: Scene; arms: Arm[]; unit: Input };
const digest = (x: unknown) => sha(JSON.stringify(x));
export const inputs = [
  "manual-replay.mts",
  "gateway.mts",
  "synthetic-embeddings.mts",
  "noticing/decide.mts",
  "noticing/impact.mts",
  "noticing/signal.mts",
  "noticing/surprise.mts",
  "noticing/conditional.mts",
  "noticing/trial.mts",
];

export function readings(scene: Scene, keys: Plan, cache: Vectors) {
  const latest = scene.records.reduce((a, b) => (a.hours < b.hours ? a : b));
  const blended = rank(scene.records, cache)("blend");
  const anticipated = anticipate(blended, latest, keys, cache);
  const cases = new Map<string, Case>();
  for (const arm of methods) {
    const unit = decisionRequest(
      latest,
      arm === "all" ? blended : (arm === "four" ? blended : anticipated).slice(0, 4),
    );
    const same = cases.get(unit.input);
    if (same) same.arms.push(arm);
    else cases.set(unit.input, { scene, arms: [arm], unit });
  }
  return [...cases.values()];
}
function initial() {
  return {
    n: 0,
    matches: 0,
    correct: 0,
    other: 0,
    quiet: 0,
    invalid: 0,
    missing: 0,
    records: 0,
    bytes: 0,
    input: 0,
    cached: 0,
    output: 0,
  };
}
export type Decision = ReturnType<typeof resolveDecision>;
export type Result = { id: string; arms: Arm[]; verdict: Decision; scene: Scene; request: string };
export async function contrast(session: Batch) {
  const bank = session.bank;
  const indexed = await predict({
    ...session,
    root: join(session.root, "..", "plan-" + bank),
    mode: "report",
    guard: undefined,
  });
  if (indexed.report.completed !== indexed.report.assigned)
    throw Error("Incomplete forecast study");
  const scenes = load(bank).flatMap(scenarios);
  const queries = [...indexed.byBook.values()].flatMap((x) => [...x.values()]);
  const trial = rules(bank, inputs);
  const { index, measure } = await loadVectors(
    { ...session, mode: session.mode === "dry" ? "dry" : "report" },
    scenes,
    trial,
    queries,
  );
  const attempts = scenes
    .flatMap((scene) =>
      readings(scene, indexed.byBook.get(scene.records[0]!.via) ?? new Map(), index),
    )
    .sort((a, b) => sha(a.unit.input).localeCompare(sha(b.unit.input)));
  const packets = attempts.map((c, i) => ({
    dir: join(session.root, "case-" + i),
    arm: "read",
    unit: { input: c.unit.input, c },
  }));
  const shape = z.toJSONSchema(decisionSchema);
  const plan = {
    shape,
    trial,
    forecast: indexed.report,
    keys: digest([...indexed.byBook].map(([id, v]) => [id, [...v]])),
    measure,
    order: attempts.map((x) => [x.scene.id, x.arms, digest(x.unit)]),
  };
  const counts = {
    all: { action: initial(), routine: initial() },
    four: { action: initial(), routine: initial() },
    anticipated: { action: initial(), routine: initial() },
  };
  const results: Result[] = [];
  const audit = await replay(
    session,
    plan,
    packets,
    () => shape,
    (_arm, { c, input }, raw, usage) => {
      const { scene, arms, unit } = c;
      const wanted = scene.pairs[0];
      const verdict = resolveDecision(unit, raw);
      results.push({ id: scene.id, scene, arms, verdict, request: sha(input) });
      for (const arm of arms) {
        const stats = counts[arm][wanted ? "action" : "routine"];
        stats.n++;
        stats.records += unit.rows.length + 1;
        stats.bytes += Buffer.byteLength(input);
        if (wanted?.every((id) => id === unit.latest.id || unit.rows.some((r) => r.id === id)))
          stats.matches++;
        if (!usage) {
          stats.missing++;
          continue;
        }
        stats.input += usage.inputTokens + usage.cachedTokens;
        stats.cached += usage.cachedTokens;
        stats.output += usage.outputTokens;
        if (verdict.kind === "offered") {
          const right = wanted?.every((id) => verdict.keys.includes(id));
          stats[right ? "correct" : "other"]++;
        } else stats[verdict.kind]++;
      }
    },
  );
  return { report: { ...audit, measure, counts }, results };
}
if (import.meta.main)
  process.stdout.write(JSON.stringify((await contrast(argumentsFor(batches))).report) + "\n");
