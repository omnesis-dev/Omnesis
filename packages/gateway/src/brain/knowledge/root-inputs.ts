// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { brainSourceInclusionSql } from "../source-exclusion.js";
import { withKnowledgeLookups } from "./read-lookups.js";
import { rootCandidate, rootImportance } from "./root-changes.js";
import { isKnowledgeNodeReadable, knowledgeNodeFences } from "./storage-fence.js";
import { originalSizeSql, prepareKnowledgeEvidenceRevision } from "./storage-source-fence.js";
import type Database from "better-sqlite3";
import type { KnowledgeNode } from "./types.js";

export type OrientationHint = Pick<
  KnowledgeNode,
  "id" | "title" | "kind" | "revision" | "meaningRevision" | "plainText" | "validity"
> & {
  contentTruncated: boolean;
  orientationIncomplete: boolean;
  recentChange?: true;
};
type Ranked = { id: string; importance: number; updated: number };

// The suggestion can reveal a title even without its citations. Check
// every dependency (including context links) under the current policy
// and removal ledgers. Restrict caches to this synchronous read snapshot.
export function rootHintScope(
  db: Database.Database,
  tasks: boolean,
  excluded: readonly string[],
  budget = { edges: 1024, limited: false },
) {
  // Later columns (including content hashes and metadata) may require
  // traversing overflow pages. Check lengths from record headers first.
  const size = originalSizeSql(db) ?? "NULL";
  let bytes = 8 * 1024 * 1024;
  const accepted = brainSourceInclusionSql(excluded, "d.source_id");
  const read = db.prepare<
    Array<string | number>,
    { kind: string; id: string; visible: number; bytes: number | null }
  >(`
   SELECT dep.target_id AS id,dep.target_kind AS kind,
     CASE WHEN dep.target_kind='source' THEN ${size} END AS bytes,
     CASE WHEN dep.target_kind='source' THEN d.id IS NOT NULL AND ${accepted.sql}
       ELSE n.id IS NOT NULL AND COALESCE(json_extract(n.fields_json,'$.withdrawn'),0)!=1 ${tasks ? "" : "AND n.kind!='loop'"} END AS visible
   FROM knowledge_dependencies dep
   LEFT JOIN documents d ON dep.target_kind='source' AND d.id=dep.target_id
   LEFT JOIN knowledge_nodes n ON dep.target_kind='node' AND n.id=dep.target_id
   WHERE dep.node_id=? LIMIT ?`);
  const linked =
    !tasks &&
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='observation_related_loops'",
      )
      .get()
      ? db.prepare("SELECT 1 FROM observation_related_loops WHERE observation_id=? LIMIT 1")
      : null;
  const sources = new Map<string, boolean>();
  let revision: ReturnType<typeof prepareKnowledgeEvidenceRevision> | undefined;
  return (id: string) => {
    let remaining = 64;
    const nodes = new Set([id]);
    for (const node of nodes) {
      if (linked?.get(node) || (node !== id && !isKnowledgeNodeReadable(db, node))) return false;
      for (const input of read.all(...accepted.params, node, remaining + 1)) {
        if (--remaining < 0 || --budget.edges < 0) {
          budget.limited = true;
          return false;
        }
        if (!input.visible) return false;
        if (input.kind === "node") nodes.add(input.id);
        else {
          if (!sources.has(input.id)) {
            if (input.bytes === null || input.bytes > 1024 * 1024 || input.bytes > bytes) {
              budget.limited = true;
              return false;
            }
            bytes -= input.bytes;
            revision ??= prepareKnowledgeEvidenceRevision(db);
            sources.set(input.id, revision(input.id) !== null);
          }
          if (!sources.get(input.id)) return false;
        }
      }
    }
    return true;
  };
}

/** Preserve room in the pending review for a new page even after a
 * burst of other activity and vice versa. Each list is newest first. */
function alternate(pages: string[], others: string[]) {
  const first: string[] = [];
  for (let i = 0; i < Math.max(pages.length, others.length); i++) {
    if (i < pages.length) first.push(pages[i]!);
    if (i < others.length) first.push(others[i]!);
  }
  return first;
}

export function hintText(text: string, width: number) {
  return text.slice(0, width).replace(/[\uD800-\uDBFF]$/u, "");
}

/** Rebuild from current records. Reserve half the room for recent
 * changes and fill spare places in either direction. Hints confer
 * neither proof nor editing rights. */
export function rootInputs(
  db: Database.Database,
  maximum: number,
  tasks: boolean,
  excluded: readonly string[],
): OrientationHint[] {
  return db.transaction(() =>
    withKnowledgeLookups(db, () => {
      const limit = Math.min(maximum, 64);
      const latest = db
        .prepare<[], { id: string; page: number }>(
          `
     SELECT n.id,c.page FROM knowledge_root_changes c CROSS JOIN knowledge_nodes n ON n.id=c.node_id
     WHERE n.meaning_revision=c.meaning_revision AND ${rootCandidate} ${tasks ? "" : "AND kind!='loop'"}
     ORDER BY c.seq DESC`,
        )
        .all();
      const pages = latest.filter((k) => k.page).map((k) => k.id);
      const others = latest.filter((k) => !k.page).map((k) => k.id);
      const recent = new Set(alternate(pages, others));
      // Seek each enabled group separately so disabled tasks cannot
      // consume all the places reserved for other pages.
      const top = db.prepare<[number, number], Ranked>(`
      SELECT id,${rootImportance} AS importance,updated_at AS updated
      FROM knowledge_nodes INDEXED BY knowledge_root_importance
      WHERE (kind='loop')=? AND ${rootCandidate}
      ORDER BY ${rootImportance} DESC,updated_at DESC,id LIMIT ?`);
      const count = limit * 2 + 1;
      const general = top.all(0, count);
      const loops = tasks ? top.all(1, count) : [];
      const ranked = [...general, ...loops].sort(
        (a, b) => b.importance - a.importance || b.updated - a.updated || a.id.localeCompare(b.id),
      );
      const priority = ranked.map((k) => k.id);
      const changes = [...recent];
      const budget = { edges: 2048, limited: false };
      const scope = rootHintScope(db, tasks, excluded, budget);
      const visible = new Set<string>();
      const tried = new Set<string>();
      const check = (batch: string[], retry: boolean) => {
        const fences = knowledgeNodeFences(
          db,
          batch.map((id) => ({ id })),
          "page-hint",
        );
        // The ancestor budget applies to a whole batch. Split once if
        // nothing was readable to give smaller pages an independent try.
        if (retry && batch.length > 1 && fences.every((f) => f.hidden)) {
          const mid = Math.ceil(batch.length / 2);
          check(batch.slice(0, mid), false);
          check(batch.slice(mid), false);
          return;
        }
        batch.forEach((id, i) => {
          if (!fences[i]!.hidden && !fences[i]!.stale) visible.add(id);
        });
      };
      // Visit candidates in the order they would win a seat. Validating
      // every retained change before taking the leading few is expensive
      // on pages backed by many different originals.
      const fill = (keys: string[], target: number) => {
        let pos = 0;
        while (pos < keys.length && visible.size < target && budget.edges > 0) {
          const batch: string[] = [];
          const missing = Math.min(16, target - visible.size);
          while (pos < keys.length && batch.length < missing && budget.edges > 0) {
            const id = keys[pos++]!;
            if (tried.has(id)) continue;
            tried.add(id);
            if (scope(id)) batch.push(id);
          }
          check(batch, true);
        }
      };
      fill(changes, Math.ceil(limit / 2));
      fill(priority, limit);
      fill(changes, limit);
      const ids = [...visible];
      const incomplete =
        budget.limited ||
        general.length === count ||
        loops.length === count ||
        changes.some((id) => !tried.has(id)) ||
        priority.some((id) => !tried.has(id));
      const width = Math.max(96, Math.min(1200, Math.floor(12000 / Math.max(1, ids.length))));
      const summary = db.prepare<
        [number, string],
        Omit<OrientationHint, "contentTruncated" | "orientationIncomplete">
      >(`
      SELECT id,kind,revision,meaning_revision AS meaningRevision,validity,
        substr(title,1,201) AS title,substr(plain_text,1,?) AS plainText
      FROM knowledge_nodes WHERE id=?`);
      return ids.map((id) => {
        const r = summary.get(width + 1, id)!;
        return {
          ...r,
          plainText: hintText(r.plainText, width),
          title: hintText(r.title, 200),
          ...(recent.has(id) ? { recentChange: true as const } : {}),
          contentTruncated: r.plainText.length > width || r.title.length > 200,
          orientationIncomplete: incomplete,
        };
      });
    }),
  )();
}
