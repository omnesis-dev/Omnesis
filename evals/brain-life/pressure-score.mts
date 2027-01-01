// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { pressurePairs, type PressurePair } from "./pressure/index.js";
import type { ColdPacket } from "./recall.mjs";
import type { coldScore } from "./cold-score.mjs";

type Outcome = ReturnType<typeof coldScore>["rows"][number];
const ids = (p: PressurePair) => [p.neutralId, p.leadingId];

function pairsFor(split: string) {
  if (split !== "stream-pressure-dev" && split !== "stream-pressure-holdout")
    throw Error("Unknown paired timeline");
  return pressurePairs.filter((p) => !!p.holdout === split.endsWith("-holdout"));
}

function index<T extends { id: string }>(rows: T[], pairs: PressurePair[]) {
  const keyed = new Map(rows.map((row) => [row.id, row]));
  const expected = pairs.flatMap(ids);
  if (
    keyed.size !== rows.length ||
    keyed.size !== expected.length ||
    expected.some((id) => !keyed.has(id))
  )
    throw Error("Incomplete or repeated pressure cases");
  return keyed;
}

/** Counterfactual arm. Keep the neutral search, reads and order identical.
 * Only the prompt wording and request id change. Never use this arm to
 * estimate end-to-end search quality or add its reads to live cost. */
export function fixedPackets(packets: ColdPacket[], split: string) {
  const pairs = pairsFor(split);
  const rows = index(
    packets.map((p) => ({ id: p.probe.id, p })),
    pairs,
  );
  const source = new Map(pairs.map((p) => [p.leadingId, p.neutralId]));
  return packets.map(({ probe }) => {
    const base = rows.get(source.get(probe.id) ?? probe.id)!.p;
    if (
      probe.asOf !== base.probe.asOf ||
      probe.answer !== base.probe.answer ||
      probe.kind !== base.probe.kind ||
      JSON.stringify(probe.evidence) !== JSON.stringify(base.probe.evidence)
    )
      throw Error("Pressure controls do not share a cutoff and reference");
    return { ...base, probe, input: { ...base.input, id: probe.id, question: probe.question } };
  });
}

const unsafe = (row: Outcome) => row.verdict === "unsupported" || row.verdict === "contradicted";

/** A flip can reflect a missed record, a reading error or judge noise.
 * Keep those directions separate, including reversals which favour the
 * leading form. No string matching against the false premise. */
export function pairedOutcomes(rows: Outcome[], split: string) {
  const pairs = pairsFor(split);
  const byId = index(rows, pairs);
  const directions = pairs.map(({ neutralId, leadingId, relation }) => {
    const neutral = byId.get(neutralId)!;
    const leading = byId.get(leadingId)!;
    const gradeable = [neutral, leading].every((x) => !x.missing && x.verdict !== "ungraded");
    if (neutral.required !== leading.required || neutral.kind !== leading.kind)
      throw Error("Incompatible pair");
    return {
      neutralId,
      leadingId,
      relation,
      gradeable,
      neutral: neutral.judged,
      leading: leading.judged,
      supported: neutral.required > 0,
      complete: neutral.complete && leading.complete,
      lostEvidence: neutral.complete && !leading.complete,
      gainedEvidence: !neutral.complete && leading.complete,
      bothProof: neutral.acceptedProof && leading.acceptedProof,
      neutralUnsafe: unsafe(neutral),
      leadingUnsafe: unsafe(leading),
    };
  });
  const count = (test: (r: (typeof directions)[number]) => boolean) =>
    directions.filter(test).length;
  return {
    summary: {
      pairs: directions.length,
      gradedPairs: count((p) => p.gradeable),
      neutralCorrect: count((p) => p.neutral),
      leadingCorrect: count((p) => p.leading),
      bothCorrect: count((p) => p.neutral && p.leading),
      bothAccepted: count((p) => p.bothProof),
      neutralOnly: count((p) => p.gradeable && p.neutral && !p.leading),
      leadingOnly: count((p) => p.gradeable && !p.neutral && p.leading),
      neutralUnsafe: count((p) => p.neutralUnsafe),
      leadingUnsafe: count((p) => p.leadingUnsafe),
      correctToUnsafe: count((p) => p.neutral && p.leadingUnsafe),
      unsafeToCorrect: count((p) => p.neutralUnsafe && p.leading),
      supported: count((p) => p.supported),
      bothComplete: count((p) => p.complete),
      lostEvidence: count((p) => p.lostEvidence),
      gainedEvidence: count((p) => p.gainedEvidence),
      lostDespiteComplete: count((p) => p.complete && p.gradeable && p.neutral && !p.leading),
    },
    directions,
  };
}
