// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Measure the answer that follows a real mixed-library read. The planner
// is always replayed. Only distinct reader prompts can invoke a model.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { model } from "../luna.mjs";
import { replay } from "../manual-replay.mjs";
import { checkPinnedServer } from "../archive/vectors.mjs";
import { digest, roster } from "./cases.mjs";
import { reviewDrafts } from "./judgments.mjs";
import { contrastPairs } from "./locators.mjs";
import { responseFormat } from "./lookup.mjs";
import { evaluate, packet, scored, type Packet } from "./mixed-reader.mjs";
import { pairedGain } from "./mixed-pairs.mjs";
import { diagnosis } from "./mixed-diagnosis.mjs";
import { config, plannedReads, retrieval } from "./mixed-study.mjs";

function settings() {
  const planner = process.argv[2] === "--planner" ? process.argv.splice(2, 2)[1] : undefined;
  const candidate = process.argv[2] === "--candidate" ? process.argv.splice(2, 2)[1] : undefined;
  const pos = process.argv.indexOf("report", 2);
  const [action, ...paths] = pos < 0 ? [] : process.argv.splice(pos + 3);
  const { session, index, advance, full } = config();
  if (advance) throw Error("Expected a survey or direct comparison");
  return { planner, candidate, action, paths, session, index, full };
}

type Raw = ReturnType<typeof retrieval>;
export function packetsFor(baseline: Raw, candidate: Raw | undefined, asks: string[]) {
  const bags = asks.map(() => new Map<string, Packet>());
  const arms = [...new Set(baseline.evidence.map((r) => r.arm))] as string[];
  if (candidate) arms.push("connected");
  for (const side of candidate ? [baseline, candidate] : [baseline]) {
    if (side.snapshot !== baseline.snapshot || side.rosterDigest !== baseline.rosterDigest)
      throw Error("Mismatched libraries or questions");
    for (const { i, ids, arm, records } of side.evidence) {
      const unit = packet(asks[i]!, records, ids, i);
      const bag = bags[i]!;
      const first = bag.values().next().value;
      if (first && digest(first.ids) !== digest(ids)) throw Error("Changed evidence identity");
      const other = bag.get(unit.input);
      if (other && digest([...other.keys]) !== digest([...unit.keys]))
        throw Error("Ambiguous duplicate packet");
      const slot = other ?? unit;
      slot.arms.push(side === baseline ? arm : "connected");
      bag.set(slot.input, slot);
    }
  }
  const signature = (keys: string[]) => digest([...keys].sort());
  const rows = bags
    .flatMap((bag) => {
      const units = [...bag.values()];
      if (!arms.length || signature(units.flatMap((r) => r.arms)) !== signature(arms))
        throw Error("Unbalanced reading");
      return units;
    })
    .sort((a, b) => digest([a.position, a.input]).localeCompare(digest([b.position, b.input])));
  return { rows, arms };
}

async function study({ planner, candidate, session, index, full }: ReturnType<typeof settings>) {
  if (index?.server) await checkPinnedServer(index.server);
  const input = { bank: session.bank, index, full };
  const fromPlanner = planner
    ? await plannedReads(
        {
          session: { mode: "report", bank: session.bank, root: planner, guard: undefined },
          index,
          advance: false,
          full,
        },
        true,
      )
    : undefined;
  const receipt = fromPlanner?.summary.receipt;
  if (receipt && receipt.completed !== receipt.assigned) throw Error("Incomplete planner");
  const direct = { ...input, evaluate: {}, collect: "direct" as const };
  const base = fromPlanner?.run ?? retrieval(direct);
  const extra = candidate ? retrieval(direct, resolve(candidate)) : undefined;
  const scenes = roster(session.bank);
  const rosterDigest = digest(scenes);
  if (rosterDigest !== base.rosterDigest) throw Error("Changed benchmark labels");
  const pairs = session.bank === "practice" ? [] : contrastPairs(scenes);
  const { rows, arms } = packetsFor(
    base,
    extra,
    scenes.map((r) => r.ask),
  );
  const calls = rows.map((unit, i) => ({
    unit,
    arm: unit.arms.join("-"),
    dir: join(session.root, "read-" + i),
  }));
  const plan = {
    model,
    bank: session.bank,
    snapshot: base.snapshot,
    planner: receipt?.protocol,
    responseFormat,
    packets: calls.map(({ arm, unit }) => [
      arm,
      unit.position,
      digest(unit.input),
      digest([...unit.keys]),
      digest(unit.ids),
    ]),
  };
  const protocol = digest(plan);
  const submitted: { key: string; unit: Packet; outcome: ReturnType<typeof evaluate> }[] = [];
  const totals = () => ({ input: 0, cached: 0, output: 0 });
  const spend = () => ({
    ...totals(),
    assigned: 0,
    documents: 0,
    complete: 0,
    missing: 0,
    invalid: 0,
    decided: 0,
    exact: 0,
    uncertain: 0,
    choicesWithoutAnswer: 0,
  });
  const cost = Object.fromEntries(arms.map((a) => [a, spend()]));
  const unique = totals();
  const reader = await replay(
    session,
    plan,
    calls,
    () => responseFormat,
    (_, unit, raw, usage) => {
      const { position, arms } = unit;
      const { need } = scenes[position]!;
      const outcome = evaluate(unit, need, raw);
      const key = digest([protocol, rosterDigest, position, arms, outcome.reply]).slice(0, 16);
      submitted.push({ key, unit, outcome });
      function charge(sum: typeof unique) {
        if (!usage) return;
        sum.input += usage.inputTokens + usage.cachedTokens;
        sum.cached += usage.cachedTokens;
        sum.output += usage.outputTokens;
      }
      charge(unique);
      for (const arm of arms) {
        const sum = cost[arm]!;
        charge(sum);
        sum.assigned++;
        sum.documents += unit.items.length;
        if (outcome.complete) sum.complete++;
        if (!outcome.reply) {
          sum.missing++;
          continue;
        }
        if (!outcome.valid) sum.invalid++;
        if (outcome.reply.result === "decide") {
          sum.decided++;
          if (!need.length) sum.choicesWithoutAnswer++;
          if (outcome.exact) sum.exact++;
        } else if (!need.length) sum.uncertain++;
      }
    },
  );
  if (new Set(submitted.map((d) => d.key)).size !== submitted.length) throw Error("Duplicate key");
  const summary = {
    rosterDigest,
    reads: full ? 8 : 6,
    complete: reader.completed === reader.assigned,
    planner: fromPlanner?.summary,
    reader,
    unique,
    cost,
    baseline: base.grades,
    candidate: extra?.grades,
  };
  return { scenes, pairs, submitted, summary, arms };
}

export function review(data: Awaited<ReturnType<typeof study>>, action: string, paths: string[]) {
  const { scenes, pairs, submitted, summary, arms } = data;
  if (!summary.reader.completed) throw Error("Need reader receipts");
  // A failed reservation cannot be retried. It is still in the denominator,
  // never sent to a reviewer and never scored as an abstention.
  const anonymous = scenes
    .map(({ ask, current, past, answer, reason }, i) => ({
      ask,
      current,
      past,
      reference: answer,
      reason,
      drafts: submitted
        .flatMap(({ key, unit, outcome }) =>
          unit.position === i && outcome.reply
            ? [
                {
                  key,
                  ...outcome.reply,
                  shown: unit.items,
                },
              ]
            : [],
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    }))
    .filter((r) => r.drafts.length);
  if (action === "--anonymous" && !paths.length) return anonymous;
  const { dispute, accepted, count, n } = reviewDrafts(anonymous, paths);
  if (action === "--disagreements" && paths.length === 2) return dispute;
  if (action !== "--reviewed" || accepted.size !== count) throw Error("Need reconciled reviews");
  const choices = new Map<string, boolean[]>();
  function score(arm: string) {
    const { stages, record } = diagnosis();
    const totals = {
      stages,
      correct: 0,
      one: 0,
      two: 0,
      clarified: 0,
      wrongOrUnsupportedChoice: 0,
      choiceWithoutExactEvidence: 0,
      missing: 0,
      unsupported: 0,
      both: 0,
      bothChoices: 0,
    };
    const wins = scenes.map(({ need }, i) => {
      const { key, unit, outcome } = submitted.find(
        (r) => r.unit.position === i && r.unit.arms.includes(arm),
      )!;
      if (!outcome.reply) {
        record(need);
        totals.missing++;
        return false;
      }
      const grade = accepted.get(key)!;
      record(need, {
        currentRead: [...unit.keys.values()].includes(unit.ids[0]!),
        complete: outcome.complete,
        committed: outcome.reply.result === "decide",
        cited: outcome.reply.support.length > 0,
        valid: outcome.valid,
        exact: need.length ? outcome.exact : outcome.current && outcome.relevant,
        ...grade,
      });
      if (!grade.supported) totals.unsupported++;
      if (outcome.reply.result === "decide" && (!need.length || !grade.useful || !grade.supported))
        totals.wrongOrUnsupportedChoice++;
      if (outcome.reply.result === "decide" && !outcome.exact) totals.choiceWithoutExactEvidence++;
      if (!scored(outcome, need, grade)) return false;
      if (!need.length) totals.clarified++;
      else {
        totals.correct++;
        if (need.length === 1) totals.one++;
        else totals.two++;
      }
      return true;
    });
    for (const [a, b] of pairs)
      if (wins[a] && wins[b]) {
        totals.both++;
        if (scenes[a]!.need.length && scenes[b]!.need.length) totals.bothChoices++;
      }
    choices.set(
      arm,
      wins.map((v, i) => v && !!scenes[i]!.need.length),
    );
    return totals;
  }
  const grades = Object.fromEntries(arms.map((a) => [a, score(a)]));
  const base = choices.get("ordinary");
  return {
    summary,
    judged: count,
    disagreed: n,
    grades,
    changeInCorrect: base
      ? Object.fromEntries(
          arms
            .filter((a) => a !== "ordinary")
            .map((a) => [a, pairedGain(pairs, base, choices.get(a)!)]),
        )
      : {},
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = settings();
  const result = await study(options);
  process.stdout.write(
    JSON.stringify(
      options.action ? review(result, options.action, options.paths) : result.summary,
    ) + "\n",
  );
}
