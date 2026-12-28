// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { localDay, shiftDay } from "./orientation-clock.js";
import { deadlineLabel, activeDeadline, ownedOpenTask } from "./orientation-index.js";
import { liveOriginals } from "./related-originals.js";
import { knowledgeNodeFence, knowledgeOwnerReadPredicate } from "./storage-fence.js";
import type { OrientationCandidate, OrientationWindow } from "./orientation-types.js";
import type Database from "better-sqlite3";

const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const by = z.strictObject({
  date: z.string(),
  type: z.enum(["by", "on_day"]).optional(),
  kind: z.enum(["by", "on_day"]).optional(),
});
function dated(value: unknown, timeZone: string) {
  const label = typeof value === "string" ? value : by.safeParse(value).data?.date;
  if (!label) return undefined;
  if (day.safeParse(label).success)
    return { at: resolveTemporalRange({ from: label, timeZone }).fromMs, allDay: true };
  if (instant.safeParse(label).success) return { at: Date.parse(label), allDay: false };
  return undefined;
}

// Seek today separately to keep a week-long backlog from hiding it.
// Always compare the parsed instant after the index seek: source offsets
// can put an instant on a different local day from the stored label.
export function taskCandidates(
  db: Database.Database,
  w: OrientationWindow,
  check: () => void,
): OrientationCandidate[] {
  if (!w.tasks || isBrainExcludedSource(w.excludedSources, OPEN_LOOP_SOURCE_ID)) return [];
  const dayStart = localDay(w.todayStart, w.timeZone);
  const first = localDay(w.weekStart, w.timeZone),
    end = localDay(w.weekEnd, w.timeZone);
  const deadlines = db.prepare<
    [string, string],
    { id: string }
  >(`SELECT id FROM open_loops INDEXED BY knowledge_active_deadlines
    WHERE ${activeDeadline} AND ${deadlineLabel}>=? AND ${deadlineLabel}<?
    ORDER BY ${deadlineLabel},importance DESC,id LIMIT 16`);
  const planned = db.prepare<
    [string, string],
    { id: string }
  >(`SELECT id FROM open_loops INDEXED BY knowledge_active_plans
    WHERE ${ownedOpenTask} AND scheduled_for IS NOT NULL AND scheduled_for>=? AND scheduled_for<?
    ORDER BY scheduled_for,importance DESC,id LIMIT 16`);
  const regular = new Set(
    [
      ...deadlines.all(dayStart, shiftDay(dayStart, 1)),
      ...planned.all(dayStart, shiftDay(dayStart, 1)),
      ...deadlines.all(shiftDay(first, -2), shiftDay(end, 2)),
      ...planned.all(first, end),
    ].map((r) => r.id),
  );
  // An offset timestamp can be labelled even two dates away across the
  // date line. Reserve a small indexed window per label so earlier
  // deadlines cannot consume today's entire seek. Plans are civil dates.
  const ids = new Set(regular);
  for (const offset of [-2, -1, 1, 2]) {
    check();
    for (const row of deadlines.all(shiftDay(dayStart, offset), shiftDay(dayStart, offset + 1)))
      ids.add(row.id);
  }
  // Apply the task reader's privacy predicate. Never pull a full
  // description or task history into a brief.
  const visible = db.prepare<
    [string],
    { title: string; importance: number; deadline: string | null; scheduledFor: string | null }
  >(`
    SELECT title,importance,deadline_json deadline,scheduled_for scheduledFor FROM open_loops o
     WHERE o.id=? AND ${ownedOpenTask} AND ${knowledgeOwnerReadPredicate(db, "o.id")}
       AND octet_length(title)<=720 AND length(title)<=180
       AND (deadline_json IS NULL OR (octet_length(deadline_json)<=2048 AND json_valid(deadline_json)))
       AND NOT EXISTS(SELECT 1 FROM knowledge_nodes n WHERE n.id=o.id AND n.validity!='current')`);
  const linked = db.prepare<[string], { id: string }>(
    "SELECT doc_id id FROM open_loop_docs WHERE loop_id=? ORDER BY doc_id LIMIT 9",
  );
  const tracked = db.prepare<[string], { id: string }>("SELECT id FROM knowledge_nodes WHERE id=?");
  const result: OrientationCandidate[] = [];
  for (const id of ids) {
    check();
    const task = visible.get(id);
    if (!task) continue;
    const due = dated(task.deadline ? JSON.parse(task.deadline) : null, w.timeZone);
    const plan = dated(task.scheduledFor, w.timeZone);
    const inWeek = (event: ReturnType<typeof dated>) =>
      !!event && event.at >= w.weekStart && event.at < w.weekEnd;
    const today = (event: ReturnType<typeof dated>) =>
      !!event && event.at >= w.todayStart && event.at < w.tomorrowStart;
    if (!regular.has(id) && !today(due)) continue;
    const chosen = today(due)
      ? due
      : today(plan)
        ? plan
        : inWeek(due)
          ? due
          : inWeek(plan)
            ? plan
            : undefined;
    if (!chosen) continue;
    // A manually recorded task can precede its knowledge mirror.
    if (tracked.get(id)) {
      const fence = knowledgeNodeFence(db, id);
      if (fence.hidden || fence.stale) continue;
    }
    const docs = linked.all(id).map((row) => row.id);
    if (docs.length > 8) continue;
    const originals = liveOriginals(db, docs);
    if (
      docs.some(
        (doc) =>
          !originals.has(doc) ||
          isBrainExcludedSource(w.excludedSources, originals.get(doc)!.source),
      )
    )
      continue;
    // A deadline and a planned day can differ. Never describe a plan as a deadline.
    result.push({
      kind: chosen === due ? "deadline" : "task",
      ...chosen,
      text: task.title,
      refs: ["loop:" + id, ...docs.slice(0, 1).map((doc) => "source:" + doc)],
      priority: (chosen === due ? 84 : 69) + 10 * task.importance,
      subject: "loop:" + id,
      status: chosen === due ? "open, due" : "open, planned",
    });
  }
  return result;
}
