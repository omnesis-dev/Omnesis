// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { loadCases, stimulus } from "./interrupt/cases.mjs";
import { compare, grade, valid } from "./interrupt/judge.mjs";

async function execute(args: string[]) {
  const [mode, left, right] = args;
  if (args.length === 3 && mode === "compare" && left && right) {
    const read = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
    const result = compare(read(left), read(right));
    if (!result.checks.validControl || !result.checks.validCandidate) process.exitCode = 2;
    return result;
  }
  if (
    args.length !== 1 ||
    (mode !== "demo" && mode !== "sealed") ||
    process.env.NODE_ENV !== "test"
  )
    throw new Error("Expected a test trial or comparison");
  const { samples, ambient } = loadCases(mode);
  const { runJourney } = await import("./interrupt/journey.mjs");
  const rows = [];
  for (const sample of samples) {
    try {
      rows.push({ sample, receipt: await runJourney(stimulus(sample), ambient) });
    } catch {
      // Count failures in the denominator. Never surface a case, title,
      // validation error or stack trace from a blind trial.
      rows.push({ sample, receipt: null });
    }
  }
  const result = grade(mode, rows);
  if (!valid(result)) process.exitCode = 2;
  return result;
}

try {
  const result = await execute(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} catch {
  process.stderr.write(
    "Unable to run trial. Check NODE_ENV=test, arguments and protocol integrity.\n",
  );
  process.exitCode = 2;
}
