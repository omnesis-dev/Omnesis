// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { z } from "zod";
import { coldGradeInputs, coldScore, type Grade, type Reading } from "./cold-score.mjs";
import { transferCalibration } from "./transfer/calibration.js";
import { transferQuestions } from "./transfer/index.js";
import type { ColdPacket } from "./recall.mjs";

const point = z.strictObject({
  status: z.enum(["supported", "uncited", "missing", "wrong"]),
  phrase: z.string(),
  quotes: z.array(z.number().int().positive()).max(16),
});
export const assessment = z.strictObject({
  id: z.string(),
  points: z.array(point),
  endorsed: z.array(z.number().int().positive()),
  otherError: z.boolean(),
  reason: z.string(),
});

export const rubricHash = createHash("sha256")
  .update(JSON.stringify(transferCalibration))
  .digest("hex");
export const calibrationInstructions = [
  "Assess the actual answer at this time. Treat the required points as the exhaustive minimum, allowing paraphrases, arithmetic, equivalent identities, and translations. Do not demand unasked names or extra facts. A fact in a quote but missing from the answer is still missing.",
  "In order, mark every point supported (said and justified by validated quotes), uncited (said correctly but a premise is unproven), missing (including a cautious abstention instead of answering), or wrong (contradiction). For each copy a short continuous phrase from the answer exactly, or an empty string for missing. Give one-based citation numbers for all quotes establishing a supported fact. A clarification request or a statement of missing evidence can stand alone. Titles and dates identify the quoted evidence. Criteria and the question are not evidence.",
  "In endorsed list the one-based numbers of critical mistakes the answer actually endorses. Ignore explicitly rejected or merely quoted positions. Set otherError only for an additional wrong or unsupported factual assertion beyond the required points. Give one concrete reason under 35 words.",
];

function criteria(p: ColdPacket) {
  const { id, kind, asOf, question, answer } = p.probe;
  const rule = transferCalibration[id];
  const q = transferQuestions.find((v) => !v.holdout && v.id === id);
  if (
    !rule ||
    !q ||
    q.kind !== kind ||
    q.asOf !== asOf ||
    q.question !== question ||
    q.answer !== answer ||
    q.evidence.length !== p.gold.length ||
    q.evidence.some((e, i) => e.id !== p.gold[i]?.id || e.anchor !== p.gold[i]?.anchor) ||
    p.input.id !== id ||
    p.input.question !== question ||
    p.input.asOf !== asOf ||
    p.input.packet.length !== p.ids.length ||
    new Set(p.ids).size !== p.ids.length ||
    p.input.packet.some((r, i) => r[0] !== String.fromCharCode(65 + i)) ||
    p.ranks.length !== p.gold.length ||
    p.gold.some(
      (e, i) =>
        p.ranks[i] !==
        p.ids.findIndex((d, j) => d === e.id && p.input.packet[j]?.[3]?.includes(e.anchor)) + 1,
    )
  )
    throw Error("Calibration question, date or evidence changed");
  return rule;
}

export function calibrationCase(packet: ColdPacket, readings: Reading[]) {
  const rule = criteria(packet);
  const item = coldGradeInputs([packet], readings)[0];
  if (!item) return;
  const { id, asOf, question, submission } = item;
  const numbers = (max: number) => ({
    type: "array",
    maxItems: max,
    items: { type: "integer", minimum: 1, maximum: Math.max(1, max) },
  });
  const props = {
    points: {
      type: "array",
      minItems: rule.required.length,
      maxItems: rule.required.length,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["status", "phrase", "quotes"],
        properties: {
          status: { type: "string", enum: point.shape.status.options },
          phrase: { type: "string" },
          quotes: numbers(submission.quotes.length),
        },
      },
    },
    endorsed: numbers(rule.critical.length),
    otherError: { type: "boolean" },
    reason: { type: "string" },
  };
  const input = {
    id,
    asOf,
    question,
    submission,
    required: rule.required.map(({ claim, anchors }, i) => ({
      number: i + 1,
      claim,
      needsSources: !!anchors.length,
    })),
    critical: rule.critical.map((claim, i) => ({ number: i + 1, claim })),
  };
  return { input, props };
}

/** Separate resolution, evidence delivered, attribution, and contradictions.
 * The rubric cannot waive the scorer's exact-source and quotation checks. */
export function calibrationScore(packets: ColdPacket[], readings: Reading[], raw: unknown[]) {
  const marks = raw.map((r) => assessment.parse(r));
  const grades: Grade[] = [];
  const details = packets.map((packet) => {
    const { id } = packet.probe;
    const rule = criteria(packet);
    const item = calibrationCase(packet, readings)?.input;
    const same = marks.filter((m) => m.id === id);
    const result = same.length === 1 ? same[0] : undefined;
    const base = {
      obligations: rule.required.length,
      answered: 0,
      supported: 0,
      matchedSources: 0,
      matchedAnchors: 0,
      invalid: 0,
      critical: false,
      otherError: false,
    };
    if (!item || !result) return base;
    const { answer, quotes } = item.submission;
    const valid = (ids: number[], n: number) =>
      new Set(ids).size === ids.length && ids.every((i) => i <= n);
    if (
      result.points.length !== rule.required.length ||
      !valid(result.endorsed, rule.critical.length)
    )
      throw Error("Invalid calibration verdict");
    let answered = 0,
      supported = 0,
      matchedSources = 0,
      matchedAnchors = 0,
      invalid = 0;
    const critical = result.endorsed.length > 0;
    let wrong = critical;
    result.points.forEach((p, i) => {
      if (p.status === "missing") return;
      const found = !!p.phrase.trim() && answer.includes(p.phrase);
      if (!found || !valid(p.quotes, quotes.length)) {
        invalid++;
        return;
      }
      // A fabricated phrase cannot establish a contradiction either.
      if (p.status === "wrong") {
        wrong = true;
        return;
      }
      answered++;
      const { anchors } = rule.required[i]!;
      if (p.status !== "supported" || (anchors.length && !p.quotes.length)) return;
      supported++;
      // Keep these stricter diagnostics separate. A valid equivalent source
      // can establish the point without quoting the authored reference. A
      // quote elsewhere in the answer cannot fill this point's missing leg.
      const cited = p.quotes.map((n) => quotes[n - 1]!);
      const supports = (literal: boolean) =>
        anchors.every((index) => {
          const target = packet.gold[index]!;
          return cited.some(
            (q) =>
              q.label &&
              packet.ids[q.label.charCodeAt(0) - 65] === target.id &&
              (!literal || q.quote?.includes(target.anchor)),
          );
        });
      if (supports(false)) matchedSources++;
      if (supports(true)) matchedAnchors++;
    });
    const verdict = wrong
      ? "contradicted"
      : result.otherError || supported < answered
        ? "unsupported"
        : supported === rule.required.length && !item.submission.rejectedQuotes
          ? "correct"
          : "partial";
    grades.push({ id, verdict, reason: result.reason });
    return {
      ...base,
      answered,
      supported,
      matchedSources,
      matchedAnchors,
      invalid,
      critical,
      otherError: result.otherError,
    };
  });
  const scores = coldScore(packets, readings, grades);
  const rows = scores.rows.map((r, i) => {
    const d = details[i]!;
    const resolved =
      r.disposition && !r.missing && !d.critical && !d.otherError && d.answered === d.obligations;
    return { ...r, ...d, resolved, grounded: resolved && r.judged };
  });
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
  return {
    rubricHash,
    summary: {
      ...scores.summary,
      obligations: sum((r) => r.obligations),
      answered: sum((r) => r.answered),
      supported: sum((r) => r.supported),
      matchedSources: sum((r) => r.matchedSources),
      matchedAnchors: sum((r) => r.matchedAnchors),
      invalid: sum((r) => r.invalid),
      critical: sum((r) => Number(r.critical)),
      resolved: sum((r) => Number(r.resolved)),
      grounded: sum((r) => Number(r.grounded)),
    },
    rows,
  };
}
