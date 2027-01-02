// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A cut to the already delivered per-horizon rankings. No additional
 * retrieval, reordering, or judging calls. Keep complete rows, including
 * all references, and rescore the exact reduced model-visible payload. */
import { z } from "zod";
import { replay, type Observation } from "./replay.mjs";
import { replayPressure, type Reading } from "./pressure-replay.mjs";
import { pressureReport } from "./pressure.mjs";
import { report, retainTiming } from "./score.mjs";

const rows = z.array(z.array(z.string()));
const envelope = z.strictObject({
  zone: z.string(),
  date: z.string(),
  Today: rows,
  "This week": rows,
  Timing: z.array(z.string()).min(1).max(2).optional(),
});

function shorten<T extends Observation | Reading>(value: T, today: number, week: number): T {
  const { capture } = value;
  const { text, overview, briefs } = capture;
  if (text === overview) return value;
  const end = text.lastIndexOf("\n") + 1;
  if (end <= overview.length || !text.startsWith(overview)) throw Error("Missing brief envelope");
  const block = envelope.parse(JSON.parse(text.slice(end)));
  block.Today.length = Math.min(today, block.Today.length);
  block["This week"].length = Math.min(week, block["This week"].length);
  if (block.Timing) {
    block.Timing = block.Timing.filter((h) => retainTiming(h, today, week));
    if (!block.Timing.length) delete block.Timing;
  }
  return {
    ...value,
    capture: {
      overview,
      directoryRefs: capture.directoryRefs,
      text:
        block.Today.length + block["This week"].length
          ? text.slice(0, end) + JSON.stringify(block)
          : overview,
      briefs: { today: briefs.today.slice(0, today), week: briefs.week.slice(0, week) },
    },
  };
}

export function budgetReport(original: Observation[], crowded: Reading[]) {
  const result = [];
  for (const today of [1, 2, 3]) {
    for (const week of [1, 2, 3]) {
      const a = report(original.map((o) => shorten(o, today, week)));
      const b = pressureReport(crowded.map((o) => shorten(o, today, week)));
      const sizes = [
        ...a.cases.map((c) => c.contextUnits),
        ...b.cases.map((c) => c.extraUnits),
      ].sort((x, y) => x - y);
      const complete = b.allTargets;
      result.push({
        today,
        week,
        base: a.recall,
        crowded: b.recall,
        complete,
        priority: [a.priorityPrecision, b.priorityPrecision],
        factuality: [a.factuality, b.factuality],
        median: sizes[Math.floor(sizes.length / 2)],
        p95: sizes[Math.ceil(sizes.length * 0.95) - 1],
        max: sizes.at(-1),
      });
    }
  }
  return result;
}

if (import.meta.main) {
  if (process.argv.length !== 2) throw Error("No options for the offline budget benchmark");
  process.stdout.write(JSON.stringify(budgetReport(replay(), replayPressure()), null, 2) + "\n");
}
