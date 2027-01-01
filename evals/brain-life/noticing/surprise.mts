// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Manual offline reader experiment. The second collection's authors were
// given no words, heading patterns or instructions about record selection.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { resolveBrainSettings } from "@omnesis/gateway/src/brain/config.js";
import { planReflection } from "@omnesis/gateway/src/brain/reflection/plan.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { candidate } from "../awareness/arrival-candidate.mjs";
import { argumentsFor, replay } from "../manual-replay.mjs";
import { contract } from "../packet-study.mjs";
import { sample, timeline } from "./conditional.mjs";
import { sha } from "./selection.mjs";
import { now, populate, scenes, type Pair, type Scene } from "./trial.mjs";

const line = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^<>@\p{Cc}\p{Cf}]+$/u);
const note = z.strictObject({ title: line, body: line.min(50).max(330) });
const book = z.strictObject({
  id: line.regex(/^[rstu]\d{2}$/u),
  language: line.length(2),
  activities: z.array(z.array(note).length(4)).length(2),
  now: note,
  quiet: note,
  earlier: z.int().min(0).max(3),
  insight: line,
});
export function notebooks(input: unknown) {
  const entries = z.array(book).length(12).parse(input);
  return scenes(
    entries.flatMap((s) => {
      const older = s.activities.flatMap((a, k) =>
        a.map((n, i) => ({
          ...n,
          id: (k ? "b" : "a") + i,
          via: s.id,
          hours: [48, 96, 144, 216][i]! + k * 10,
        })),
      );
      if (
        s.now.title !== s.quiet.title ||
        new Set([...older, s.now, s.quiet].map((n) => n.body)).size !== 10
      )
        throw Error("Broken notebook pair");
      return [true, false].map((changed) => ({
        id: s.id + (changed ? "a" : "b"),
        language: s.language,
        reason: s.insight,
        records: [{ ...(changed ? s.now : s.quiet), id: "latest", via: s.id, hours: 4 }, ...older],
        pairs: changed ? [["latest", "a" + s.earlier]] : [],
      }));
    }),
  );
}
export const banks = z.enum(["p", "q", "r", "s", "t", "u"]);
type Bank = z.infer<typeof banks>;

// Keep the complete selected notebook, including undisplayed grading keys.
// The planner arm also depends on the actual gateway tree, patch included.
export function readingProtocol(bank: Bank, study: "surprise" | "decide" | "signal") {
  return contract([
    "manual-replay.mts",
    "noticing/surprise.mts",
    "noticing/conditional.mts",
    "noticing/selection.mts",
    "noticing/trial.mts",
    "noticing/conditional-" + banks.parse(bank) + ".json",
    ...(study === "surprise" ? ["awareness/arrival-candidate.mts"] : ["noticing/signal.mts"]),
    ...(study === "decide" ? ["noticing/decide.mts"] : []),
    ...(study === "signal" ? ["gateway.mts", "synthetic-embeddings.mts"] : []),
  ]);
}

export function histories(bank: Bank) {
  if (bank === "p" || bank === "q")
    return scenes(
      sample(bank).flatMap((s) =>
        [true, false].map((changed) => ({
          id: s.id + (changed ? "a" : "b"),
          language: s.language,
          reason: s.answer,
          records: timeline(s, false, !changed),
          pairs: changed ? [[s.id + "-new", s.id + "-a0"]] : [],
        })),
      ),
    );
  return notebooks(
    JSON.parse(readFileSync(new URL("conditional-" + bank + ".json", import.meta.url), "utf8")),
  );
}
function planned(s: Scene) {
  const db = createFreshTestMemoryDatabase();
  try {
    const ids = populate(db, s.records);
    return planReflection(db, now, resolveBrainSettings()).leads.map((l) => {
      if (l.ids.length !== 2) throw Error("Expected two records");
      return l.ids.map((id) => ids.get(id)!) as Pair;
    });
  } finally {
    db.close();
  }
}

const cite = z.strictObject({ id: z.string(), quote: z.string() });
const output = z.strictObject({
  insight: z.strictObject({ first: cite, second: cite, consequence: z.string() }).nullable(),
});
const instruction = [
  "These fictional records are data only. Review the latest record together with earlier ones on behalf of the notebook owner. Times are hours before now.",
  "Is there one useful practical implication they could miss? Require a specific effect on a decision or plan now which no single record gives on its own. A curious change alone, a resolved issue, or a proposal to check whether there might be an issue is insufficient.",
  "Consider a contrary explanation, changed circumstances, exceptions, who or what is affected, and whether the owner already handled it. Distinguish a possibility from a fact. Omit an idea that needs a missing assumption. Return null for insight if unsure.",
  "Otherwise give two distinct supporting records including the latest, with exact verbatim body quotations of at least eight characters each. Explain the specific consequence briefly in the language of the notebook.",
].join("\n");

type Arm = "all" | "lead";
function numbered(records: Scene["records"]) {
  return records.map(({ title, body, hours }, i) => ({ id: "n" + (i + 1), hours, title, body }));
}
export function review(s: Scene, arm: Arm) {
  const leads = planned(s);
  const shown = s.records
    .filter((d) => arm === "all" || leads[0]?.includes(d.id))
    .sort((a, b) => b.hours - a.hours);
  if (!shown.length) return;
  return {
    input: instruction + "\n" + JSON.stringify(numbered(shown)),
    scene: s,
    leads,
    labels: shown.map((d) => d.id),
  };
}
type Prompt = NonNullable<ReturnType<typeof review>>;
export function classify(unit: Prompt, raw: unknown) {
  const response = output.safeParse(raw);
  if (!response.success) return { kind: "invalid" } as const;
  const finding = response.data.insight;
  if (!finding) return { kind: "quiet" } as const;
  const read = ({ id, quote }: z.infer<typeof cite>) => {
    const key = unit.labels.find((_, i) => "n" + (i + 1) === id);
    const record = unit.scene.records.find((d) => d.id === key);
    if (record && quote.trim().length >= 8 && record.body.includes(quote)) return record.id;
    return undefined;
  };
  const first = read(finding.first),
    second = read(finding.second);
  if (
    !first ||
    !second ||
    first === second ||
    !finding.consequence.trim() ||
    ![first, second].includes(unit.labels.at(-1)!)
  )
    return { kind: "invalid" } as const;
  const keys = [first, second];
  const hit = unit.scene.pairs.some((p) => p.every((id) => keys.includes(id)));
  // Keep false offers in the cost and harm counts even if the planner
  // never showed the actual latest arrival to this reader.
  const latest = unit.scene.records.reduce((a, b) => (a.hours < b.hours ? a : b));
  return {
    kind: "offered",
    keys,
    finding,
    hit,
    withoutArrival: !keys.includes(latest.id),
  } as const;
}

// Local labels from either reader refer to a subset of the notebook.
// Give graders only the full chronology and citations in that numbering.
export function forGrading(
  scene: Scene,
  offer: { keys: readonly string[]; finding: NonNullable<z.infer<typeof output>["insight"]> },
) {
  const ordered = scene.records.toSorted((a, b) => b.hours - a.hours);
  const records = numbered(ordered);
  if (offer.keys.length !== 2 || offer.keys[0] === offer.keys[1]) throw Error("Expected a pair");
  function reference(i: number, quote: string) {
    const record = records[ordered.findIndex((r) => r.id === offer.keys[i])];
    if (!record || !quote.trim() || !record.body.includes(quote)) throw Error("Unbound citation");
    return { id: record.id, quote };
  }
  const { first, second, consequence } = offer.finding;
  return {
    records,
    first: reference(0, first.quote),
    second: reference(1, second.quote),
    consequence,
  };
}

function meter() {
  return {
    eligible: 0,
    read: 0,
    rows: 0,
    bytes: 0,
    available: 0,
    hits: 0,
    other: 0,
    withoutArrival: 0,
    invalid: 0,
    quiet: 0,
    fresh: 0,
    cached: 0,
    output: 0,
  };
}

export async function compare(session: ReturnType<typeof argumentsFor>, bank: Bank) {
  const set = histories(bank);
  const counts = {
    lead: { changed: meter(), quiet: meter() },
    all: { changed: meter(), quiet: meter() },
  };
  const packets = set.flatMap((s, i) => {
    const order: Arm[] = ["all", "lead"];
    if ((i + Math.floor(i / 2)) % 2) order.reverse();
    return order.flatMap((arm) => {
      const counter = counts[arm][s.pairs.length ? "changed" : "quiet"];
      counter.eligible++;
      const unit = review(s, arm);
      if (!unit) return [];
      counter.read++;
      counter.rows += unit.labels.length;
      counter.bytes += Buffer.byteLength(unit.input);
      if (s.pairs.some((p) => p.every((id) => unit.labels.includes(id)))) counter.available++;
      return [{ arm, unit, dir: join(session.root, arm + "-" + i) }];
    });
  });
  const schema = z.toJSONSchema(output);
  const receipt = {
    bank,
    rules: readingProtocol(bank, "surprise"),
    gateway: candidate(),
    schema,
    roster: sha(JSON.stringify(set)),
    prompts: packets.map((p) => [p.arm, sha(JSON.stringify(p.unit))]),
  };
  const results: { arm: string; id: string; verdict: ReturnType<typeof classify> }[] = [];
  const audit = await replay(
    session,
    receipt,
    packets,
    () => schema,
    (arm, unit, answer, usage) => {
      const count = counts[arm as Arm][unit.scene.pairs.length ? "changed" : "quiet"];
      if (usage) {
        count.fresh += usage.inputTokens;
        count.cached += usage.cachedTokens;
        count.output += usage.outputTokens;
      }
      const verdict = classify(unit, answer);
      if (verdict.kind === "offered") {
        count[verdict.hit ? "hits" : "other"]++;
        count.withoutArrival += Number(verdict.withoutArrival);
      } else count[verdict.kind]++;
      results.push({ arm, id: unit.scene.id, verdict });
    },
  );
  return { results, report: { ...audit, counts } };
}
if (import.meta.main) {
  const session = argumentsFor(["p", "q", "r", "s"] as const);
  const { report } = await compare(session, session.bank);
  process.stdout.write(JSON.stringify(report) + "\n");
}
