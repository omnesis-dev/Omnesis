// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Import the hidden scoring keys only after ranking and, on holdout,
 * only after reserving every assigned reader call. */
import { grade, manifest, pairs, summary, type Submission } from "../sleep-world/gold.mjs";
import { hash, spend, type Reading } from "../packet-study.mjs";
import { deliver, openingSize } from "./rank.mjs";
import { arms, type MorningPlan, type DayPlan } from "./study.mjs";
import { packetId, reader, type Response } from "./reader.mjs";
import { evidenceReport, submission } from "./evidence.mjs";
import type { Split } from "../sleep-world/prefix.mjs";

export function score(
  split: Split,
  data: MorningPlan,
  day: DayPlan,
  answers?: Reading<Response>[],
) {
  if (split === "holdout" && !answers) throw Error("Freeze decisions first");
  if (
    answers &&
    (day.plan.packets.length !== answers.length ||
      answers.some((r, i) => !r.reserved || r.id !== day.plan.packets[i]!.id))
  )
    throw Error("Unreserved choices");
  const { clocks, metrics } = evidenceReport(split, data, day);
  const base = { roster: hash(manifest(split)), openingSize, ...metrics };
  if (!answers) return base;
  const packets = new Map(day.plan.packets.map((p) => [p.id, p]));
  if (
    packets.size !== day.plan.packets.length ||
    day.plan.packets.some((p) => packetId(p) !== p.id)
  )
    throw Error("Changed reader packets");
  const outcomes = new Map(answers.map((v) => [v.id, v]));
  const twins = pairs(split);
  const qualifying = clocks.map((c) => c.id);
  const consumed = new Set<string>();
  const read = arms.map((name) => {
    const attempts: Reading<Response>[] = [];
    const runs = new Map<string, Submission>();
    const ids = new Map<string, string>();
    for (const [i, req] of data.requests.entries()) {
      const rows = deliver(req, day.orders[i]!, name);
      const packet = reader(req.id, req.reader, rows, req.at);
      const id = packetId(packet);
      const value = outcomes.get(id);
      if (id !== day.ids[i]!.get(name) || !value) throw Error("Changed reader delivery");
      ids.set(req.id, id);
      consumed.add(id);
      attempts.push(value);
      if (value.output)
        runs.set(req.id, submission(rows, clocks[i]!.own, packet.validate(value.output)));
    }
    const results = new Map([...runs].map(([id, run]) => [id, grade(split, id, run)]));
    const values = [...results.values()];
    return {
      name,
      ids,
      results,
      totals: {
        ...summary(split, runs),
        invalid: values.filter((x) => x.invalid > 0).length,
        abstainedWithoutProof: values.filter((x) => x.abstained && x.available < x.required).length,
        choseWithoutProof: values.filter((x) => !x.abstained && x.available < x.required).length,
        correctChoiceWithoutProof: values.filter(
          (x) => !x.abstained && x.correct && x.available < x.required,
        ).length,
        identicalPairs: twins.filter(([a, b]) => ids.get(a) === ids.get(b)).length,
        uniqueCalls: new Set(ids.values()).size,
        // Logical per-arm cost with shared responses expanded. The spend
        // below is the actual meter across distinct reader calls.
        cost: spend(attempts),
      },
    };
  });
  if (consumed.size !== packets.size) throw Error("Unassigned decision");
  const baseline = read.find((r) => r.name === "hybrid");
  const candidate = read.find((r) => r.name === "contrast");
  if (!baseline || !candidate) throw Error("Missing paired methods");
  const observed = qualifying.filter((id) => baseline.results.has(id) && candidate.results.has(id));
  const effect = Object.fromEntries(
    (["correct", "grounded", "strict"] as const).map((key) => {
      function wins(a: (typeof read)[number], b: (typeof read)[number], ids: string[]) {
        return ids.filter((id) => !a.results.get(id)?.[key] && b.results.get(id)?.[key]).length;
      }
      function pairWins(a: (typeof read)[number], b: (typeof read)[number]) {
        return twins.filter(
          ([x, y]) =>
            !(a.results.get(x)?.[key] && a.results.get(y)?.[key]) &&
            b.results.get(x)?.[key] &&
            b.results.get(y)?.[key],
        ).length;
      }
      return [
        key,
        {
          gain: wins(baseline, candidate, qualifying),
          loss: wins(candidate, baseline, qualifying),
          observedGain: wins(baseline, candidate, observed),
          observedLoss: wins(candidate, baseline, observed),
          pairGain: pairWins(baseline, candidate),
          pairLoss: pairWins(candidate, baseline),
        },
      ];
    }),
  );
  return {
    ...base,
    spend: spend(answers),
    sharing: {
      logical: arms.length * qualifying.length,
      actual: packets.size,
      identicalInputs: qualifying.filter((id) => baseline.ids.get(id) === candidate.ids.get(id))
        .length,
      bothObserved: observed.length,
      baselineOnly: baseline.results.size - observed.length,
      candidateOnly: candidate.results.size - observed.length,
    },
    outcomes: Object.fromEntries(read.map((r) => [r.name, r.totals])),
    effect,
  };
}
