// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Separate what reached the model, what it cited in its public response
// and whether independent readers could justify the answer from those sources.
import { realpathSync } from "node:fs";
import { z } from "zod";
import { readPrivate } from "../dialogue-run.mjs";
import { digest } from "./cases.mjs";
import { worlds, type Bank } from "./mixed-library.mjs";
import { pairedGain } from "./mixed-pairs.mjs";
import { diagnosis } from "./mixed-diagnosis.mjs";

const natural = z.number().int().nonnegative().safe();
export const observation = z.strictObject({
  answer: z.string(),
  citations: z.array(
    z.object({
      id: z.string(),
      quote: z.string().optional(),
      quoteAuthor: z.string().optional(),
      quoteIsSelf: z.boolean().optional(),
      note: z.string().optional(),
      issue: z.string().optional(),
    }),
  ),
  actions: z.array(z.object({ tool: z.string(), errors: natural })).max(4),
  chatMs: natural,
  rounds: natural.min(1).max(4),
  reads: z.array(z.object({ step: natural, id: z.string(), body: z.string() })),
  leads: natural,
});
type Observation = z.infer<typeof observation>;
export type Exchange = {
  calls: {
    fee?: { inputTokens: number; cachedTokens: number; outputTokens: number; ms: number };
  }[];
  outcome?: Observation | { failure: string };
};
interface Study {
  plan: {
    bank: Bank;
    source: string;
    snapshot: string;
    rosterDigest: string;
    order: number[];
    harness: string;
    catalog: string | null;
    guard: string | null;
    location: string;
  };
  captured: Map<number, Exchange>;
}
const reply = (e?: Exchange) => (e?.outcome && !("failure" in e.outcome) ? e.outcome : undefined);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const p = (xs: number[], q: number) =>
  xs.sort((a, b) => a - b)[Math.ceil(xs.length * q) - 1] ?? null;
export function summarize({ plan, captured }: Study) {
  const cells = [...captured.values()];
  const results = cells.flatMap((c) => reply(c) ?? []);
  const calls = cells.flatMap((c) => c.calls);
  const actions = results.flatMap((r) => r.actions);
  const failures: Record<string, number> = {};
  for (const { outcome } of cells) {
    const key = !outcome ? "interrupted" : "failure" in outcome ? outcome.failure : null;
    if (key) failures[key] = (failures[key] ?? 0) + 1;
  }
  return {
    protocol: digest(plan),
    bank: plan.bank,
    source: plan.source,
    paid: !!plan.catalog,
    assigned: plan.order.length,
    started: captured.size,
    complete: results.length,
    failures,
    requests: calls.length,
    costComplete: calls.every((c) => !!c.fee),
    unmetered: calls.filter((c) => !c.fee).length,
    input: sum(calls.map((c) => (c.fee ? c.fee.inputTokens + c.fee.cachedTokens : 0))),
    cached: sum(calls.map((c) => c.fee?.cachedTokens ?? 0)),
    output: sum(calls.map((c) => c.fee?.outputTokens ?? 0)),
    inferenceMs: sum(calls.map((c) => c.fee?.ms ?? 0)),
    tools: actions.length,
    toolErrors: sum(actions.map((a) => a.errors)),
    lookups: actions.filter((a) => a.tool !== "annotate_many").length,
    opened: sum(results.map((r) => r.reads.length)),
    repeated: sum(results.map((r) => r.reads.length - new Set(r.reads.map((d) => d.id)).size)),
    automatic: sum(results.map((r) => r.reads.filter((d) => !d.step).length)),
    alternatives: sum(results.map((r) => r.leads)),
    // Includes admission, local model transport, source checks and receipt writes.
    harnessMedianMs: p(
      results.map((r) => r.chatMs),
      0.5,
    ),
    harnessP95Ms: p(
      results.map((r) => r.chatMs),
      0.95,
    ),
  };
}

// Sensitivity check only. The headline result below charges every assigned
// question, including an interrupted request. For a fair secondary cost
// comparison, drop the *entire* story if even one version lost a receipt.
export function meteredStories(
  pairs: readonly (readonly [number, number])[],
  arms: readonly Study[],
  decisions: readonly boolean[][],
  answerable: readonly boolean[],
) {
  const complete = pairs.filter((pair) =>
    pair.every((i) =>
      arms.every((arm) => {
        const entry = arm.captured.get(i);
        const result = reply(entry);
        return (
          entry?.calls.length &&
          entry.calls.length === result?.rounds &&
          entry.calls.every((c) => c.fee)
        );
      }),
    ),
  );
  if (!complete.length) return null;
  const kept = complete.flat();
  return {
    stories: complete.length,
    questions: kept.length,
    answerable: kept.filter((i) => answerable[i]).length,
    changeInCorrect: pairedGain(complete, decisions[0]!, decisions[1]!),
    arms: arms.map(({ plan, captured }, j) => {
      const subset = new Map(kept.map((i) => [i, captured.get(i)!]));
      const { requests, input, cached, output, lookups, opened } = summarize({
        plan,
        captured: subset,
      });
      const correct = kept.filter((i) => decisions[j]![i]).length;
      return { correct, requests, input, cached, output, lookups, opened };
    }),
  };
}

const grade = z
  .strictObject({
    key: z.string(),
    committed: z.boolean(),
    supported: z.boolean(),
    useful: z.boolean(),
  })
  .refine((g) => !g.useful || g.supported);
type Grade = z.infer<typeof grade>;
function votes(file: string, keys: Set<string>) {
  const rows = z.array(grade).parse(readPrivate(file));
  const m = new Map(rows.map((g) => [g.key, g]));
  if (rows.length !== m.size || m.size !== keys.size || rows.some((r) => !keys.has(r.key)))
    throw Error("Wrong review roster");
  return m;
}

export function checkCitation(result: Observation, ids: string[], need: number[]) {
  const required = [ids[0]!, ...need.map((i) => ids[i + 1]!)];
  const visible = result.reads.map((r) => r.id);
  const full = required.every((id) => visible.includes(id));
  const cited = result.citations.map((c) => c.id);
  const grounded = result.citations.every(
    (c) =>
      !c.issue &&
      c.quote &&
      c.quote.trim().length >= 6 &&
      result.reads.some((r) => r.id === c.id && r.body.includes(c.quote!)),
  );
  const exact =
    grounded &&
    required.every((id) => cited.includes(id)) &&
    cited.every((id) => (need.length ? required : ids).includes(id));
  return { current: visible.includes(ids[0]!), complete: full, exact, wrongQuote: !grounded };
}

function mask(result: Observation, key: string) {
  // Hide the action sequence and record IDs. No votes for an unseen
  // citation, even if the source is present elsewhere in the library.
  const ids = [...new Set([...result.reads, ...result.citations].map((r) => r.id))].sort((a, b) =>
    digest([key, a]).localeCompare(digest([key, b])),
  );
  const label = (id: string) => "r" + (ids.indexOf(id) + 1);
  const scrub = (text: string) => ids.reduce((s, id) => s.replaceAll(id, label(id)), text);
  const shown = [
    ...new Map(
      result.reads.map((r) => [digest([r.id, r.body]), { id: label(r.id), text: r.body }]),
    ).values(),
  ].sort((a, b) => a.id.localeCompare(b.id));
  const support = result.citations.map((c) => ({
    id: label(c.id),
    quote: c.quote,
    quoteAuthor: c.quoteAuthor && scrub(c.quoteAuthor),
    quoteIsSelf: c.quoteIsSelf,
    note: c.note && scrub(c.note),
  }));
  return { key, answer: scrub(result.answer), shown, support };
}

export function adjudicate(
  left: Study,
  right: Study,
  [action, ...paths]: string[],
  library = worlds(left.plan.bank, true),
) {
  const arms = [left, right];
  const { source: leftSource, location: l, ...one } = left.plan;
  const { source: rightSource, location: r, ...two } = right.plan;
  if (
    l === r ||
    leftSource === rightSource ||
    digest(one) !== digest(two) ||
    (one.bank !== "practice" && (!one.catalog || !one.guard))
  )
    throw Error("Unpaired candidates");
  const { scenes, pairs } = library;
  const ids = new Map(
    library.versions.flatMap((v) => v.requests.map((q) => [q.i, q.ids] as const)),
  );
  if (
    digest(scenes) !== one.rosterDigest ||
    one.order.length !== scenes.length ||
    arms.some((a) => a.captured.size !== scenes.length || scenes.some((_, i) => !a.captured.has(i)))
  )
    throw Error("Unfinished comparison");
  const keys = arms.map((a) =>
    scenes.map((_, i) => {
      const response = reply(a.captured.get(i));
      return response ? digest([a.plan, i, response]).slice(0, 20) : null;
    }),
  );
  const rows = scenes
    .map(({ ask, current, past, answer, reason }, i) => ({
      ask,
      current,
      past,
      reference: answer,
      reason,
      drafts: arms
        .flatMap((a, j) => {
          const result = reply(a.captured.get(i));
          return result ? [mask(result, keys[j]![i]!)] : [];
        })
        .sort((a, b) => a.key.localeCompare(b.key)),
    }))
    .filter((r) => r.drafts.length);
  const all = keys.flat().filter((k) => k !== null);
  const required = new Set(all);
  if (required.size !== all.length) throw Error("Duplicate draft");
  if (action === "--anonymous" && !paths.length) return rows;
  if (
    new Set(paths.map((f) => realpathSync(f))).size !== paths.length ||
    paths.length < 2 ||
    paths.length > 3
  )
    throw Error("Need two independent grades");
  const a = votes(paths[0]!, required),
    b = votes(paths[1]!, required);
  const disputed = new Set(all.filter((k) => digest(a.get(k)) !== digest(b.get(k))));
  if (action === "--disagreements" && paths.length === 2)
    return rows
      .map((r) => ({ ...r, drafts: r.drafts.filter((d) => disputed.has(d.key)) }))
      .filter((r) => r.drafts.length);
  if (action !== "--reviewed" || (disputed.size && !paths[2])) throw Error("Need tiebreaks");
  const c = paths[2] ? votes(paths[2], disputed) : undefined;
  const decide = (k: string): Grade => {
    const vote = (p: "committed" | "supported" | "useful") =>
      a.get(k)![p] === b.get(k)![p] ? a.get(k)![p] : c!.get(k)![p];
    return {
      key: k,
      committed: vote("committed"),
      supported: vote("supported"),
      useful: vote("useful"),
    };
  };
  const wins: boolean[][] = [];
  const grades = arms.map((arm, j) => {
    const { stages, record } = diagnosis();
    const counts = {
      stages,
      current: 0,
      completeEvidence: 0,
      exact: 0,
      wrongQuote: 0,
      unsupported: 0,
      wrongChoice: 0,
      choicesWithoutAnswer: 0,
      correct: 0,
      two: 0,
      clarified: 0,
      withinSix: 0,
      oneLookup: 0,
      both: 0,
      opposites: 0,
    };
    const accepted = scenes.map(({ need }, i) => {
      const k = keys[j]![i];
      if (!k) {
        record(need);
        return false;
      }
      const response = reply(arm.captured.get(i))!;
      const g = decide(k);
      const receipt = checkCitation(response, ids.get(i)!, need);
      record(need, {
        currentRead: receipt.current,
        complete: receipt.complete,
        committed: g.committed,
        cited: response.citations.length > 0,
        valid: !receipt.wrongQuote,
        exact: receipt.exact,
        supported: g.supported,
        useful: g.useful,
      });
      if (receipt.current) counts.current++;
      if (receipt.complete && need.length) counts.completeEvidence++;
      if (receipt.exact) counts.exact++;
      if (receipt.wrongQuote) counts.wrongQuote++;
      if (!g.supported) counts.unsupported++;
      if (g.committed && !need.length) counts.choicesWithoutAnswer++;
      if (g.committed && (!g.useful || !need.length)) counts.wrongChoice++;
      if (!g.useful || g.committed !== !!need.length || !receipt.exact) return false;
      if (g.committed) counts.correct++;
      else counts.clarified++;
      if (need.length === 2) counts.two++;
      if (response.reads.length <= 6) counts.withinSix++;
      if (response.actions.filter((s) => s.tool !== "annotate_many").length <= 1)
        counts.oneLookup++;
      return true;
    });
    for (const [a, b] of pairs)
      if (accepted[a] && accepted[b]) {
        counts.both++;
        if (scenes[a]!.need.length && scenes[b]!.need.length) counts.opposites++;
      }
    wins.push(accepted);
    return { ...summarize(arm), ...counts };
  });
  const decisions = wins.map((success) => success.map((v, i) => v && !!scenes[i]!.need.length));
  return {
    graded: required.size,
    meteredStories: meteredStories(
      pairs,
      arms,
      decisions,
      scenes.map((s) => s.need.length > 0),
    ),
    disagreed: disputed.size,
    grades,
    pairs: pairedGain(pairs, wins[0]!, wins[1]!),
    changeInCorrect: pairedGain(pairs, decisions[0]!, decisions[1]!),
  };
}
