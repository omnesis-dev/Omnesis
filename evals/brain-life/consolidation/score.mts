// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** This import tree is reachable only on development diagnostics or
 * after a complete reader ledger has been closed for reporting. */
import { hash, spend, type Reading } from "../packet-study.mjs";
import { grade, manifest, pairs, summary, type Submission } from "../sleep-world/gold.mjs";
import { submission } from "../sleep/evidence.mjs";
import { packetId, reader, type Response } from "../sleep/reader.mjs";
import { costs } from "./cost.mjs";
import { evidence } from "./evidence.mjs";
import { bind, type Proposal } from "./proposal.mjs";
import { measured, open, responses, type PolicyId, type Readers } from "./reading.mjs";
import type { Links } from "./author.mjs";
import type { DayPlan, MorningPlan } from "../sleep/study.mjs";
import type { Notes } from "../sleep/author.mjs";
import type { Split } from "../sleep-world/material.mjs";

export function diagnose(
  split: Split,
  inputs: MorningPlan,
  day: DayPlan,
  study: Readers,
  preview = false,
) {
  if (split !== "dev") throw Error("Diagnostics require development");
  return evidence(split, inputs, day, study, preview).metrics;
}

export function evaluate(
  split: Split,
  inputs: MorningPlan,
  day: DayPlan,
  study: Readers,
  writing: Proposal,
  notes: Reading<Notes>[],
  links: Reading<Links>[],
  prior: Reading<Response>[],
  fresh: Reading<Response>[],
) {
  const results = responses(day, study, prior, fresh);
  const sealed = bind(writing, links);
  for (const [i, r] of inputs.requests.entries()) {
    const active = sealed.active(
      r.id,
      r.at,
      r.history.map((item) => item.row),
    );
    if (hash(active) !== hash(study.cases[i]?.active)) throw Error("Different consolidation");
  }
  const { clocks, metrics } = evidence(split, inputs, day, study, false);
  const twins = pairs(split);
  const used = new Set<string>();
  const outcomes = new Map(
    measured.map((name) => {
      const runs = new Map<string, Submission>();
      const ids = new Map<string, string>();
      const attempts: Reading<Response>[] = [];
      const citationErrors = { outside: 0, nonverbatim: 0, otherStream: 0 };
      for (const [i, req] of inputs.requests.entries()) {
        const item = study.cases[i]!;
        const rows = open(req, day.orders[i]!, item.routes, name);
        const packet = reader(req.id, req.reader, rows, req.at);
        const id = packetId(packet);
        const attempt = results.get(id);
        if (
          !attempt ||
          item.ids.get(name) !== id ||
          ((name === "hybrid" || name === "contrast" || name === "all") &&
            day.ids[i]!.get(name) !== id)
        )
          throw Error("Different decision input");
        used.add(id);
        ids.set(req.id, id);
        attempts.push(attempt);
        if (attempt.output) {
          const verified = packet.validate(attempt.output);
          const { own } = clocks[i]!;
          for (const { record, quote } of verified.citations) {
            const row = rows[record - 1];
            if (!row) citationErrors.outside++;
            else if (!quote.trim() || !row.content.includes(quote)) citationErrors.nonverbatim++;
            else if (!own.has(row.id)) citationErrors.otherStream++;
          }
          runs.set(req.id, submission(rows, own, verified));
        }
      }
      const grades = new Map([...runs].map(([id, run]) => [id, grade(split, id, run)]));
      const completed = [...grades.values()];
      const falseUnknown = completed.filter((r) => r.grounded && r.abstained && !r.unanswerable);
      const totals = {
        ...summary(split, runs),
        invalid: completed.filter((r) => r.invalid).length,
        citationErrors,
        falseUnknownWithProof: falseUnknown.length,
        falseUnknownWithCleanProof: falseUnknown.filter((r) => r.extra === 0).length,
        wrongNameWithProof: completed.filter((r) => r.grounded && !r.abstained && !r.correct)
          .length,
        abstainedWithoutProof: completed.filter((r) => r.abstained && r.available < r.required)
          .length,
        choseWithoutProof: completed.filter((r) => !r.abstained && r.available < r.required).length,
        correctChoiceWithoutProof: completed.filter(
          (r) => r.correct && !r.abstained && r.available < r.required,
        ).length,
        identicalPairs: twins.filter(([a, b]) => ids.get(a) === ids.get(b)).length,
        distinct: new Set(ids.values()).size,
        cost: spend(attempts),
      };
      return [name, { totals, ids, grades }] as const;
    }),
  );
  if (used.size !== results.size) throw Error("Orphan reader result");

  type Outcome = NonNullable<ReturnType<typeof outcomes.get>>;
  function effect(a: PolicyId, b: PolicyId) {
    const first = outcomes.get(a)!,
      second = outcomes.get(b)!;
    const all = clocks.map((c) => c.id);
    const observed = all.filter((id) => first.grades.has(id) && second.grades.has(id));
    const changed = all.filter((id) => first.ids.get(id) !== second.ids.get(id));
    const counts = Object.fromEntries(
      (["correct", "grounded", "strict"] as const).map((metric) => {
        const wins = (l: Outcome, r: Outcome, ids: string[]) =>
          ids.filter((id) => !l.grades.get(id)?.[metric] && r.grades.get(id)?.[metric]).length;
        const both = (o: Outcome, x: string, y: string) =>
          o.grades.get(x)?.[metric] && o.grades.get(y)?.[metric];
        const pairsWon = (l: Outcome, r: Outcome) =>
          twins.filter(([x, y]) => !both(l, x, y) && both(r, x, y)).length;
        return [
          metric,
          {
            gain: wins(first, second, all),
            loss: wins(second, first, all),
            observedGain: wins(first, second, observed),
            observedLoss: wins(second, first, observed),
            pairGain: pairsWon(first, second),
            pairLoss: pairsWon(second, first),
          },
        ];
      }),
    );
    return { changed: changed.length, observed: observed.length, ...counts };
  }
  return {
    roster: hash(manifest(split)),
    evidence: metrics,
    outcomes: Object.fromEntries([...outcomes].map(([name, o]) => [name, o.totals])),
    effects: {
      pairedOverContrast: effect("contrast", "paired"),
      linkedOverContrast: effect("contrast", "linked"),
      linkedOverPaired: effect("paired", "linked"),
      linkedOverShuffled: effect("shuffled", "linked"),
      linkedOverHybrid: effect("hybrid", "linked"),
      linkedOverAll: effect("all", "linked"),
    },
    costs: costs(
      writing,
      notes,
      links,
      new Map([...outcomes].map(([name, o]) => [name, o.totals.cost])),
    ),
  };
}
