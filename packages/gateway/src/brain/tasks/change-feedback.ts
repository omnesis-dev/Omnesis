// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { wordSet, wordOverlap, DEFAULT_LOOKUP_OPTIONS } from "../interest/lookup.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { readTaskAuthorship } from "../storage/tasks.js";
import type { OpenLoopRow, TaskAuthoredField, TaskEvent } from "../storage/types.js";
import type Database from "better-sqlite3";

const RECENT_DECISION_MS = 24 * 60 * 60 * 1000;
const HISTORY_WINDOW = 256;
const CONFIRMATIONS_TO_RESTORE = 2;

function fields(event: TaskEvent): TaskAuthoredField[] {
  if (event.kind === "auto_applied")
    return event.change?.kind === "complete" ? ["state"] : (event.change?.fields ?? []);
  if (event.kind !== "proposal_confirmed" && event.kind !== "proposal_kept") return [];
  const proposal = event.before?.proposedChange;
  if (proposal?.kind === "complete") return ["state"];
  if (proposal?.kind !== "edit") return [];
  return (["title", "description", "deadline"] as const).filter(
    (field) => proposal.fields?.[field] !== undefined,
  );
}

/**
 * Compare the action and at least one substantive title word locally. Never
 * send another task to the verifier or learn from accepting a new suggestion.
 * A refusal or undo asks for review of that field on similar tasks until the
 * owner has confirmed two subsequent changes. An approval never substitutes
 * for an intent or evidence check.
 */
export function readChangeFeedback(
  db: Database.Database,
  loop: Pick<OpenLoopRow, "id" | "title">,
  at: number,
  learnAcrossTasks: boolean,
) {
  const { authored, latestEventSeq } = readTaskAuthorship(db, loop.id, at - RECENT_DECISION_MS);
  const subject = wordSet(loop.title);
  const action = subject.values().next().value;
  const cautious = new Set<TaskAuthoredField>();
  const confirmations = new Map<TaskAuthoredField, number>();
  const undone = new Set<number>();
  // Bound the scan on the ledger primary key even with no task events.
  const rows = db
    .prepare<[number, string | null], { seq: number; loop_id: string; event_json: string }>(
      `SELECT seq, loop_id, event_json FROM open_loop_ledger
     WHERE seq > (SELECT MAX(seq) FROM open_loop_ledger) - ?
       AND loop_id = COALESCE(?,loop_id)
       AND event_json IS NOT NULL AND ${knowledgeOwnerReadPredicate(db, "open_loop_ledger.loop_id")} ORDER BY seq DESC`,
    )
    .iterate(HISTORY_WINDOW, learnAcrossTasks ? null : loop.id);
  for (const row of rows) {
    const event = JSON.parse(row.event_json) as TaskEvent;
    if (event.kind === "undone" && event.undoOf !== undefined) {
      undone.add(event.undoOf);
      continue;
    }
    const reversed = undone.has(row.seq);
    if (event.kind === "auto_applied" ? !reversed : reversed) continue;
    if (!event.before) continue;
    const changed = fields(event);
    if (!changed.length) continue;
    if (row.loop_id !== loop.id) {
      const other = wordSet(event.before.title);
      if (
        action !== other.values().next().value ||
        wordOverlap(subject, other) < DEFAULT_LOOKUP_OPTIONS.overlapFloor
      )
        continue;
    }
    for (const field of changed) {
      const count = confirmations.get(field) ?? 0;
      if (event.kind === "proposal_confirmed") confirmations.set(field, count + 1);
      else if (count < CONFIRMATIONS_TO_RESTORE) cautious.add(field);
    }
  }
  return { authored, latestEventSeq, cautious };
}
