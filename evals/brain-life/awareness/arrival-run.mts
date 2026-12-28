// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Opt in manually only. RUN must be a new absolute path outside Git, GUARD
 * an absolute executable. Keep DRY separate. A number limits exchanges, not
 * individual model requests. Four exchanges cover the same situation.
 *
 *   node --import tsx evals/brain-life/awareness/arrival-run.mts dry "$DRY" 4
 *   node --import tsx evals/brain-life/awareness/arrival-run.mts freeze "$RUN" "$GUARD"
 *   node --import tsx evals/brain-life/awareness/arrival-run.mts live "$RUN" "$GUARD" 48
 *   node --import tsx evals/brain-life/awareness/arrival-run.mts report "$RUN"
 *
 * Only live invokes Luna. At most four model requests per owner exchange
 * (192 across four arms), each separately guarded and reserved. Stop on a
 * failed request. Reusing the run skips all started exchanges. A malformed
 * reply is still charged. The score is an atomic-answer development measure.
 * Calls to annotate_many are counted separately from retrieval and included
 * in total tools. For proven credit each required relationship must appear
 * in one verified quotation. An unrelated quotation or a failed annotation
 * batch rules out that credit. The six twin pairs share one history.
 *
 * Both the arrival and return runs pin application source, including search,
 * citation and delivery helpers, before admitting subsequent paid calls.
 * Use the original checkout to verify earlier journals before rescoring.
 */
import { command, manual } from "./arrival-ledger.mjs";
import { setupStats } from "./arrival-opening.mjs";
import { LIMIT } from "./arrival-gateway.mjs";

async function main() {
  const config = command(process.argv.slice(2), process.env);
  const { rows, fingerprint, plan } = await manual(config);
  const completed = rows.filter((r) => r.result?.state === "complete");
  const setups = rows.map(setupStats);
  const total = (key: keyof ReturnType<typeof setupStats>) =>
    setups.reduce((n, r) => n + r[key], 0);
  const counts = {
    fingerprint,
    mode: plan.mode,
    exchanges: rows.length,
    complete: completed.length,
    pending: rows.filter((r) => !r.calls.length).length,
    observed: rows.filter((r) => r.exposures.length).length,
    firstDispatchReady: rows.filter((r) => r.exposures[0] === "ready").length,
    restarts: total("restarts"),
    coldFailures: total("coldFailures"),
    interruptedSetups: total("interruptedSetups"),
    setupMs: total("setupMs"),
    quotaRefusals: total("quotaRefusals"),
    starts: rows.flatMap((r) => r.calls).length,
    maxPerTurn: LIMIT,
  };
  if (plan.mode === "dry")
    return {
      ...counts,
      accepted: completed.map((c) =>
        c.result?.state === "complete" ? c.result.receipt.accepted.length : 0,
      ),
    };
  if (config.stage !== "report") return counts;
  const { report } = await import("./arrival-score.mjs");
  return { ...counts, ...report(rows) };
}

if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
  } catch (error) {
    const safe =
      error instanceof Error &&
      /^(?:Reserved arrival failed|Arrival stopped before admission) at [a-z0-9_-]+$/.test(
        error.message,
      );
    process.stderr.write(
      (safe
        ? error.message
        : "Arrival run stopped. Check arguments, quota guard and private receipts.") +
        " No reserved exchange can be retried.\n",
    );
    process.exitCode = 1;
  }
}
