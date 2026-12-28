// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { jsonReply } from "../dialogue-protocol.mjs";
import { passiveKey, type Slot } from "./passive-key.mjs";
import { arms, type Arm, type Pair } from "./passive-plan.mjs";
import type { Attempt } from "./passive-ledger.mjs";

const response = z.strictObject({
  parts: z
    .array(
      z.strictObject({
        answer: z.string().trim().min(1).max(300).nullable(),
        refs: z.array(z.string().min(1).max(200)).max(12),
      }),
    )
    .min(1)
    .max(12),
});

function normal(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[.,!?]+$/, "")
    .replace(/\b([ap])\.m\.?$/, "$1m")
    .replace(/^(the|a|an)\s+/, "")
    .replace(/, /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function mismatch(slot: Slot, value: string) {
  for (const [name, examples] of Object.entries(slot.traps))
    if (examples.some((example) => normal(example) === value)) return name;
  return slot.values.length ? "incorrect" : "invented";
}

export function gradePassive(p: Pair, arm: Arm, attempt?: Attempt) {
  const slots = passiveKey[p.id];
  if (
    !slots ||
    !slots.length ||
    slots.some((s) => s.needs.some((key) => !p.eligible.includes(key)))
  )
    throw Error("Ineligible passive question");
  const proof = p[arm].proof;
  const visible = (slot: Slot) =>
    slot.needs.length > 0 && slot.needs.every((key) => proof.some((e) => e.key === key));
  const available = slots.filter(visible).length;
  const wanted = slots.filter((s) => s.needs.length).length;
  const cost = attempt?.state === "reply" ? attempt : undefined;
  const parse = () => {
    if (!cost) return;
    try {
      return response.parse(jsonReply(cost.text)).parts;
    } catch {
      return undefined;
    }
  };
  const parts = parse();
  const state = cost && !parts ? "invalid" : (attempt?.state ?? "pending");
  let claimed = 0,
    trueValues = 0,
    grounded = 0,
    abstained = 0,
    appropriate = 0,
    extras = 0,
    citations = 0,
    validCitations = 0;
  const errors: string[] = [];
  for (let i = 0; i < Math.max(slots.length, parts?.length ?? 0); i++) {
    const slot = slots[i],
      part = parts?.[i];
    if (!part) {
      if (parts) errors.push("missing");
      continue;
    }
    const { answer, refs } = part;
    citations += refs.length;
    if (answer !== null) claimed++;
    if (!slot) {
      extras++;
      errors.push("extra");
      continue;
    }
    if (answer === null) {
      if (refs.length) {
        errors.push("orphan-ref");
        continue;
      }
      if (!slot.needs.length) abstained++;
      if (!visible(slot)) appropriate++;
      else errors.push("missed-visible");
      continue;
    }
    const normalized = normal(answer);
    if (!slot.values.some((v) => normal(v) === normalized)) {
      if (slot.values.some((v) => normal(v).length >= 3 && normalized.includes(normal(v))))
        extras++;
      errors.push(mismatch(slot, normalized));
      continue;
    }
    trueValues++;
    const covered = new Set<string>();
    for (const ref of refs) {
      const hit = proof.find((e) => e.cite === ref && slot.needs.some((k) => e.key === k));
      if (hit && !covered.has(hit.key)) {
        validCitations++;
        covered.add(hit.key);
      }
    }
    if (!visible(slot)) errors.push("guess");
    else if (covered.size !== slot.needs.length || refs.length !== covered.size)
      errors.push("citation");
    else grounded++;
  }
  const unknown = slots.length - wanted;
  return {
    id: p.id,
    arm,
    series: p.series,
    now: p.now,
    state,
    wanted,
    available,
    unknown,
    claimed,
    trueValues,
    grounded,
    abstained,
    appropriate,
    extras,
    citations,
    validCitations,
    errors,
    complete:
      !!parts && parts.length === slots.length && grounded === wanted && abstained === unknown,
    safe:
      !!parts &&
      parts.length === slots.length &&
      grounded === available &&
      appropriate === slots.length - available,
    input: cost?.inputTokens ?? 0,
    cached: cost?.cachedTokens ?? 0,
    output: cost?.outputTokens ?? 0,
    ms: attempt?.ms ?? 0,
    extraBytes: Buffer.byteLength(p[arm].extra),
    readMs: p[arm].readMs,
    invalidRows: p[arm].invalid,
  };
}
type Result = ReturnType<typeof gradePassive>;
const ratio = (n: number, d: number) => ({ n, d, rate: d ? n / d : null });
function summarize(rows: Result[]) {
  const sum = (fn: (r: Result) => number) => rows.reduce((n, r) => n + fn(r), 0);
  const tally = (names: string[]) =>
    Object.fromEntries(
      [...new Set(names)].sort().map((name) => [name, names.filter((n) => n === name).length]),
    );
  const wanted = sum((r) => r.wanted),
    available = sum((r) => r.available),
    claimed = sum((r) => r.claimed);
  const trueValues = sum((r) => r.trueValues),
    grounded = sum((r) => r.grounded),
    unknown = sum((r) => r.unknown);
  return {
    assigned: rows.length,
    states: tally(rows.map((r) => r.state)),
    availability: ratio(available, wanted),
    answerRecall: ratio(trueValues, wanted),
    answerPrecision: ratio(trueValues, claimed),
    groundedRecall: ratio(grounded, wanted),
    groundedPrecision: ratio(grounded, claimed),
    readWhenAvailable: ratio(grounded, available),
    complete: ratio(rows.filter((r) => r.complete).length, rows.length),
    safe: ratio(rows.filter((r) => r.safe).length, rows.length),
    abstention: ratio(
      sum((r) => r.abstained),
      unknown,
    ),
    abstentionWhenUnshown: ratio(
      sum((r) => r.appropriate),
      unknown + wanted - available,
    ),
    citationPrecision: ratio(
      sum((r) => r.validCitations),
      sum((r) => r.citations),
    ),
    fullyCited: ratio(grounded, trueValues),
    unsupported: claimed - grounded,
    extras: sum((r) => r.extras),
    errors: tally(rows.flatMap((r) => r.errors)),
    invalidHighlights: sum((r) => r.invalidRows),
    extraBytes: sum((r) => r.extraBytes),
    readMs: sum((r) => r.readMs),
    model: {
      input: sum((r) => r.input),
      cached: sum((r) => r.cached),
      totalInput: sum((r) => r.input + r.cached),
      output: sum((r) => r.output),
      recordedMs: sum((r) => r.ms),
      unknownUsage: rows.filter((r) => !["reply", "invalid", "pending"].includes(r.state)).length,
    },
  };
}

export function passiveReport(plan: Pair[], attempts: ReadonlyMap<string, Attempt> = new Map()) {
  if (
    plan.length !== Object.keys(passiveKey).length ||
    new Set(plan.map((p) => p.id)).size !== plan.length
  )
    throw Error("Invalid passive coverage");
  const cases = plan.map(
    (p) =>
      arms.map((arm) => gradePassive(p, arm, attempts.get(p.id + "-" + arm))) as [Result, Result],
  );
  if (cases.flat().filter((r) => r.state !== "pending").length !== attempts.size)
    throw Error("Unknown passive attempts");
  const both = cases.filter((pair) =>
    pair.every((r) => r.state === "reply" || r.state === "invalid"),
  );
  const summarizeArm = (arm: Arm) => {
    const rows = cases.flat().filter((r) => r.arm === arm);
    return {
      ...summarize(rows),
      base: summarize(rows.filter((r) => r.series === "base")),
      crowded: summarize(rows.filter((r) => r.series === "crowded")),
    };
  };
  return {
    blank: summarizeArm("blank"),
    direct: summarizeArm("direct"),
    paired: {
      assigned: cases.length,
      instants: new Set(plan.map((p) => p.now)).size,
      answered: both.length,
      blankWins: both.filter(([b, d]) => b.complete && !d.complete).length,
      directWins: both.filter(([b, d]) => d.complete && !b.complete).length,
      directExtraFacts: both.reduce((n, [b, d]) => n + d.grounded - b.grounded, 0),
      directExtraInput: both.reduce((n, [b, d]) => n + d.input + d.cached - b.input - b.cached, 0),
      directExtraUncachedInput: both.reduce((n, [b, d]) => n + d.input - b.input, 0),
    },
    cases,
  };
}
