// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Post-hoc only. No gateway, tool calls or arbitrary response files. */
import { existsSync } from "node:fs";
import { withModel } from "./dialogue-bridge.mjs";
import { assignment, dryGrade, gradeOnce, gradeReport } from "./dialogue-judge.mjs";
import { journal, settings, snapshot } from "./dialogue-run.mjs";
import { questions } from "./stream-replay.mjs";

export async function gradeDialogues(
  { mode, selector, cap, guard }: ReturnType<typeof settings>,
  log: ReturnType<typeof journal>,
  probes: ReturnType<typeof snapshot>["probes"],
  references: ReadonlyMap<string, string>,
) {
  if ((mode === "live") !== !!guard) throw Error("Incompatible grading mode");
  if (mode === "live" && log.mode !== "live")
    throw Error("A puppet answer cannot consume a paid judgment");
  const reader = log.report();
  const cases = probes.filter(
    (p) => existsSync(log.file(p.id, "result")) && !reader.failures.includes(p.id),
  );
  const items = cases.map((p) => assignment(log, p, references.get(p.id)!));
  if (selector !== "next" && !cases.some((p) => p.id === selector))
    throw Error("No successful development chat for this id");
  const selected = items
    .filter(({ key: { id } }) => {
      if (selector !== "next") return id === selector;
      return (
        !existsSync(log.file(id, "grade-attempt")) &&
        existsSync(log.file(id, "grade-dry")) === (mode === "live")
      );
    })
    .slice(0, cap);
  // Validate prior attempts before spending. Always show the ledger if a
  // fresh quota check stops a batch partway through.
  gradeReport(log, items);
  try {
    if (mode === "dry") for (const item of selected) dryGrade(log, item);
    else if (selected.length)
      await withModel(guard, async (run, check, signal) => {
        if (!check) throw Error("Missing quota guard");
        for (const item of selected) {
          const failure = await gradeOnce(log, item, run, check, signal);
          if (failure) {
            process.stderr.write("Judgment stopped at " + item.key.id + " (" + failure + ")\n");
            process.exitCode = 1;
            break;
          }
        }
      });
  } finally {
    process.stdout.write(
      JSON.stringify(
        {
          mode,
          ...(log.split === "dev" ? {} : { split: log.split }),
          selected: selected.map((item) => item.key.id),
          reader,
          judge: gradeReport(log, items),
        },
        null,
        2,
      ) + "\n",
    );
  }
}

if (import.meta.main) {
  const options = settings(process.argv.slice(2), process.env);
  const { rows, probes } = snapshot();
  const log = journal(options.root, "existing", rows, probes);
  await gradeDialogues(
    options,
    log,
    probes,
    new Map(questions("dev").map((q) => [q.id, q.answer])),
  );
}
