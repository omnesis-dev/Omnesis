// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Explicit manual evaluation. No path accepts a real data source. */
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { checkedEpisodes, type Options } from "./records.mjs";

const fixture = (name: "episodes" | "facts"): unknown =>
  JSON.parse(readFileSync(new URL("./" + name + ".json", import.meta.url), "utf8"));
const episodes = checkedEpisodes(fixture("episodes"));
const [stage, mode, root, rawSteps, guard, ...extra] = process.argv.slice(2);
const n = Number(rawSteps);
if (
  !root ||
  !isAbsolute(root) ||
  extra.length ||
  !Number.isInteger(n) ||
  n < 1 ||
  n > episodes.length ||
  !(mode === "live" || mode === "dry") ||
  !(stage === "capture" || stage === "review" || stage === "report" || stage === "inspect") ||
  (mode === "live" && (stage === "capture" || stage === "review")
    ? !guard || !isAbsolute(guard)
    : guard !== undefined)
)
  throw Error(
    "Expected capture|review|inspect|report dry|live /absolute/directory step-count [/absolute/guard]",
  );

process.env.OMNESIS_LOG_LEVEL = "error";
delete process.env.OMNESIS_LOG_FILE;
const window = episodes.slice(0, n);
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
function load() {
  const gold = fixture("facts");
  if (!Array.isArray(gold) || gold.length !== episodes.length) throw Error("Invalid fact schedule");
  const plan = auditPlan(root!, window, gold.slice(0, n));
  if (plan.result.mode !== mode) throw Error("Wrong run mode");
  return plan;
}
const value =
  stage === "report"
    ? report(load())
    : stage === "review" && mode === "live"
      ? await liveReview(load, guard!)
      : work(load());
process.stdout.write(JSON.stringify(value, null, 2) + "\n");
