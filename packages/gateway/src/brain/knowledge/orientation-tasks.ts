// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { localDay, shiftDay } from "./orientation-clock.js";
import { deadlineLabel, activeDeadline, ownedOpenTask } from "./orientation-index.js";
import { liveOriginals } from "./related-originals.js";
import { knowledgeNodeFences, knowledgeOwnerReadPredicate } from "./storage-fence.js";
import type { OrientationCandidate, OrientationWindow } from "./orientation-types.js";
import type Database from "better-sqlite3";

const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const by = z.strictObject({
  date: z.string(),
  type: z.enum(["by", "on_day"]).optional(),
  kind: z.enum(["by", "on_day"]).optional(),
});
function dated(value: unknown, timeZone: string, midnights: Map<string, number>) {
  const label = typeof value === "string" ? value : by.safeParse(value).data?.date;
  if (!label) return undefined;
  if (day.safeParse(label).success) {
    let at = midnights.get(label);
    if (at === undefined) {
      at = resolveTemporalRange({ from: label, timeZone }).fromMs;
      midnights.set(label, at);
    }
    return { at, allDay: true };
  }
  if (instant.safeParse(label).success) return { at: Date.parse(label), allDay: false };
  return undefined;
}

// Reserve an indexed slice per label. A busy Monday or a weekend just
// outside the window must not consume the whole week's candidate budget.
// Only the parsed instant can place an offset deadline in a local week.
export function taskCandidates(
  db: Database.Database,
  w: OrientationWindow,
  check: () => void,
): OrientationCandidate[] {
  if (!w.tasks || isBrainExcludedSource(w.excludedSources, OPEN_LOOP_SOURCE_ID)) return [];
  const first = localDay(w.weekStart, w.timeZone);
  const todayIndex = (new Date(localDay(w.now, w.timeZone)).getUTCDay() + 6) % 7;
  const deadlines = db.prepare<
    [string, string, number],
    { id: string }
  >(`SELECT id FROM open_loops INDEXED BY knowledge_active_deadlines
    WHERE ${activeDeadline} AND ${deadlineLabel}>=? AND ${deadlineLabel}<?
    ORDER BY ${deadlineLabel},importance DESC,id LIMIT ?`);
  const planned = db.prepare<
    [string, string, number],
    { id: string }
  >(`SELECT id FROM open_loops INDEXED BY knowledge_active_plans
    WHERE ${ownedOpenTask} AND scheduled_for IS NOT NULL AND scheduled_for>=? AND scheduled_for<?
    ORDER BY scheduled_for,importance DESC,id LIMIT ?`);
  // Opposite sides of the date line can differ by two civil dates.
  // Three nearby labels × 16, two × 8 and six × 4 give 88 deadlines.
  // Plans have no offset, so add at most 16 today and 4 × 6 elsewhere.
  const ids = new Set<string>();
  for (let index = -2; index < 9; index++) {
    check();
    const from = shiftDay(first, index);
    const to = shiftDay(first, index + 1);
    const distance = Math.abs(index - todayIndex);
    const limit = distance <= 1 ? 16 : distance === 2 ? 8 : 4;
    for (const row of deadlines.all(from, to, limit)) ids.add(row.id);
    if (index >= 0 && index < 7)
      for (const row of planned.all(from, to, distance ? 4 : 16)) ids.add(row.id);
  }
  // The owner row is authoritative for a standalone task the user entered.
  // Its mirror can lag an edit. Only a dependency-free task can skip the
  // ancestor walk, never a review, erasure or non-current mirror. The old
  // mirror stays stale for every other consumer until it catches up.
  const visible = db.prepare<
    [string],
    {
      id: string;
      tracked: number;
      title: string;
      importance: number;
      deadline: string | null;
      scheduledFor: string | null;
    }
  >(`
    SELECT o.id,title,importance,deadline_json deadline,scheduled_for scheduledFor,
      EXISTS(SELECT 1 FROM knowledge_nodes n WHERE n.id=o.id AND (
        n.kind!='loop' OR o.origin IS NOT 'user' OR
        EXISTS(SELECT 1 FROM open_loop_docs d WHERE d.loop_id=o.id) OR
        EXISTS(SELECT 1 FROM knowledge_dependencies d WHERE d.node_id=o.id)
      )) tracked FROM open_loops o
     WHERE o.id=? AND ${ownedOpenTask} AND ${knowledgeOwnerReadPredicate(db, "o.id")}
       AND NOT EXISTS(SELECT 1 FROM knowledge_owner_changes c WHERE c.owner_id=o.id
         AND (c.kind!='loop' OR c.operation!='update'))
       AND octet_length(title)<=720 AND length(title)<=180
       AND (deadline_json IS NULL OR (octet_length(deadline_json)<=2048 AND json_valid(deadline_json)))
       AND NOT EXISTS(SELECT 1 FROM knowledge_nodes n WHERE n.id=o.id AND n.validity!='current')`);
  const linked = db.prepare<[string], { id: string }>(
    "SELECT doc_id id FROM open_loop_docs WHERE loop_id=? ORDER BY doc_id LIMIT 9",
  );
  // Only tasks with an existing mirror require its ancestry to be current.
  // Separate a large graph from its neighbours if the hint budget overflows.
  const candidates = [...ids].flatMap((id) => {
    check();
    return visible.get(id) ?? [];
  });
  const tracked = candidates.filter((task) => task.tracked);
  const omit = new Set<string>();
  function assess(group: { id: string }[]) {
    check();
    const fences = knowledgeNodeFences(db, group, "page-hint");
    if (group.length > 1 && fences.every((f) => f.hidden)) {
      const middle = group.length >> 1;
      assess(group.slice(0, middle));
      assess(group.slice(middle));
      return;
    }
    fences.forEach((f, i) => {
      if (f.hidden || f.stale) omit.add(group[i]!.id);
    });
  }
  if (tracked.length) assess(tracked);
  // All labels here belong to one view in one time zone.
  const midnights = new Map<string, number>();
  const result: OrientationCandidate[] = [];
  for (const task of candidates) {
    check();
    const { id } = task;
    if (omit.has(id)) continue;
    const due = dated(task.deadline ? JSON.parse(task.deadline) : null, w.timeZone, midnights);
    const plan = dated(task.scheduledFor, w.timeZone, midnights);
    const inWeek = (event: ReturnType<typeof dated>) =>
      !!event && event.at >= w.weekStart && event.at < w.weekEnd;
    const today = (event: ReturnType<typeof dated>) =>
      !!event && event.at >= w.todayStart && event.at < w.tomorrowStart;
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
    const links = linked.all(id);
    if (links.length > 8) continue;
    const docs = links.map((row) => row.id);
    if (docs.length) {
      const originals = liveOriginals(db, docs);
      if (
        docs.some(
          (doc) =>
            !originals.has(doc) ||
            isBrainExcludedSource(w.excludedSources, originals.get(doc)!.source),
        )
      )
        continue;
    }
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
