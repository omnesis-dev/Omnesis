// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Manual capture and independent post-hoc grading of the dated development
 * stream. No split, question text, model or evidence files are CLI arguments. */
import { isAbsolute } from "node:path";
import { assertDatedAssignment, DATED_SPLIT, datedDevelopment } from "./dialogue-dated-input.mjs";
import { pairedDialogue, verifiedDialogue } from "./dialogue-paired.mjs";
import { journal, settings } from "./dialogue-run.mjs";

type Dataset = ReturnType<typeof datedDevelopment>;
type Options = ReturnType<typeof settings>;

export function datedJournal(root: string, mode: Options["mode"] | "existing", data: Dataset) {
  assertDatedAssignment(data);
  return journal(root, mode, data.pool, data.probes, DATED_SPLIT);
}

export function datedReport(root: string, data: Dataset) {
  const log = datedJournal(root, "existing", data);
  const { cases, summary } = verifiedDialogue(root, log, data);
  return {
    split: DATED_SPLIT,
    // The user and visible documents share a historical cutoff. The gateway
    // keeps its wall clock, including any internal recency weights.
    clock: { question: "as-of-utc", gateway: "wall" },
    ...summary,
    cases: cases.map(({ proof, ...row }, index) => {
      const { asOf, kind, originals } = data.probes[index]!;
      return {
        ...row,
        asOf,
        kind,
        originals,
        acceptedProof: proof,
        overheadMs:
          row.chatMs === null || row.elapsedMs === null ? null : row.elapsedMs - row.chatMs,
      };
    }),
  };
}

export function compareDated(roots: string[], data: Dataset) {
  assertDatedAssignment(data);
  return pairedDialogue(roots, {
    split: DATED_SPLIT,
    rows: data.pool,
    probes: data.probes,
    references: data.references,
  });
}

export async function runDated(stage: "capture" | "grade", options: Options, data: Dataset) {
  const log = datedJournal(options.root, stage === "capture" ? options.mode : "existing", data);
  // Reconcile reservations, transcripts and past grades before any new spend.
  verifiedDialogue(options.root, log, data);
  if (stage === "grade") {
    const { gradeDialogues } = await import("./dialogue-grade.mjs");
    await gradeDialogues(options, log, data.probes, data.references);
    return;
  }
  const { captureDialogues } = await import("./dialogue.mjs");
  await captureDialogues(options, log, data.probes, data.rowsFor);
  process.stdout.write(JSON.stringify({ split: DATED_SPLIT, ...log.report() }, null, 2) + "\n");
}

if (import.meta.main) {
  const [stage, ...args] = process.argv.slice(2);
  if (stage === "capture" || stage === "grade") {
    await runDated(stage, settings(args, process.env), datedDevelopment());
  } else if (stage === "report" && args.length === 1 && isAbsolute(args[0]!)) {
    process.stdout.write(JSON.stringify(datedReport(args[0]!, datedDevelopment()), null, 2) + "\n");
  } else if (stage === "paired" && args.length === 2 && args.every(isAbsolute)) {
    process.stdout.write(JSON.stringify(compareDated(args, datedDevelopment()), null, 2) + "\n");
  } else {
    throw Error(
      "Expected capture|grade dry|live /scratch id|next [guard] [limit], report /scratch or paired /before /after",
    );
  }
}
