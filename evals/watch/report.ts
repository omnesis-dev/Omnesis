// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { summarize, type Result } from "./score.js";
import type { ModelCall } from "./models.js";

export function breakdown(rows: Result[], calls: ModelCall[]) {
  const tags = new Set(rows.flatMap((r) => r.tags));
  const aggregate = (role: ModelCall["role"]) => {
    const selected = calls.filter((c) => c.role === role);
    return {
      calls: selected.length,
      freshTokens: selected.reduce((s, c) => s + c.inputTokens, 0),
      cachedTokens: selected.reduce((s, c) => s + c.cachedTokens, 0),
      outputTokens: selected.reduce((s, c) => s + c.outputTokens, 0),
      estimatedUsd: selected.reduce((s, c) => s + c.usd, 0),
      cumulativeMs: selected.reduce((s, c) => s + c.durationMs, 0),
    };
  };
  return {
    compiledNodeTypes: [...new Set(rows.flatMap((r) => r.nodeTypes ?? []))].sort(),
    overall: summarize(rows),
    base: summarize(rows.filter((r) => r.variant === "base")),
    standard: summarize(rows.filter((r) => !r.frontier)),
    frontier: summarize(rows.filter((r) => r.frontier)),
    tags: Object.fromEntries(
      [...tags].map((tag) => [tag, summarize(rows.filter((r) => r.tags.includes(tag)))]),
    ),
    calls: calls.length,
    errors: calls.filter((c) => c.error).length,
    estimatedUsd: calls.reduce((s, c) => s + c.usd, 0),
    usage: { compiler: aggregate("compiler"), judge: aggregate("judge") },
  };
}
function percent(n: number | null) {
  return n === null ? "—" : (100 * n).toFixed(1) + "%";
}
export function markdown(
  rows: Result[],
  report: ReturnType<typeof breakdown>,
  comparison?: Map<string, boolean>,
) {
  const { base, overall, errors, usage } = report;
  return [
    "# WatchBench",
    "",
    errors
      ? "**Incomplete inference** — " +
        errors +
        " calls failed. Inspect calls.json before using these scores."
      : "",
    `Base timeline **${base.passed}/${base.attempts}** exact. Across all timelines **${overall.passed}/${overall.attempts}** exact.`,
    "",
    `Matched ${overall.matched} firings. Missed ${overall.missed}. Unexpected ${overall.unexpected}, including ${overall.duplicates} duplicates.`,
    `Precision ${percent(overall.precision)} · Recall ${percent(overall.recall)} · F1 ${percent(overall.f1)}`,
    "",
    `Compiler ${usage.compiler.calls} calls · Judge ${usage.judge.calls} calls · Estimated model cost $${report.estimatedUsd.toFixed(3)}`,
    "",
    "| Sample | Request | Timeline | Exact | Matched | Missed | Extra | Faults | Change |",
    "|---|---|---|---|---:|---:|---:|---|---|",
    ...rows.map((r) => {
      const key = r.sample + "-" + r.variant;
      const before = comparison?.get(key + "/" + r.id);
      const change =
        before === undefined
          ? ""
          : before === r.pass
            ? "unchanged"
            : r.pass
              ? "fixed"
              : "regressed";
      return `| ${r.sample} | [${r.id}](${key}/${r.id}.json) | ${r.variant} | ${r.pass ? "pass" : "fail"} | ${r.matched} | ${r.missed.length} | ${r.extra.length} | ${r.faults.join(", ").replaceAll("|", "/")} | ${change} |`;
    }),
    "",
    "Compiled node types include " + report.compiledNodeTypes.join(", ") + ".",
    "",
    "## By requested capability",
    "",
    "| Tag | Exact | Attempts | Precision | Recall |",
    "|---|---:|---:|---:|---:|",
    ...Object.entries(report.tags).map(
      ([tag, s]) =>
        `| ${tag} | ${s.passed} | ${s.attempts} | ${percent(s.precision)} | ${percent(s.recall)} |`,
    ),
    "",
  ].join("\n");
}
