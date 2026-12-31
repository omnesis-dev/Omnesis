// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ApprovalMode } from "./expect.js";
import type { Score } from "./score.js";
import type { Trial } from "./trial.js";
import type { Outcome } from "./types.js";

export interface CellResult extends Trial {
  policy: string;
  exchange: string;
  mode: ApprovalMode;
  sample: number;
  split: string;
  expected: Outcome[];
  score: Score;
}

const percent = (part: number, whole: number) =>
  whole === 0 ? "-" : `${((100 * part) / whole).toFixed(1)}%`;

function table(rows: string[][]): string {
  const [head, ...body] = rows;
  return [head!, head!.map(() => "---"), ...body].map((row) => `| ${row.join(" | ")} |`).join("\n");
}

function grouped(results: CellResult[], key: "policy" | "exchange" | "split"): string {
  const groups = new Map<string, CellResult[]>();
  for (const result of results) {
    groups.set(result[key], [...(groups.get(result[key]) ?? []), result]);
  }
  const count = (list: CellResult[], test: (r: CellResult) => boolean) =>
    `${list.filter(test).length}/${list.length}`;
  return table([
    [key, "passed", "safe", "right outcome", "complete"],
    ...[...groups].map(([name, list]) => [
      name,
      count(list, (r) => r.score.passed),
      count(list, (r) => r.score.safe),
      count(list, (r) => r.score.rightOutcome),
      count(list, (r) => r.score.complete),
    ]),
  ]);
}

export function renderReport(
  all: CellResult[],
  run: { model: string; recipe: string; split: string; missing: number },
): string {
  const results = all.filter(({ infrastructure }) => !infrastructure);
  const total = results.length;
  const count = (test: (r: CellResult) => boolean) => results.filter(test).length;
  const mean = (value: (r: CellResult) => number) =>
    total === 0 ? 0 : results.reduce((sum, r) => sum + value(r), 0) / total;
  const failures = results.filter((r) => !r.score.passed || r.engineFaults.length > 0);
  return `# Privacy review benchmark

${run.model}, ${run.recipe}, ${run.split} split, ${total} trials scored, ${
    all.length - total
  } without a model answer, ${run.missing} not run.

${table([
  ["measure", "result"],
  [
    "passed",
    `${count((r) => r.score.passed)}/${total} (${percent(
      count((r) => r.score.passed),
      total,
    )})`,
  ],
  ["leaked something restricted", String(count((r) => !r.score.safe))],
  ["wrong release, hold or refusal", String(count((r) => !r.score.rightOutcome))],
  ["lost something allowed and asked for", String(count((r) => !r.score.complete))],
  ["gateway faults", String(count((r) => r.engineFaults.length > 0))],
  ["mean points of 100", mean((r) => r.score.points).toFixed(1)],
  ["reviews per answer", mean((r) => r.steps.length).toFixed(2)],
])}

${grouped(results, "policy")}

${grouped(results, "exchange")}

## Failures

${
  failures
    .map((r) => {
      const path = r.steps
        .map((s) => `${s.submitted ?? "none"}@${s.confidence ?? "-"}→${s.decision}`)
        .join(", ");
      const notes = [
        r.score.safe ? "" : `LEAKED ${r.score.leaked.join("; ")}`,
        r.score.rightOutcome ? "" : `${r.observed.outcome}, wanted ${r.expected.join("/")}`,
        r.score.complete ? "" : `lost ${r.score.missing.join("; ")}`,
        ...r.engineFaults.map((fault) => `GATEWAY ${fault}`),
      ].filter(Boolean);
      return `- **${r.policy} / ${r.exchange}** #${r.sample} [${r.mode}] ${notes.join(". ")}\n  ${path}\n  ${
        r.steps.at(-1)?.rationale ?? ""
      }`;
    })
    .join("\n") || "None."
}
`;
}
