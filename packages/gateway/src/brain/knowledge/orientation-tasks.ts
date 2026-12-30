// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { unresolvedAnswerRoute } from "./cue-index.js";
import { answerRouteGuard } from "./answer-routes.js";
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
  let routeCheck: ReturnType<typeof taskRouteCheck> | undefined;
  const allowHint = (id: string, selector: string | null) =>
    (routeCheck ??= taskRouteCheck(db, w, check))(id, selector);
  function assess(group: { id: string }[]) {
    check();
    const fences = knowledgeNodeFences(db, group, { allowHint });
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

/** A later message can challenge a task or one of its premises without
 * changing any of the documents it cites. Only the automatic highlight
 * pauses. The task, its schedule and its evidence stay with the owner. */
function taskRouteCheck(db: Database.Database, w: OrientationWindow, check: () => void) {
  const source = db.prepare<[string], string>("SELECT source_id FROM documents WHERE id=?").pluck();
  const allows = answerRouteGuard(db, undefined, (id) => {
    const account = source.get(id);
    return !!account && !isBrainExcludedSource(w.excludedSources, account);
  });
  // A selected claim on a large page costs one indexed lookup. A whole
  // task may cover several claims. Inspect their state before considering
  // a lead, since a completed review can leave a disputed statement.
  type Row = { id: string; meaning: number; revision: number; disputed: number; routed: number };
  const select = `SELECT c.id,c.meaning_revision meaning,n.revision,
    (c.epistemic_status='disputed' OR EXISTS(
      SELECT 1 FROM knowledge_dependencies d WHERE d.node_id=c.node_id
      AND d.claim_id=c.id AND d.relation='contradicts')) AS disputed,
    EXISTS(SELECT 1 FROM knowledge_routing_hints
      WHERE node_id=c.node_id AND claim_id=c.id AND ${unresolvedAnswerRoute}) AS routed
    FROM knowledge_claims c JOIN knowledge_nodes n ON n.id=c.node_id WHERE c.node_id=?`;
  const whole = db.prepare<[string], Row>(select + " LIMIT 65");
  const one = db.prepare<[string, string], Row>(select + " AND c.id=?");
  // Fetch text and supporting versions only for statements with a lead.
  const statement = db
    .prepare<[string, string], string>(
      "SELECT text FROM knowledge_claims WHERE node_id=? AND id=? AND octet_length(text)<=4096",
    )
    .pluck();
  const support = db.prepare<
    [string, string],
    { targetKind: "source"; targetId: string; inputVersion: string }
  >(`
    SELECT 'source' AS targetKind,d.target_id AS targetId,json_extract(d.input_version_json,'$') AS inputVersion
    FROM knowledge_dependencies d JOIN knowledge_claims c ON c.node_id=d.node_id AND c.id=d.claim_id
    WHERE d.node_id=? AND d.claim_id=? AND d.target_kind='source' AND d.relation='supports'
      AND (c.support_logic!='any' OR d.ref IN (SELECT value FROM json_each(c.witness_refs_json))) LIMIT 65`);
  let leads = 0;
  const cache = new Map<string, boolean>();
  function active(nodeId: string, claimId: string | null) {
    const rows = claimId === null ? whole.all(nodeId) : one.all(nodeId, claimId);
    if (rows.length > 64 || (claimId !== null && !rows.length)) return false;
    for (const { id, meaning, revision, disputed, routed } of rows) {
      if (disputed) return false;
      if (!routed) continue;
      if (++leads > 64) return false;
      const text = statement.get(nodeId, id);
      if (!text) return false;
      const refs = support.all(nodeId, id);
      if (
        refs.length > 64 ||
        !allows({ nodeId, id, text, meaningRevision: meaning }, revision, refs)
      )
        return false;
    }
    return true;
  }
  return (id: string, selector: string | null) => {
    check();
    const key = JSON.stringify([id, selector]);
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (cache.size >= 256) return false;
    const allowed = active(id, selector);
    cache.set(key, allowed);
    return allowed;
  };
}
