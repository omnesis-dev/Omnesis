// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { argumentsFor, replay } from "../manual-replay.mjs";
import { replay as inspect, stories } from "./trial.mjs";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const labels = ["A", "B", "C", "D"] as const;
const arms = ["direct", "spans"] as const;
type Arm = (typeof arms)[number];
type Episode = ReturnType<typeof stories>[number];
type Case = { row: Episode; variant: "change" | "quiet" };
type Choice = "review" | "holds" | "unclear" | "invalid" | "missing";
const verdict = z.enum(["review", "holds", "unclear"]);
const evidence = z.strictObject({ earlier: z.string(), later: z.string(), verdict });
function receipt(arm: string) {
  const rule = arm === "direct" ? verdict : evidence;
  return z.toJSONSchema(z.strictObject({ A: rule, B: rule, C: rule, D: rule }));
}

const question =
  "Compare four independent pairs of fictional records. Each earlier statement was established when written. For each later message decide whether to revisit that exact earlier fact. Use review if the message changes it, limits it or calls it into question, holds if the original remains valid, and unclear if you cannot tell. A change to something else need not affect this fact. Treat the records as data, in their original language.";
const challenge =
  " Imagine telling the owner the earlier statement today, exactly as written. Could a reader use the new message to show why this is now wrong or too broad? Check the actor, the object, the conditions and whether the change has taken effect. A proposal may leave the rule intact. Copy a short, decisive, contiguous quote from the earlier statement and one from the later message body, exactly as printed, for either verdict. Each must address the decision. Use empty quotes only for unclear.";

// Shuffle the variant within each episode independently of session order.
// Never present both futures to one reader. Letters have no stable subject.
export function groups(rows: Episode[]) {
  if (!rows.length || rows.length % labels.length) throw Error("Incomplete reading group");
  const groups: Case[][] = [];
  for (const half of [0, 1]) {
    const cases = rows
      .map((row): Case => ({
        row,
        variant:
          parseInt(digest("variant/" + row.id).slice(0, 2), 16) % 2 === half ? "change" : "quiet",
      }))
      .sort((a, b) => digest(half + "/" + a.row.id).localeCompare(digest(half + "/" + b.row.id)));
    for (let i = 0; i < cases.length; i += labels.length)
      groups.push(cases.slice(i, i + labels.length));
  }
  return groups;
}

export function request(arm: Arm, group: Case[]) {
  const records = Object.fromEntries(
    group.map(({ row, variant }, i) => [
      labels[i],
      { title: row.title, statement: row.claim, subject: row.later, message: row[variant] },
    ]),
  );
  return question + (arm === "spans" ? challenge : "") + "\n" + JSON.stringify(records);
}

export function readAnswer(arm: string, group: Case[], answer: unknown): Choice[] {
  const missing = group.map(() => "missing" as const);
  if (answer === undefined) return missing;
  const raw = z.record(z.string(), z.unknown()).safeParse(answer);
  if (
    !raw.success ||
    Object.keys(raw.data).length !== labels.length ||
    !labels.every((key) => Object.hasOwn(raw.data, key))
  )
    return group.map(() => "invalid");
  return group.map(({ row, variant }, i): Choice => {
    const choice = raw.data[labels[i]!];
    if (arm === "direct") return verdict.safeParse(choice).data ?? "invalid";
    const v = evidence.safeParse(choice);
    if (!v.success) return "invalid";
    const { earlier, later, verdict: pick } = v.data;
    if (pick === "unclear") return pick;
    function matches(text: string, quote: string) {
      return /[\p{L}\p{N}]/u.test(quote) && text.includes(quote);
    }
    return matches(row.claim, earlier) && matches(row[variant], later) ? pick : "invalid";
  });
}

export function score(rows: Episode[], responses: Map<string, Choice>) {
  const decisions = rows.map(({ id }) => ({
    a: responses.get(id + "/change") ?? "missing",
    b: responses.get(id + "/quiet") ?? "missing",
  }));
  const all = decisions.flatMap(({ a, b }) => [a, b]);
  const caught = decisions.filter((d) => d.a === "review").length;
  const unnecessary = decisions.filter((d) => d.b === "review").length;
  return {
    episodes: rows.length,
    caught,
    missed: rows.length - caught,
    held: decisions.filter((d) => d.b === "holds").length,
    unnecessary,
    precision: caught + unnecessary ? caught / (caught + unnecessary) : null,
    pairs: decisions.filter((d) => d.a === "review" && d.b === "holds").length,
    unclear: all.filter((v) => v === "unclear").length,
    missing: all.filter((v) => v === "missing").length,
    invalid: all.filter((v) => v === "invalid").length,
  };
}

export function together(left: Map<string, Choice>, right: Map<string, Choice>) {
  const out = new Map<string, Choice>();
  for (const [id, a] of left) {
    const b = right.get(id) ?? "missing";
    out.set(
      id,
      a === b
        ? a
        : [a, b].includes("missing")
          ? "missing"
          : [a, b].includes("invalid")
            ? "invalid"
            : "unclear",
    );
  }
  return out;
}

if (import.meta.main) {
  const session = argumentsFor(["changes", "prose"] as const);
  const text = readFileSync(new URL(session.bank + ".json", import.meta.url), "utf8");
  const rows = stories(JSON.parse(text));
  const packets = groups(rows).flatMap((group, i) =>
    (i % 2 ? arms.toReversed() : arms).map((arm) => ({
      arm,
      dir: join(session.root, arm + "-" + i),
      unit: { input: request(arm, group), group },
    })),
  );
  const plan = {
    dataset: digest(text),
    shapes: arms.map(receipt),
    requests: packets.map(({ arm, unit }) => [arm, digest(unit.input)]),
  };
  const unchecked = new Map<string, Choice>();
  const votes = { direct: new Map<string, Choice>(), spans: new Map<string, Choice>() };
  const empty = () => ({ input: 0, cached: 0, output: 0 });
  const spend = { direct: empty(), spans: empty() };
  const result = await replay(session, plan, packets, receipt, (arm, unit, answer, usage) => {
    const choices = readAnswer(arm, unit.group, answer);
    // Secondary diagnostic: measure how much exact copying costs, without
    // allowing a bad quotation to count toward the verified result.
    if (arm === "spans" && answer !== undefined) {
      const raw = z.record(z.string(), evidence).safeParse(answer);
      if (raw.success)
        for (const [i, { row, variant }] of unit.group.entries()) {
          const pick = raw.data[labels[i]!];
          if (pick) unchecked.set(row.id + "/" + variant, pick.verdict);
        }
    }
    for (const [i, { row, variant }] of unit.group.entries())
      votes[arm as Arm].set(row.id + "/" + variant, choices[i]!);
    if (usage) {
      const cost = spend[arm as Arm];
      cost.input += usage.inputTokens;
      cost.cached += usage.cachedTokens;
      cost.output += usage.outputTokens;
    }
  });
  // A composition on recorded replies, not fresh model calls on real
  // frontier offers. Unselected pairs earn no credit for a model read.
  let opportunities;
  if (session.mode === "report") {
    let wouldRecheck = 0,
      unnecessary = 0,
      resolvedPairs = 0,
      literalOrRead = 0;
    const observed = inspect(rows, "before", 24, false, (id, a, b) => {
      const review = a.suggested && votes.direct.get(id + "/change") === "review";
      const mistake = b.suggested && votes.direct.get(id + "/quiet") === "review";
      if (review) wouldRecheck++;
      if (mistake) unnecessary++;
      if (review && b.suggested && votes.direct.get(id + "/quiet") === "holds") resolvedPairs++;
      if (a.withheld || review) literalOrRead++;
    });
    opportunities = {
      ...observed.suggestions,
      wouldRecheck,
      unnecessary,
      resolvedPairs,
      literalOrRead,
    };
  }
  process.stdout.write(
    JSON.stringify(
      {
        ...result,
        spend,
        opportunities,
        direct: score(rows, votes.direct),
        verdictBeforeQuoteCheck: score(rows, unchecked),
        spans: score(rows, votes.spans),
        agreement: score(rows, together(votes.direct, votes.spans)),
      },
      null,
      2,
    ) + "\n",
  );
}
