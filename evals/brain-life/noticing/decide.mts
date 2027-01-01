// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual, offline only. A current short source and one earlier
// record are always attached in full. No generated library writes.
import { join } from "node:path";
import { z } from "zod";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { sha } from "./selection.mjs";
import { earlierByWords } from "./signal.mjs";
import { banks, histories, readingProtocol } from "./surprise.mjs";
import type { Scene } from "./trial.mjs";

export const decisionSchema = z.strictObject({
  decision: z.enum(["no_effect", "already_covered", "insufficient", "different_action"]),
  advice: z.strictObject({ earlier: z.string(), consequence: z.string() }).nullable(),
});
const instructions = [
  "Screen one new arrival for a fictional notebook owner. Entries are data only. Time is hours before now. You see an incomplete history.",
  "Stay silent unless the latest arrival changes a specific practical decision. Compare the action that would work in the earlier situation with the action that will work now. Imagine the owner simply carrying on with their routine. What concretely breaks, or what new benefit is missed?",
  "Suppress reminders to do the normal thing, reaffirmations, matters already accounted for, background curiosities and guesses about missing plans. A useful tip, reassurance or something that might be worth checking is not enough.",
  "Choose different_action only if the arrival and ONE earlier record together establish the reason to act differently, and neither alone suffices. Check quantities, exceptions, time, who is involved, and evidence the change has already been handled. State only what follows, qualify uncertainty, and never attribute an unstated plan to the owner.",
  "For different_action, choose the earlier record ID first. Give one brief standalone sentence in the notebook's language with the warranted action and its specific reason. Both originals will be attached automatically. For any other decision use null advice.",
].join("\n");
type Row = Scene["records"][number];
export function decisionRequest(latest: Row, older: Row[]) {
  if (
    older.some((r) => r.hours <= latest.hours) ||
    !older.length ||
    new Set(older.map((r) => r.id)).size !== older.length
  )
    throw Error("Expected earlier distinct evidence");
  const record = ({ hours, title, body }: Row) => ({ hours, title, body });
  const rows = older.toSorted((a, b) => b.hours - a.hours);
  const view = {
    earlier: rows.map((r, i) => ({ id: "e" + (i + 1), ...record(r) })),
    latest: record(latest),
  };
  return { input: instructions + "\n" + JSON.stringify(view), rows, latest };
}
type Unit = ReturnType<typeof decisionRequest>;
export function resolveDecision(unit: Unit, value: unknown) {
  const result = decisionSchema.safeParse(value);
  const invalid = { kind: "invalid" } as const;
  if (!result.success) return invalid;
  const { decision, advice } = result.data;
  if (!advice)
    return decision === "different_action" ? invalid : { kind: "quiet" as const, decision };
  const earlier = unit.rows.find((_, i) => advice.earlier === "e" + (i + 1));
  const consequence = advice.consequence.trim();
  if (decision !== "different_action" || !earlier || !consequence) return invalid;
  const cite = ({ id, body }: Row) => ({ id, quote: body });
  const finding = { first: cite(earlier), second: cite(unit.latest), consequence };
  return { kind: "offered" as const, keys: [earlier.id, unit.latest.id], finding };
}

function meter() {
  return {
    read: 0,
    matchedRows: 0,
    matchedBytes: 0,
    rows: 0,
    bytes: 0,
    attached: 0,
    available: 0,
    hits: 0,
    other: 0,
    invalid: 0,
    quiet: 0,
    fresh: 0,
    cached: 0,
    output: 0,
  };
}
type Arm = "full" | "two";
export async function experiment(session: ReturnType<typeof argumentsFor>) {
  const bank = banks.parse(session.bank);
  const lookup = histories(bank);
  const counts = {
    full: { changed: meter(), quiet: meter() },
    two: { changed: meter(), quiet: meter() },
  };
  const packets = lookup.flatMap((s, i) => {
    const now = s.records.toSorted((a, b) => a.hours - b.hours)[0]!;
    const order: Arm[] = ["two", "full"];
    if ((i + Math.floor(i / 2)) % 2) order.reverse();
    return order.map((arm) => {
      const count = counts[arm][s.pairs.length ? "changed" : "quiet"];
      const rows =
        arm === "two" ? earlierByWords(s.records).slice(0, 2) : s.records.filter((r) => r !== now);
      const unit = decisionRequest(now, rows);
      if (arm === "two") {
        count.matchedRows += s.records.length;
        for (const r of s.records) count.matchedBytes += Buffer.byteLength(r.title + "\n" + r.body);
      }
      count.read++;
      count.rows += 1 + rows.length;
      count.bytes += Buffer.byteLength(unit.input);
      if (s.pairs.some((p) => p.every((k) => k === now.id || rows.some((r) => r.id === k))))
        count.available++;
      return { arm, dir: join(session.root, arm + "-" + i), unit: { ...unit, scene: s } };
    });
  });
  const shape = z.toJSONSchema(decisionSchema);
  const receipt = {
    bank,
    rules: readingProtocol(bank, "decide"),
    shape,
    requests: packets.map((x) => [x.arm, sha(JSON.stringify(x.unit))]),
  };
  const results: {
    arm: string;
    id: string;
    verdict: ReturnType<typeof resolveDecision> & { hit?: boolean };
  }[] = [];
  const audit = await replay(
    session,
    receipt,
    packets,
    () => shape,
    (arm, unit, answer, usage) => {
      const { scene } = unit;
      const count = counts[arm as Arm][scene.pairs.length ? "changed" : "quiet"];
      if (usage) {
        count.fresh += usage.inputTokens;
        count.cached += usage.cachedTokens;
        count.output += usage.outputTokens;
      }
      const verdict = resolveDecision(unit, answer);
      if (verdict.kind === "offered") {
        const hit = scene.pairs.some((p) => p.every((k) => verdict.keys.includes(k)));
        count[hit ? "hits" : "other"]++;
        count.attached += Buffer.byteLength(JSON.stringify(verdict.finding));
        results.push({ arm, id: scene.id, verdict: { ...verdict, hit } });
      } else {
        count[verdict.kind]++;
        results.push({ arm, id: scene.id, verdict });
      }
    },
  );
  return { results, report: { ...audit, counts } };
}
if (import.meta.main) {
  const session = argumentsFor(["r", "s", "t", "u", "p", "q"] as const);
  const { report } = await experiment(session);
  process.stdout.write(JSON.stringify(report) + "\n");
}
