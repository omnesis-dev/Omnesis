// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Development scoring only. All policies finish ranking before this
 * module is loaded. A necessary quotation counts as available only if
 * the reader received its original, including the deciding passage. */
import { spend, type Reading } from "../packet-study.mjs";
import { grade, pairs, summary, type Submission } from "../sleep-world/gold.mjs";
import { evidenceReport, submission } from "../sleep/evidence.mjs";
import { version } from "../sleep/chronicle.mjs";
import { openingSize } from "../sleep/rank.mjs";
import { packetId, reader, visibleInput, type Response } from "../sleep/reader.mjs";
import { score } from "../sleep/score.mjs";
import { variants, type Study } from "./study.mjs";
import type { DayPlan, MorningPlan } from "../sleep/study.mjs";

type Answers = Reading<Response>[];

export function report(
  inputs: MorningPlan,
  day: DayPlan,
  study: Study,
  results?: { prior: Answers; fresh: Answers },
) {
  const twins = pairs("dev");
  const { clocks } = evidenceReport("dev", inputs, day);
  function difference(before: Set<string>, after: Set<string>) {
    const gains = (a: Set<string>, b: Set<string>) => [...b].filter((id) => !a.has(id)).length;
    const both = (s: Set<string>) =>
      new Set(twins.filter(([a, b]) => s.has(a) && s.has(b)).map(([a]) => a));
    const first = both(before),
      second = both(after);
    return {
      gained: gains(before, after),
      lost: gains(after, before),
      bothGained: gains(first, second),
      bothLost: gains(second, first),
    };
  }
  const completeByMethod = new Map<string, Set<string>>();
  const evidence = variants.map((method) => {
    const complete = new Set<string>();
    let earlier = 0,
      needed = 0,
      shown = 0,
      bytes = 0,
      openCases = 0,
      openComplete = 0;
    for (const [i, clock] of clocks.entries()) {
      const req = inputs.requests[i]!;
      const rows = study.cases[i]!.shown(method);
      const live = new Set(clock.current.map(version));
      if (
        rows.length !== req.slate.length + Math.min(openingSize, req.history.length) ||
        rows.some((row) => !live.has(version(row)))
      )
        throw Error("Changed evidence budget");
      const before = grade("dev", clock.id, submission(req.slate, clock.own));
      const found = grade("dev", clock.id, submission(rows, clock.own));
      if (found.available === found.required) {
        complete.add(clock.id);
        if (found.unanswerable) openComplete++;
      }
      if (found.unanswerable) openCases++;
      earlier += found.available - before.available;
      needed += found.required - before.available;
      shown += rows.length - req.slate.length;
      bytes += Buffer.byteLength(visibleInput(req.at, req.reader, rows));
    }
    completeByMethod.set(method, complete);
    return [
      method,
      {
        complete: complete.size,
        both: twins.filter(([a, b]) => complete.has(a) && complete.has(b)).length,
        earlier,
        needed,
        shown,
        openComplete,
        openCases,
        bytes,
      },
    ] as const;
  });
  const availability = Object.fromEntries(evidence);
  const effects = Object.fromEntries(
    ["contrast", "pooled"].map((method) => [
      method,
      difference(completeByMethod.get(method)!, completeByMethod.get("walk")!),
    ]),
  );
  if (!results) return { availability, effects };
  const { prior, fresh } = results;
  if (
    fresh.length !== study.plan.packets.length ||
    fresh.some((r, i) => !r.reserved || r.id !== study.plan.packets[i]!.id)
  )
    throw Error("Unreserved reader");
  // The original scorer independently checks the entire earlier roster.
  const baseline = score("dev", inputs, day, prior);
  if (!("outcomes" in baseline)) throw Error("Missing baseline answers");
  const responses = new Map([...prior, ...fresh].map((row) => [row.id, row]));
  if (responses.size !== prior.length + fresh.length) throw Error("Repeated reader");
  const decisions = new Map<string, Submission>();
  const strict = new Set<string>(),
    earlierStrict = new Set<string>();
  const logical: Answers = [];
  let choseWithoutProof = 0,
    abstainedWithoutProof = 0;
  for (const [i, req] of inputs.requests.entries()) {
    const trial = study.cases[i]!;
    const rows = trial.shown("walk");
    const packet = reader(req.id, req.reader, rows, req.at);
    const answer = responses.get(trial.id);
    if (!answer || packetId(packet) !== trial.id) throw Error("Unmatched packet");
    logical.push(answer);
    const priorAnswer = responses.get(day.ids[i]!.get("contrast")!)!;
    if (priorAnswer.output) {
      const earlier = submission(trial.shown("contrast"), clocks[i]!.own, priorAnswer.output);
      if (grade("dev", req.id, earlier).strict) earlierStrict.add(req.id);
    }
    if (!answer.output) continue;
    const value = submission(rows, clocks[i]!.own, packet.validate(answer.output));
    decisions.set(req.id, value);
    const outcome = grade("dev", req.id, value);
    if (outcome.strict) strict.add(req.id);
    if (outcome.available < outcome.required) {
      if (outcome.abstained) abstainedWithoutProof++;
      else choseWithoutProof++;
    }
  }
  return {
    availability,
    effects,
    strictChange: difference(earlierStrict, strict),
    outcomes: {
      ...baseline.outcomes,
      walk: {
        ...summary("dev", decisions),
        choseWithoutProof,
        abstainedWithoutProof,
        uniqueCalls: new Set(logical.map((row) => row.id)).size,
        cost: spend(logical),
      },
    },
    additional: spend(fresh),
  };
}
