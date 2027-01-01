// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { cognitionSpendDay, getCognitionSpendDayTotal } from "../storage/spend.js";
import { synthesisNoticingDedupeKey } from "../run-payloads.js";
import type { CognitionBudgetSettings } from "../cognition/budget.js";
import type Database from "better-sqlite3";

/**
 * A short rolling sample of this workflow, never other synthesis work.
 * The dedupe index orders ISO local days. Limit before filtering out a
 * pending attempt. Missing history (e.g. after pruning) is neutral.
 */
export function reflectionBudget(
  db: Database.Database,
  now: number,
  limits: CognitionBudgetSettings,
) {
  const day = cognitionSpendDay(now);
  const recent = db
    .prepare<[string, string], { status: string; errors: number | null; cost: number | null }>(
      `SELECT status, json_extract(usage_json,'$.toolErrors') AS errors,
        json_extract(usage_json,'$.promptTokens') + json_extract(usage_json,'$.completionTokens') AS cost
     FROM cognition_runs INDEXED BY idx_cognition_runs_dedupe
     WHERE dedupe_key BETWEEN ? AND ? ORDER BY dedupe_key DESC LIMIT 5`,
    )
    .all(synthesisNoticingDedupeKey(""), synthesisNoticingDedupeKey(day))
    .filter((r) => r.status !== "pending")
    .slice(0, 4);
  const costs = recent.flatMap((r) => (r.cost && r.cost > 0 ? [r.cost] : [])).sort((a, b) => a - b);
  const typical = costs[Math.floor(costs.length / 2)] ?? 0;
  const total =
    limits.dailyRuns === null && limits.dailyTokens === null
      ? null
      : getCognitionSpendDayTotal(db, day);
  const used = total ? total.promptTokens + total.completionTokens : 0;
  const low =
    (limits.dailyTokens !== null && used > 0 && limits.dailyTokens - used < typical) ||
    (limits.dailyRuns !== null &&
      total !== null &&
      total.runs > 0 &&
      limits.dailyRuns - total.runs <= 1);
  const repeatFailure =
    recent.length >= 2 && recent.slice(0, 2).every((r) => r.status === "failed");
  const repeatedErrors = recent.filter((r) => (r.errors ?? 0) > 0).length >= 2;
  return { low, repeatFailure, repeatedErrors };
}
