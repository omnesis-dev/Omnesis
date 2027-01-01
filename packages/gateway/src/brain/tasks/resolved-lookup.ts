// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { isOwnedTask, type OpenLoopRow } from "../storage/types.js";
import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import type { TaskItem, TaskQueryService } from "./views.js";
import type { ReadPort } from "../../scheduler/read-port.js";
import type Database from "better-sqlite3";

export type ResolvedTaskCursor = { updated: number; id: string };
interface Selection {
  needle: string;
  ids: Set<string>;
  truncated: boolean;
}
type Outcome = Pick<OpenLoopRow, "state" | "completionNote"> & {
  title: string | null;
  description: string | null;
};

// Physical rows bound each worker turn. Only visible records count against
// the retrieval window, so hidden records cannot set the truncation flag.
const ROWS_PER_READ = 512;
const VISIBLE_WINDOW = 8192;

/** A strike can supersede a completion whose note remains in the journal. */
export function resolutionNote(row: Outcome) {
  return row.state === "done" ? row.completionNote : null;
}

function matchesResolution(needle: string, row: Outcome): boolean {
  return [row.title, row.description, resolutionNote(row)].some((field) =>
    field?.toLowerCase().includes(needle),
  );
}

/** Drive the partial index in key order, including across hidden rows.
 * The join supplies text only for resolutions the owner can still read.
 * Only identifiers and a private continuation key return to the gateway. */
function resolvedTaskMatches(
  db: Database.Database,
  needle: string,
  before: ResolvedTaskCursor | null,
  available: number,
  wanted: number,
) {
  if (!labFeatureEnabled(db, "tasks")) return null;
  const rows = db.prepare<Array<string | number>, ResolvedTaskCursor & Outcome>(`
    SELECT k.last_update AS updated,k.id,k.state,t.title,t.description,t.completion_note AS completionNote
    FROM open_loops k INDEXED BY idx_open_loops_resolved_update_page
    LEFT JOIN open_loops t ON t.id=k.id AND (t.origin!='brain' OR t.accepted=1)
      AND t.resolved_at IS NOT NULL AND ${knowledgeOwnerReadPredicate(db, "k.id")}
    WHERE k.state IN ('done', 'dismissed')
      ${before ? "AND (k.last_update,k.id)<(?,?)" : ""}
    ORDER BY k.last_update DESC,k.id DESC LIMIT ?`);
  const hits: string[] = [];
  let next: ResolvedTaskCursor | null = null,
    visited = 0,
    visible = 0;
  for (const row of rows.iterate(...(before ? [before.updated, before.id] : []), ROWS_PER_READ)) {
    if (++visited === ROWS_PER_READ) next = { updated: row.updated, id: row.id };
    if (row.title === null) continue;
    if (++visible > available) break;
    if (matchesResolution(needle, row)) hits.push(row.id);
    if (hits.length >= wanted) {
      next = { updated: row.updated, id: row.id };
      break;
    }
  }
  return { hits, next, visible };
}

export const RESOLVED_TASK_READS = { resolvedTaskMatches };
export type ResolvedTaskReads = ReadPort<typeof RESOLVED_TASK_READS>;

/** Yield the worker between bounded reads. A selection is only a shortlist.
 * The tool checks the current rows and their evidence again before returning. */
export async function findResolvedTasks(
  reads: ResolvedTaskReads,
  query: string,
  limit: number,
  active: () => boolean,
): Promise<Selection | null> {
  const needle = query.toLowerCase();
  let next: ResolvedTaskCursor | null = null,
    remaining = VISIBLE_WINDOW;
  const ids = new Set<string>();
  do {
    if (!active()) return null;
    const page: ReturnType<typeof resolvedTaskMatches> = await reads.resolvedTaskMatches(
      needle,
      next,
      remaining,
      limit + 1 - ids.size,
    );
    if (!page) return null;
    for (const id of page.hits) ids.add(id);
    remaining -= page.visible;
    next = page.next;
  } while (next && ids.size <= limit && remaining >= 0);
  return { needle, ids, truncated: remaining < 0 };
}

/** A retained resolution is a recorded journal state. Recheck every returned
 * owner, including the extra match used to decide truncation. Never read a
 * retirement trace, which can outlive its owner's deletion. */
export function currentResolutions(tasks: TaskQueryService, selected: Selection, limit: number) {
  const items: TaskItem[] = [];
  for (const id of selected.ids) {
    const item = tasks.get(id);
    if (!item) return null;
    const { row } = item;
    if (
      !isOwnedTask(row) ||
      row.resolvedAt === null ||
      (row.state !== "done" && row.state !== "dismissed") ||
      !matchesResolution(selected.needle, row)
    )
      return null;
    items.push(item);
  }
  return { items: items.slice(0, limit), truncated: selected.truncated || items.length > limit };
}
