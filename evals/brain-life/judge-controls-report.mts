// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { assessment, calibrationScore } from "./calibration-score.mjs";
import type { Control, Status } from "./judge-controls-plan.mjs";

const response = z.strictObject({ items: z.tuple([assessment]) });
const statuses: Status[] = ["supported", "uncited", "wrong", "missing"];
const ratio = (n: number, d: number) => (d ? n / d : null);

/** Judge only. The answer, packet and human labels are never written as
 * reader outputs. Use the same scorer as a real isolated points assessment. */
export function evaluate(c: Control, answer: unknown) {
  const parsed = response.safeParse(answer);
  if (!parsed.success) return;
  const mark = parsed.data.items[0];
  if (
    mark.id !== c.reading.id ||
    mark.points.length !== c.expected.points.length ||
    new Set(mark.endorsed).size !== mark.endorsed.length ||
    mark.endorsed.some((n) => n > c.criticalCount)
  )
    return;
  const row = calibrationScore([c.packet], [c.reading], [mark]).rows[0];
  // Report the judge's raw labels separately from the scorer's acceptance.
  // The latter filters invented answer spans and unusable quote references.
  const accepted = mark.points.map(
    (p, i) =>
      p.status === "supported" &&
      !!p.phrase.trim() &&
      c.reading.answer.includes(p.phrase) &&
      (p.quotes.length > 0 || !c.needsSources[i]) &&
      new Set(p.quotes).size === p.quotes.length &&
      p.quotes.every((n) => n <= c.reading.quotes.length),
  );
  if (accepted.filter(Boolean).length !== row.supported) throw Error("Control scorer mismatch");
  const verdict = {
    complete: "correct",
    reworded: "correct",
    critical: "contradicted",
    uncited: "unsupported",
    omitted: "partial",
  }[c.kind];
  return {
    labels: mark.points.map((p) => p.status),
    endorsed: mark.endorsed,
    accepted,
    judged: row.judged,
    grounded: row.grounded,
    verdictMatched: row.verdict === verdict,
    otherError: row.otherError,
    invalid: row.invalid,
    matchedSources: row.matchedSources,
    matchedAnchors: row.matchedAnchors,
  };
}

export type Outcome = {
  control: Control;
  state: "graded" | "failed" | "invalid" | "pending" | "blocked";
  result?: NonNullable<ReturnType<typeof evaluate>>;
  usage?: { inputTokens: number; cachedTokens: number; outputTokens: number };
};

function summarize(rows: Outcome[]) {
  const count = (f: (row: Outcome) => boolean) => rows.filter(f).length;
  const sum = (f: (row: Outcome) => number) => rows.reduce((n, r) => n + f(r), 0);
  const positive = (r: Outcome) => r.control.kind === "complete" || r.control.kind === "reworded";
  const points = rows.flatMap(({ control, result }) =>
    control.expected.points.map((expected, i) => ({
      expected,
      predicted: result?.labels[i],
      accepted: result?.accepted[i],
    })),
  );
  const expected = rows.flatMap(({ control }) => control.expected.endorsed).length;
  const endorsed = sum((r) => r.result?.endorsed.length ?? 0);
  const correct = sum(
    (r) => r.result?.endorsed.filter((n) => r.control.expected.endorsed.includes(n)).length ?? 0,
  );
  const byStatus = Object.fromEntries(
    statuses.map((s) => {
      const actual = points.filter((p) => p.expected === s);
      const predicted = points.filter((p) => p.predicted === s).length;
      const hits = actual.filter((p) => p.predicted === s).length;
      const confusion = Object.fromEntries(
        statuses.map((t) => [t, actual.filter((p) => p.predicted === t).length]),
      );
      return [
        s,
        {
          expected: actual.length,
          predicted,
          hits,
          precision: ratio(hits, predicted),
          recall: ratio(hits, actual.length),
          confusion,
          ungraded: actual.filter((p) => !p.predicted).length,
        },
      ];
    }),
  );
  const supported = points.filter((p) => p.expected === "supported").length;
  const accepted = points.filter((p) => p.accepted).length;
  const trueAccepted = points.filter((p) => p.accepted && p.expected === "supported").length;
  const matches = points.filter((p) => p.expected === p.predicted).length;
  const outcomes = (metric: "judged" | "grounded") => {
    const truePositive = count((r) => positive(r) && r.result?.[metric] === true);
    const falsePositive = count((r) => !positive(r) && r.result?.[metric] === true);
    const falseNegative = count((r) => positive(r) && r.result?.[metric] === false);
    const trueNegative = count((r) => !positive(r) && r.result?.[metric] === false);
    return {
      positives: count(positive),
      negatives: rows.length - count(positive),
      truePositive,
      falsePositive,
      trueNegative,
      falseNegative,
      precision: ratio(truePositive, truePositive + falsePositive),
      recall: ratio(truePositive, count(positive)),
    };
  };
  return {
    assigned: rows.length,
    graded: count((r) => !!r.result),
    failed: count((r) => r.state === "failed"),
    invalid: count((r) => r.state === "invalid"),
    pending: count((r) => r.state === "pending"),
    blocked: count((r) => r.state === "blocked"),
    verdictMatches: count((r) => !!r.result?.verdictMatched),
    judged: outcomes("judged"),
    grounded: outcomes("grounded"),
    critical: {
      expected,
      endorsed,
      hits: correct,
      precision: ratio(correct, endorsed),
      recall: ratio(correct, expected),
    },
    otherError: count((r) => !!r.result?.otherError),
    points: {
      total: points.length,
      matches,
      accuracy: ratio(matches, points.length),
      invalid: sum((r) => r.result?.invalid ?? 0),
      byStatus,
      afterValidation: {
        expected: supported,
        accepted,
        hits: trueAccepted,
        precision: ratio(trueAccepted, accepted),
        recall: ratio(trueAccepted, supported),
        matchedSources: sum((r) => r.result?.matchedSources ?? 0),
        matchedAnchors: sum((r) => r.result?.matchedAnchors ?? 0),
      },
    },
    reportedTokens: {
      input: sum((r) => r.usage?.inputTokens ?? 0),
      cached: sum((r) => r.usage?.cachedTokens ?? 0),
      output: sum((r) => r.usage?.outputTokens ?? 0),
      turns: count((r) => !!r.usage),
    },
  };
}

export function report(rows: Outcome[]) {
  const groups = ["complete", "critical", "reworded", "uncited", "omitted"];
  const ids = new Set(rows.map((r) => r.control.reading.id));
  const keys = new Set(rows.map((r) => r.control.key));
  if (ids.size !== 60 || keys.size !== 180 || rows.length !== 180)
    throw Error("Incomplete judge control roster");
  const pairs = [...ids].map((id) => {
    const trio = rows.filter((r) => r.control.reading.id === id);
    const good = trio.find((r) => r.control.kind === "complete");
    const bad = trio.find((r) => r.control.kind === "critical");
    if (!good || !bad || trio.length !== 3 || new Set(trio.map((r) => r.control.kind)).size !== 3)
      throw Error("Incomplete judge control trio");
    return {
      graded: !!good.result && !!bad.result,
      discriminated: good.result?.judged === true && bad.result?.judged === false,
      detected: good.result?.judged === true && bad.result?.verdictMatched === true,
    };
  });
  return {
    paired: {
      questions: ids.size,
      graded: pairs.filter((p) => p.graded).length,
      acceptedGoodRejectedBad: pairs.filter((p) => p.discriminated).length,
      acceptedGoodFoundContradiction: pairs.filter((p) => p.detected).length,
    },
    overall: summarize(rows),
    byType: Object.fromEntries(
      groups.map((g) => [g, summarize(rows.filter((r) => r.control.kind === g))]),
    ),
  };
}
