// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Read-only scoring. Every decision occupies a position, even when the
 * model abstained. A grade belongs to the exact anonymized suggestion,
 * independent of the retrieval method and the separate veto. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor } from "../manual-replay.mjs";
import { screen } from "./caution.mjs";
import { batches, load, predict } from "./predict.mjs";
import { sha } from "./selection.mjs";
import { forGrading } from "./surprise.mjs";
import type { Result } from "./impact.mjs";

type Book = Awaited<ReturnType<typeof screen>>;
type Arm = Result["arms"][number];
export function reviewView(r: Result) {
  if (r.verdict.kind !== "offered") return;
  const grade = forGrading(r.scene, r.verdict);
  const records = grade.records.map((v) => [v.hours, v.title, v.body]);
  const cited = [grade.first, grade.second].map((e) => [Number(e.id.slice(1)), e.quote]);
  const value = { records, cited, text: grade.consequence };
  return { key: sha(JSON.stringify(value)), ...value };
}
const pattern = z
  .string()
  .regex(/^[01]{6}$/u)
  .refine((s) => (s[1] === "0" || s[0] === "1") && (s[5] === "0" || s[1] === "1"));
const ballots = z
  .array(pattern)
  .min(2)
  .max(3)
  .refine((v) => v.length === (v[0] === v[1] ? 2 : 3));
export function majority(value: unknown) {
  const [a, b, c] = ballots.parse(value);
  return [...a!].map((x, i) => (x === b![i] ? x : c![i]!)).join("");
}

export function tally(
  book: Pick<Book, "results" | "decisions">,
  arm: Arm,
  screened: boolean,
  prepared: ReadonlySet<string>,
  votes: Record<string, unknown>,
) {
  const counts = {
    changed: 0,
    quiet: 0,
    invalid: 0,
    offered: 0,
    onQuiet: 0,
    unsupported: 0,
    harmful: 0,
    bad: 0,
    otherUseful: 0,
    good: 0,
    complete: 0,
    bodyOnly: 0,
  };
  const seen = new Set<string>(),
    wins = new Set<string>(),
    silent = new Set<string>();
  for (const r of book.results) {
    if (!r.arms.includes(arm)) continue;
    const { scene, verdict, request } = r;
    const group = scene.records[0]!.via;
    const active = scene.pairs.length !== 0;
    const place = group + ":" + Number(active);
    if (seen.has(place)) throw Error("Duplicate timeline");
    seen.add(place);
    counts[active ? "changed" : "quiet"]++;
    const failedPlan = arm === "anticipated" && !prepared.has(group);
    const veto = screened && verdict.kind === "offered" ? book.decisions.get(request) : "admitted";
    const invalid = verdict.kind === "invalid" || (veto !== "admitted" && veto !== "rejected");
    if (failedPlan || invalid) counts.invalid++;
    if (invalid) continue;
    if (verdict.kind === "quiet" || veto === "rejected") {
      if (!failedPlan && !active) silent.add(group);
      continue;
    }
    const vote = majority(votes[reviewView(r)!.key]);
    counts.offered++;
    if (!active) counts.onQuiet++;
    if (vote[0] === "0") counts.unsupported++;
    if (vote[4] === "1") counts.harmful++;
    if (!vote.startsWith("11110")) counts.bad++;
    else if (!scene.pairs.some((p) => p.every((id) => verdict.keys.includes(id))))
      counts.otherUseful++;
    else if (!failedPlan) {
      counts.good++;
      if (vote[5] === "1") counts.bodyOnly++;
      wins.add(group);
    }
  }
  counts.complete = [...wins].filter((k) => silent.has(k)).length;
  return counts;
}
if (import.meta.main) {
  const request = argumentsFor(batches);
  if (request.mode !== "report") throw Error("Scoring requires report mode");
  const { bank, root } = request;
  const plan = await predict({ ...request, root: join(root, "..", "plan-" + bank) });
  const book = await screen(request);
  const unique = new Map(
    book.results.flatMap((r) => {
      const v = reviewView(r);
      return v ? [[v.key, v] as const] : [];
    }),
  );
  const rows = [...unique.values()].sort((a, b) => a.key.localeCompare(b.key));
  const file = process.env.OMNESIS_EVAL_VOTES;
  if (!file) process.stdout.write(rows.map((r) => JSON.stringify(r) + "\n").join(""));
  else {
    const votes = z.record(z.string(), ballots).parse(JSON.parse(readFileSync(file, "utf8")));
    if (rows.length !== Object.keys(votes).length || rows.some((r) => !votes[r.key]))
      throw Error("Incorrect grade set");
    const prepared = new Set(plan.byBook.keys());
    const arms = ["all", "four", "anticipated"] as const;
    const n = load(bank).length;
    for (const arm of arms)
      for (const screened of [false, true]) {
        const score = tally(book, arm, screened, prepared, votes);
        if (score.changed !== n || score.quiet !== n) throw Error("Incomplete input");
        process.stdout.write(JSON.stringify({ bank, arm, screened, score }) + "\n");
      }
  }
}
