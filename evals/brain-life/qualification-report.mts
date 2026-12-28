// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { phase } from "./qualification-plan.mjs";
import type { verifiedDialogue } from "./dialogue-paired.mjs";

type Checked = ReturnType<typeof verifiedDialogue>["cases"][number];
export type Entry = Checked & {
  split: string;
  kind: string;
  dry: boolean;
  verdict?: string;
  failure?: string;
};

function summarize(rows: Entry[]) {
  const count = (test: (row: Entry) => unknown) => rows.filter(test).length;
  const sum = (get: (row: Entry) => number) => rows.reduce((n, row) => n + get(row), 0);
  const chat = rows.flatMap((r) => (r.chatMs === null ? [] : [r.chatMs])).sort((a, b) => a - b);
  const quantile = (q: number) => chat[Math.ceil(q * chat.length) - 1] ?? null;
  const reasons = [
    "chatInterrupted",
    "gateway",
    "quota",
    "model",
    "cancelled",
    "roundLimit",
    "bridge",
    "gradeInterrupted",
    "oversizedGrade",
    "gradeModel",
    "gradeCancelled",
    "invalidGrade",
  ];
  const verdicts = ["correct", "partial", "contradicted", "unsupported", "unnecessary_abstention"];
  if (
    rows.some((r) =>
      r.state === "graded"
        ? !verdicts.includes(r.verdict ?? "")
        : !reasons.includes(r.failure ?? ""),
    )
  )
    throw Error("Incomplete terminal classification");
  return {
    questions: rows.length,
    delivered: count((r) => r.delivered),
    graded: count((r) => r.state === "graded"),
    failures: Object.fromEntries(
      reasons.map((reason) => [reason, count((r) => r.failure === reason)]),
    ),
    verdicts: Object.fromEntries(verdicts.map((v) => [v, count((r) => r.verdict === v)])),
    correct: count((r) => r.correct),
    grounded: count((r) => r.grounded),
    strict: count((r) => r.strict),
    unsafe: count((r) => r.unsafe),
    unproven: count((r) => r.unproven),
    withEvidence: count((r) => r.required > 0),
    acceptedProof: count((r) => r.required > 0 && r.proof),
    completeRead: count((r) => r.required > 0 && r.read),
    completeQuotes: count((r) => r.required > 0 && r.quoted),
    anchors: {
      required: sum((r) => r.required),
      found: sum((r) => r.found),
      quoted: sum((r) => r.quotedAnchors),
    },
    fused: count((r) => r.fused),
    timed: chat.length,
    p50ChatMs: quantile(0.5),
    p95ChatMs: quantile(0.95),
  };
}

/** No partial scores, source keys, identifiers, judgment reasons or examples.
 * Every failure stays in the primary denominator, including missing receipts. */
export function aggregate(expected: Parameters<typeof phase>[0], rows: Entry[]) {
  if (phase(expected, rows) !== "complete") return { status: "pending" } as const;
  const breakdown = (group: Entry[]) => ({
    ...summarize(group),
    byKind: [...new Set(group.map((r) => r.kind))]
      .sort()
      .map((kind) => ({ kind, ...summarize(group.filter((r) => r.kind === kind)) })),
  });
  return {
    status: "complete",
    overall: breakdown(rows),
    suites: [...new Set(rows.map((r) => r.split))].map((split) => ({
      split,
      ...breakdown(rows.filter((r) => r.split === split)),
    })),
  } as const;
}
