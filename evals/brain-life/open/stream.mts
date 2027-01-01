// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Explicit manual evaluation. No path accepts a real data source. */
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { checkedEpisodes, stagedEpisodes, type Options } from "./records.mjs";

const fixture = (name: "episodes" | "facts"): unknown =>
  JSON.parse(readFileSync(new URL("./" + name + ".json", import.meta.url), "utf8"));
const episodes = checkedEpisodes(fixture("episodes"));
const staged = process.argv[2] === "--staged";
const [stage, mode, root, rawSteps, guard, ...extra] = process.argv.slice(staged ? 3 : 2);
const n = Number(rawSteps);
const reviewing = stage === "review" || stage === "review-v2";
const reporting = stage === "report" || stage === "report-v1";
if (
  !root ||
  !isAbsolute(root) ||
  extra.length ||
  !Number.isInteger(n) ||
  n < 1 ||
  n > episodes.length ||
  !(mode === "live" || mode === "dry") ||
  !(stage === "capture" || reviewing || reporting || stage === "inspect") ||
  (mode === "live" && (stage === "capture" || reviewing)
    ? !guard || !isAbsolute(guard)
    : guard !== undefined)
)
  throw Error(
    "Expected [--staged] capture|review|review-v2|inspect|report|report-v1 dry|live /absolute/directory step-count [/absolute/guard]",
  );

process.env.OMNESIS_LOG_LEVEL = "error";
delete process.env.OMNESIS_LOG_FILE;
const window = staged ? stagedEpisodes(episodes.slice(0, n)) : episodes.slice(0, n);
if (stage === "capture") {
  const { runOpen } = await import("./index.mjs");
  const options: Options =
    mode === "live"
      ? { mode, guard: guard!, root, maxCalls: n * 100 }
      : { mode, root, maxCalls: n * 100 };
  await runOpen(options, window);
}
// Load the targets in the scoring process only after the gateway has closed.
const { auditPlan, work, liveReview, report } = await import("./review.mjs");
const { currentRubric, legacyRubric } = await import("./rubric.mjs");
const rubric =
  stage === "report-v1"
    ? legacyRubric
    : stage === "review-v2" || stage === "inspect"
      ? currentRubric
      : undefined;
function load() {
  const gold = fixture("facts");
  if (!Array.isArray(gold) || gold.length !== episodes.length) throw Error("Invalid fact schedule");
  const plan = auditPlan(root!, window, gold.slice(0, n), rubric);
  if (plan.result.mode !== mode) throw Error("Wrong run mode");
  return plan;
}
const value = reporting
  ? report(load())
  : reviewing && mode === "live"
    ? await liveReview(load, guard!)
    : work(load());
process.stdout.write(JSON.stringify(value, null, 2) + "\n");
