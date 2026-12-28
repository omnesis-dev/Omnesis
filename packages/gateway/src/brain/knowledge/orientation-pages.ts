// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { rankPageCues } from "./page-directory.js";
import type { OrientationWindow } from "./orientation-types.js";
import type Database from "better-sqlite3";

const PAGE_LIMIT = 16;

function alternate<T>(a: readonly T[], b: readonly T[]) {
  const items: T[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) items.push(a[i]!);
    if (i < b.length) items.push(b[i]!);
  }
  return items;
}

/** Recency of editing and recency of evidence need not agree. Use two
 * small index windows for evidence so today's traffic cannot consume the
 * entire week. These date strings produce leads only. The caller checks
 * the exact instant, source permissions, revisions and complete proof. */
function supportingClaims(db: Database.Database, w: OrientationWindow, check: () => void) {
  const recent = db.prepare<[string, string], { id: string }>(`
    WITH recent AS MATERIALIZED (
      SELECT rowid rid,source_created_at stamp FROM documents INDEXED BY idx_documents_source_created_at
      WHERE source_created_at>=? AND source_created_at<?
      ORDER BY source_created_at DESC,rowid DESC LIMIT 40
    )
    SELECT d.id FROM recent r CROSS JOIN documents d ON d.rowid=r.rid
    ORDER BY r.stamp DESC,r.rid DESC`);
  const uses = db.prepare<[string], { id: string; claim: string }>(`
    SELECT node_id id,claim_id claim FROM knowledge_dependencies INDEXED BY knowledge_source_support
    WHERE target_kind='source' AND relation='supports' AND target_id=? ORDER BY rowid DESC LIMIT 4`);
  const wiki = db.prepare<[string]>(
    "SELECT 1 FROM knowledge_nodes WHERE id=? AND kind='wiki' AND validity='current'",
  );
  function window(from: number, to: number) {
    if (from >= to) return [];
    check();
    const found = new Map<string, Set<string>>();
    for (const row of recent.all(new Date(from).toISOString(), new Date(to).toISOString())) {
      check();
      for (const { id, claim } of uses.all(row.id)) {
        let selected = found.get(id);
        if (!selected) {
          if (found.size >= PAGE_LIMIT || !wiki.get(id)) continue;
          selected = new Set();
          found.set(id, selected);
        }
        if (selected.size < 4) selected.add(claim);
      }
    }
    return [...found.entries()];
  }
  const today = window(w.todayStart, w.now + 1000);
  const week = window(w.weekStart, w.todayStart);
  const supporting = new Map<string, Set<string>>();
  // Alternate both pages and individual claims so the first window
  // cannot fill either shortlist before we reach the other.
  for (const [id, hits] of alternate(today, week)) {
    const prior = supporting.get(id);
    const merged = prior ? new Set(alternate([...prior], [...hits])) : hits;
    supporting.set(id, new Set([...merged].slice(0, 4)));
  }
  return supporting;
}

/** All routes are internal candidates. A cue pending refresh has no
 * authority even as a lead. Never raise the page or proof budget. */
export function orientationPages(db: Database.Database, w: OrientationWindow, check: () => void) {
  const recent = db
    .prepare<[], { id: string }>(
      `SELECT id FROM knowledge_nodes INDEXED BY knowledge_wiki_recency
    WHERE kind='wiki' ORDER BY updated_at DESC,id LIMIT ${PAGE_LIMIT}`,
    )
    .all()
    .map(({ id }) => id);
  if (!recent.length) return [];
  const queries = w.query ? rankPageCues(db, w.query.slice(0, 1024), [], check) : [];
  const current = db.prepare<[string]>(`
    SELECT 1 FROM knowledge_nodes n WHERE id=? AND kind='wiki' AND validity='current'
    AND NOT EXISTS(SELECT 1 FROM knowledge_cue_pending p WHERE p.node_id=n.id)
    AND json_extract(n.fields_json,'$.withdrawn') IS NOT 1`);
  const cued = queries.filter((id) => current.get(id)).slice(0, 4);
  const supporting = supportingClaims(db, w, check);
  // Keep ordinary recency order on a small library. Reserve space on a
  // busy one for evidence that has not caused a recent page edit.
  const additional = [...supporting.keys()].filter((id) => !recent.includes(id)).slice(0, 8);
  // Check only the bounded shortlist. A page kept for history remains
  // deliberately retrievable without announcing its claims as current.
  const historical = db.prepare<[string]>(
    "SELECT 1 FROM knowledge_nodes WHERE id=? AND json_extract(metadata_json,'$.activity')='historical'",
  );
  return [...new Set([...cued, ...additional, ...recent])]
    .filter((id) => !historical.get(id))
    .slice(0, PAGE_LIMIT)
    .map((id) => ({
      id,
      hints: supporting.get(id) ?? new Set<string>(),
      cued: cued.includes(id),
    }));
}
