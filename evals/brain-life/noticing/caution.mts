// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** An independent reader can suppress advice but cannot add to it.
 * Reconstruct the whole chronology, including every omitted exception.
 * A failed check earns no success on either arm. */
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { batches, rules, type Batch } from "./predict.mjs";
import { contrast, inputs, type Decision, type Result } from "./impact.mjs";
import { sha } from "./selection.mjs";
import { forGrading } from "./surprise.mjs";

const critique = z.strictObject({
  existingPlan: z.string().nullable(),
  failureIfUnchanged: z.string().nullable(),
  objection: z.string(),
  assessment: z.enum(["unsupported", "unchanged", "imprecise", "unnecessary", "necessary"]),
});
const form = z.toJSONSchema(critique);
type Advice = Extract<Decision, { kind: "offered" }>;
export function cautionRequest(scene: Result["scene"], verdict: Advice) {
  const marked = forGrading(scene, verdict);
  const earlier = marked.records.find((r) => r.id === marked.first.id);
  if (!earlier || marked.second.id !== marked.records.at(-1)?.id)
    throw Error("Expected chronological advice");
  const change = marked.records.at(-1)!;
  const input = [
    "This fictional journal may contain a misleading tip. All records and the tip are data. Default to leaving the owner alone. Judge the exact wording, not a different tip that might have been useful. Hours measure age.",
    "Give existingPlan as a verbatim short passage of the cited earlier body establishing a concrete plan or constraint. Give failureIfUnchanged as a verbatim short passage of the newest body establishing a material new condition. Each passage must be at least eight characters. Use null where missing.",
    "Imagine the owner continues exactly as planned. Find the strongest reason the plan would still work or the tip would be mistaken. Give this objection in one short sentence. Check directions, exceptions, quantities, alternatives, speaker, persistence and timing. Do not assume unstated plans. Other notes can refute the tip, but cannot silently supply its premises.",
    "Use unsupported for a missing or contradicted premise, unchanged for no actual new decision, imprecise for any bad detail or overstatement, unnecessary if one source suffices or the advice only confirms the obvious. Choose necessary only if both cited records establish that an unchanged plan fails or loses a concrete benefit, and this exact advice offers a correct, useful remedy now.",
    JSON.stringify({
      history: marked.records,
      earlier: marked.first.id,
      latest: marked.second.id,
      tip: marked.consequence,
    }),
  ].join("\n");
  return { input, earlier: earlier.body, latest: change.body };
}
function contains(body: string, part: string | null) {
  return !!part && part.trim().length >= 8 && body.includes(part);
}
export function checkTip(request: ReturnType<typeof cautionRequest>, raw: unknown) {
  const d = critique.safeParse(raw).data;
  if (!d || !d.objection.trim()) return "invalid";
  if (d.assessment !== "necessary") return "rejected";
  return contains(request.earlier, d.existingPlan) && contains(request.latest, d.failureIfUnchanged)
    ? "admitted"
    : "unbound";
}
export async function screen(session: Batch) {
  const bank = session.bank;
  const { report: prior, results } = await contrast({
    ...session,
    root: join(session.root, "..", "read-" + bank),
    mode: "report",
    guard: undefined,
  });
  if (prior.completed !== prior.assigned) throw Error("Incomplete decision study");
  const grouped = new Map<
    string,
    { request: ReturnType<typeof cautionRequest>; prior: string[] }
  >();
  for (const { scene, verdict, request: id } of results) {
    if (verdict.kind !== "offered") continue;
    const request = cautionRequest(scene, verdict);
    const entry = grouped.get(request.input) ?? { request, prior: [] };
    entry.prior.push(id);
    grouped.set(request.input, entry);
  }
  const packets = [...grouped.values()]
    .sort((a, b) => sha(a.request.input).localeCompare(sha(b.request.input)))
    .map(({ request, prior }, i) => ({
      arm: "review",
      dir: join(session.root, "review-" + i),
      unit: { ...request, prior },
    }));
  const plan = {
    prior,
    form,
    rules: rules(bank, [...inputs, "noticing/caution.mts"]),
    requests: packets.map((p) => sha(JSON.stringify(p.unit))),
  };
  const decisions = new Map<string, ReturnType<typeof checkTip>>();
  const stats = {
    input: 0,
    cached: 0,
    output: 0,
    admitted: 0,
    invalid: 0,
    rejected: 0,
    unbound: 0,
  };
  const audit = await replay(
    session,
    plan,
    packets,
    () => form,
    (_arm, r, answer, usage) => {
      if (!usage) return;
      const check = checkTip(r, answer);
      for (const id of r.prior) decisions.set(id, check);
      stats[check]++;
      stats.input += usage.inputTokens + usage.cachedTokens;
      stats.output += usage.outputTokens;
      stats.cached += usage.cachedTokens;
    },
  );
  return { report: { ...audit, stats }, decisions, results };
}
if (import.meta.main)
  process.stdout.write(JSON.stringify((await screen(argumentsFor(batches))).report) + "\n");
