// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { study, config } from "./prepare.mjs";
import { sweep } from "./measure.mjs";
import { methods } from "./cases.mjs";
import { admit, anonymous, resolveGrades } from "./judgments.mjs";

const [action, ...paths] = process.argv.splice(5);
const options = config();
if (options.mode !== "report") throw Error("This step uses completed writer responses only");
const run = await study(options);
const { scenes, summary } = run;
if (!summary.receipt.completed) throw Error("No writing to evaluate");
function print(value: unknown) {
  process.stdout.write(JSON.stringify(value) + "\n");
}
if (action === "--anonymous" && !paths.length) print(anonymous(run));
else if (action === "--disagreements" && paths.length === 2)
  print(resolveGrades(run, paths).dispute);
else if (action === "--reviewed" || !action) {
  const review = action ? admit(run, paths) : undefined;
  const results: Record<string, unknown> = {};
  for (const strategy of ["separate", ...methods(options.bank)] as const) {
    const notes = strategy === "separate" ? [] : (review?.approved ?? run.decisions)[strategy]!;
    results[strategy] = await sweep(
      scenes,
      notes,
      ["ordinary", "reversed", "crowded", "withdrawn", "counted", "unrelated"],
      review?.useful[strategy],
    );
  }
  print({
    summary,
    ...(review
      ? { review: { judged: review.judged, disagreed: review.disagreed, results: review.results } }
      : {}),
    results,
  });
} else throw Error("Unexpected action");
