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
  const linked = db.prepare<[string], { id: string; suppressed: number }>(`
    SELECT l.doc_id id, EXISTS(
      SELECT 1 FROM documents d JOIN removed_documents r
        ON r.provider_id=d.provider_id AND r.source_id=d.source_id
        AND r.external_id=d.external_id AND r.stream_id=d.stream_id
      WHERE d.id=l.doc_id
    ) suppressed FROM open_loop_docs l WHERE l.loop_id=? ORDER BY l.doc_id LIMIT 9`);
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
    const links = linked.all(id);
    if (links.length > 8 || links.some((row) => row.suppressed)) continue;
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
