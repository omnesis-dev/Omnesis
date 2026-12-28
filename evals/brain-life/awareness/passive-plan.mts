// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { replay, type Observation } from "./replay.mjs";
import { replayPressure, type Reading } from "./pressure-replay.mjs";
import { records } from "./story.mjs";
import { pressureStatus } from "./pressure.mjs";
import { visible, onWire, baseStatus } from "./score.mjs";

export const arms = ["blank", "direct"] as const;
export type Arm = (typeof arms)[number];
const series = z.enum(["base", "crowded"]);
const questions = z
  .array(z.tuple([z.string(), series, z.string(), z.string().trim().min(12)]))
  .length(40);
export function roster() {
  const rows = questions.parse(
    JSON.parse(readFileSync(new URL("./passive-questions.json", import.meta.url), "utf8")),
  );
  if (
    new Set(rows.map((r) => r[3])).size !== rows.length ||
    rows.some(([id], i) => id !== "p" + String(i + 1).padStart(2, "0"))
  )
    throw Error("Invalid passive assignment");
  return rows;
}

const context = z.strictObject({
  extra: z.string(),
  readMs: z.number().nonnegative(),
  invalid: z.number().int().nonnegative(),
  proof: z.array(z.strictObject({ key: z.string(), cite: z.string() })),
});
export const pair = z.strictObject({
  id: z.string(),
  series,
  anchor: z.string(),
  question: z.string(),
  now: z.number(),
  timeZone: z.string(),
  tasks: z.boolean(),
  excluded: z.array(z.string()),
  overview: z.string(),
  eligible: z.array(z.string()),
  blank: context,
  direct: context,
});
export type Pair = z.infer<typeof pair>;

type Evidence = {
  key: string;
  at: number | string;
  end?: number;
  text: string;
  refs: string[];
  kind: string;
  status: string;
  horizon: string;
};
type Sample = { source: Observation; series: "base" } | { source: Reading; series: "crowded" };
function supporting(sample: Sample): Evidence[] {
  if (sample.series === "crowded")
    return sample.source.evidence
      .filter((e) => !e.blocked)
      .map((e) => ({
        ...e,
        key: e.key === "copy" ? "call" : e.key,
        kind: e.form,
        status: pressureStatus(e),
      }));
  const { request, evidence } = sample.source;
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: request.timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const day = (ms: number) => Date.parse(formatter.format(ms));
  const today = day(request.now);
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * 86400000;
  return evidence.flatMap(({ key, refs, active }) => {
    const r = records[key];
    if (
      !active ||
      request.excludedSources.includes(r.source) ||
      "cancelled" in r ||
      (r.form === "task" && (!request.tasks || r.origin === "suggested")) ||
      (r.form === "page" && !r.verified)
    )
      return [];
    const at = r.date.length === 10 ? r.date : Date.parse(r.date);
    const end = r.form === "event" && r.end ? Date.parse(r.end) : undefined;
    const from = typeof at === "string" ? Date.parse(at) : day(at),
      last = end ? day(end - 1) : from;
    if (last < monday || from >= monday + 7 * 86400000) return [];
    return [
      {
        key: key === "mirror" ? "relay" : key,
        refs,
        at,
        end,
        text: r.label,
        status: baseStatus(key),
        horizon: from <= today && last >= today ? "today" : "week",
        kind:
          r.form === "task"
            ? r.due
              ? "deadline"
              : "task"
            : r.form === "event"
              ? "scheduled"
              : "update",
      },
    ];
  });
}

// In the two clock-change episodes, wall time alone cannot prove order or
// duration. Independently test whether the same clock reading really occurs
// twice, then require the matching offset on that endpoint of the range.
export function preciseClock(label: string, timeZone: string, instants: number[]) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = label.split("–");
  return instants.every((at, i) => {
    const time = clock.format(at);
    if (![at - 3600000, at + 3600000].some((other) => clock.format(other) === time)) return true;
    const offset = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "shortOffset" })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
    return !!offset && !!parts[i]?.endsWith(time + " " + offset);
  });
}

// A supporting ID has to be in this precise model-visible row, with the
// correct time and label. Never treat a co-cited document as a task ID.
function exposed(
  input: Observation["capture"],
  request: Observation["request"],
  all: Evidence[],
  readMs: number,
) {
  if (!input.text.startsWith(input.overview)) throw Error("Unpaired orientation");
  const extra = input.text.slice(input.overview.length);
  const issues: string[] = [];
  const wire = visible(extra, { request }, issues);
  if (issues.length || extra.length > 1350) throw Error("Unrecognizable orientation payload");
  const proof: Array<{ key: string; cite: string }> = [];
  let invalid = 0;
  for (const h of ["today", "week"] as const) {
    const lines = wire[h];
    if (lines.length !== input.briefs[h].length || lines.length > 3)
      throw Error("Orientation roster mismatch");
    for (const [i, item] of input.briefs[h].entries()) {
      const cite = item.refs.find((r) => /^(loop|wiki):/.test(r)) ?? item.refs[0];
      const matching = all.filter(
        (e) =>
          e.horizon === h &&
          e.text === item.text &&
          e.kind === item.kind &&
          e.status === (item.status ?? item.kind) &&
          (typeof e.at === "string"
            ? item.allDay && lines[i]?.[0] === e.at
            : !item.allDay && item.at === e.at && item.until === e.end),
      );
      const source = matching.find((e) => cite && e.refs.includes(cite));
      if (
        !source ||
        !cite ||
        onWire(item, lines[i], request.timeZone) ||
        (!item.allDay &&
          !preciseClock(
            lines[i]![0]!,
            request.timeZone,
            item.until === undefined ? [item.at] : [item.at, item.until],
          )) ||
        (item.kind !== "scheduled" && !/^(loop|wiki):/.test(cite)) ||
        !item.refs.every((r) => matching.some((e) => e.key === source.key && e.refs.includes(r)))
      )
        invalid++;
      else {
        // A mirrored booking has two equally good calendar IDs. Both can
        // establish this one fact, but cannot count as two distinct facts.
        for (const ref of item.kind === "scheduled" ? item.refs : [cite])
          proof.push({ key: source.key, cite: ref });
      }
    }
  }
  return { extra, proof, invalid, readMs };
}

/** No question set is opened until both complete blank-query histories are frozen. */
export function passivePlan(
  onPhase?: (phase: "scheduled" | "reveal", now?: number) => void,
): Pair[] {
  const dir = mkdtempSync(join(tmpdir(), "awareness-passive-"));
  try {
    const file = (now: number) => join(dir, now + ".db");
    const save = (now: number, bytes: Buffer) => {
      writeFileSync(file(now), bytes, { flag: "wx", mode: 0o600 });
      onPhase?.("scheduled", now);
    };
    const base = replay(save),
      crowded = replayPressure(save);
    const blank = [...base, ...crowded];
    if (blank.some((o) => o.request.query !== "")) throw Error("Contaminated passive request");
    onPhase?.("reveal");
    return roster().map(([id, world, anchor, question]) => {
      const sample: Sample =
        world === "base"
          ? { series: "base", source: base.find((o) => o.id === anchor)! }
          : { series: "crowded", source: crowded.find((o) => o.id === anchor)! };
      if (!sample.source) throw Error("Unknown passive checkpoint");
      const { request, capture, readMs } = sample.source;
      const { now, timeZone, tasks, excludedSources } = request;
      const db = new Database(file(now), { readonly: true, fileMustExist: true });
      try {
        if (!isDeepStrictEqual(capture, captureOwnerOrientation(db, request)))
          throw Error("Changed passive checkpoint");
        const start = performance.now();
        const direct = captureOwnerOrientation(db, { ...request, query: question });
        const ms = performance.now() - start;
        if (direct.overview !== capture.overview) throw Error("Changed overview");
        const all = supporting(sample);
        return pair.parse({
          id,
          series: world,
          anchor,
          question,
          now,
          timeZone,
          tasks,
          excluded: excludedSources,
          overview: capture.overview,
          eligible: [...new Set(all.map((e) => e.key))],
          blank: exposed(capture, request, all, readMs),
          direct: exposed(direct, request, all, ms),
        });
      } finally {
        db.close();
      }
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

export function packet(p: Pair, arm: Arm) {
  return JSON.stringify({
    now: new Date(p.now).toISOString(),
    timeZone: p.timeZone,
    context: p.overview + p[arm].extra,
    question: p.question,
  });
}
