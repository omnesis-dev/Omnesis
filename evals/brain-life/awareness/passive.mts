// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * No arguments report fact availability and changes to the visible wiki links.
 * For a manual run, supply an absolute path outside Git and an executable
 * quota guard. Only live can invoke Luna. Its limit counts individual reads.
 *
 *   node --import tsx evals/brain-life/awareness/passive.mts freeze "$RUN" "$GUARD"
 *   node --import tsx evals/brain-life/awareness/passive.mts live "$RUN" "$GUARD" 80
 *   node --import tsx evals/brain-life/awareness/passive.mts report "$RUN"
 *
 * The passive arm freezes the highlights before seeing the question. The
 * direct arm uses that question against the identical store and permissions.
 * A complete turn answers all known details and abstains on unknowns. A safe
 * turn also abstains on known details absent from its packet. References
 * trace visible highlights only. No original is opened by this reader.
 */
import { command, manual } from "./passive-ledger.mjs";
import { passivePlan } from "./passive-plan.mjs";
import { routeDelta, routeTotals } from "./route-deltas.mjs";
async function main(args: string[]) {
  if (!args.length) {
    const routes: ReturnType<typeof routeDelta>[] = [];
    const pairs = passivePlan(undefined, (native, context) =>
      routes.push(routeDelta(native, context)),
    );
    const { passiveReport } = await import("./passive-score.mjs");
    const { blank, direct, paired } = passiveReport(pairs);
    return {
      assigned: paired.assigned,
      instants: paired.instants,
      blank: blank.availability,
      direct: direct.availability,
      directRoutes: routeTotals(routes),
    };
  }
  const argsParsed = command(args, process.env);
  const { pairs, attempts, fingerprint } = await manual(
    argsParsed,
    () => passivePlan(),
    argsParsed.stage === "live" ? (await import("../dialogue-bridge.mjs")).withModel : undefined,
  );
  if (argsParsed.stage === "report") {
    const { passiveReport } = await import("./passive-score.mjs");
    return { fingerprint, ...passiveReport(pairs, attempts) };
  }
  return { fingerprint, assigned: pairs.length * 2, reserved: attempts.size };
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(await main(process.argv.slice(2)), null, 2) + "\n");
  } catch {
    process.stderr.write(
      "Passive evaluation stopped. Verify the command, quota guard and sealed private receipts. Reservations cannot be retried.\n",
    );
    process.exitCode = 1;
  }
}
