// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Explicitly invoked, synthetic comparison. The recorded captures for the
 * previous experiment stay readable with its original protocol. */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { captureChoices } from "../dialogue-choices.mjs";
import { verifiedDialogue } from "../dialogue-paired.mjs";
import { digest, journal, settings, snapshot } from "../dialogue-run.mjs";
import { dryQuestion } from "./contrast.mjs";
import { planned, scripted } from "./continue.mjs";
import { align, conceal, review } from "./reviews.mjs";
import { cases } from "./run.mjs";

const lane = z.enum(["pilot", "transfer"]);
const arm = z.enum(["cards", "draft", "names", "outcomes", "prefetch"]);
type Bank = z.infer<typeof lane>;
type Arm = z.infer<typeof arm>;
export function study(
  bank: Bank,
  reader: Arm,
  root: string,
  mode: "live" | "dry" | "existing",
  rows = snapshot().rows,
) {
  const data = cases(bank, rows);
  const id = digest([
    bank,
    reader,
    ...[
      "plan.mts",
      "draft.mts",
      "continue.mts",
      "run.mts",
      "contrast.mts",
      bank === "pilot" ? "../choices.json" : "transfer.json",
    ].map((n) => readFileSync(new URL(n, import.meta.url), "utf8")),
  ]);
  const log = journal(root, mode, data.rows, data.probes, data.split, undefined, id);
  return { data, id, log };
}

if (import.meta.main) {
  const [command, which, treatment, ...args] = process.argv.slice(2);
  const alternate = /^(assign|key)-(names|outcomes|prefetch)$/u.exec(command ?? "");
  const cmd = alternate?.[1] ?? command;
  const bank = lane.parse(which);
  if ((cmd === "assign" || cmd === "key") && treatment && args.length === 1) {
    const read = (root: string, a: Arm) => review(root, a, study(bank, a, root, "existing"));
    const batch = align(
      read(treatment, "cards"),
      read(args[0]!, arm.parse(alternate?.[2] ?? "draft")),
    );
    const result = conceal(batch, process.env.REVIEW_SEED ?? "");
    process.stdout.write(JSON.stringify(cmd === "assign" ? result.assignment : result.key) + "\n");
  } else if (cmd === "capture") {
    const reader = arm.parse(treatment);
    const opts = settings(args, process.env);
    const { data, log } = study(bank, reader, opts.root, opts.mode);
    await captureChoices(opts, log, data, (base, mode) =>
      reader === "cards"
        ? mode === "dry"
          ? dryQuestion(base)
          : base
        : planned(mode === "dry" ? scripted(base, reader) : base, reader),
    );
  } else if (cmd === "report" && args.length === 1) {
    const reader = arm.parse(treatment);
    const root = args[0]!;
    const { data, log, id } = study(bank, reader, root, "existing");
    const { cases: rows } = verifiedDialogue(root, log, data);
    const report = log.report();
    const turns = rows
      .filter((r) => r.state !== "unattempted" && r.state !== "interrupted")
      .map((r) => {
        const capture = log.captured(r.id);
        const steps = capture.trace?.steps ?? [];
        // The normal adapter accounts every reserved dispatch as a call. Count
        // local continuations separately, never impute missing usage as zero.
        const local = capture.rounds.filter(
          ({ started, usage: u }) =>
            started && u && u.inputTokens === 0 && u.cachedTokens === 0 && u.outputTokens === 0,
        ).length;
        return {
          id: r.id,
          delivered: r.delivered,
          cards: steps.filter((s) => s.tool === "ask_clarification" && !s.errors.length).length,
          rounds: capture.rounds.length,
          local,
          proof: r.quoted,
          reads: capture.score?.reads,
          ms: capture.chatMs,
        };
      });
    const local = turns.reduce((n, t) => n + t.local, 0);
    process.stdout.write(
      JSON.stringify({
        bank,
        arm: reader,
        protocol: id,
        report,
        turns,
        local,
        metered: report.calls - local - report.unknownUsage + report.interruptedReservations,
      }) + "\n",
    );
  } else throw Error("Use capture, report, assign or key with the selected bank and arm");
}
