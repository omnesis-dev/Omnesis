// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isBrainExcludedSource } from "../source-exclusion.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { liveOriginals } from "./related-originals.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { orientationObservation, orientationSourceBudget } from "./orientation-claims.js";
import type { OrientationCandidate, OrientationWindow } from "./orientation-types.js";
import type Database from "better-sqlite3";

/** A fact goes in the period in which its evidence was recorded. A later
 * rewrite of a page does not make an old activity happen again. Use only
 * simple independent observations here. The full reader can interpret
 * alternatives, dependencies through other nodes and nested conditions. */
export function wikiCandidates(db: Database.Database, w: OrientationWindow, check: () => void) {
  if (isBrainExcludedSource(w.excludedSources, KNOWLEDGE_SOURCE_ID)) return [];
  const pages = db
    .prepare<[], { id: string }>(
      `SELECT id FROM knowledge_nodes INDEXED BY knowledge_wiki_recency
    WHERE kind='wiki' ORDER BY updated_at DESC,id LIMIT 16`,
    )
    .all();
  if (!pages.length) return [];
  const claims = db.prepare<[string, string], { id: string; logic: string }>(`
    SELECT id,support_logic logic FROM knowledge_claims
      WHERE node_id=? AND parent_id IS NULL AND verification='verified' AND verifier=?
        AND modality='observation' AND epistemic_status='asserted' AND length(text)<=180
      ORDER BY id LIMIT 8`);
  const dependencies = db.prepare<
    [string, string],
    { id: string; kind: string; relation: string }
  >(`
    SELECT target_id id,target_kind kind,relation FROM knowledge_dependencies WHERE node_id=? AND claim_id=?
    ORDER BY ref LIMIT 5`);
  const groups = pages.map((page) => {
    check();
    const candidates = claims.all(page.id, CONTEXTUAL_VERIFIER).flatMap((claim) => {
      const deps = dependencies.all(page.id, claim.id);
      if (
        !deps.length ||
        deps.length > 4 ||
        (claim.logic === "any" && deps.length > 1) ||
        deps.some((d) => d.kind !== "source")
      )
        return [];
      // A recent mention for context does not make older evidence recent.
      // Check visibility for the whole group, but date and link only proof.
      const docs = [...new Set(deps.filter((d) => d.relation === "supports").map((d) => d.id))];
      if (!docs.length) return [];
      return [
        {
          ref: "wiki:" + page.id + "#claim:" + claim.id,
          docs,
          all: deps.map((d) => d.id),
        },
      ];
    });
    return { id: page.id, candidates };
  });
  const rows = liveOriginals(
    db,
    groups.flatMap((page) => page.candidates.flatMap((item) => item.all)),
  );
  const allowSourceRead = orientationSourceBudget(db, check);
  const result: OrientationCandidate[] = [];
  for (const page of groups) {
    check();
    const active = new Map<string, { docs: string[]; at: number }>();
    for (const { ref, docs, all } of page.candidates) {
      if (
        all.some((id) => {
          const row = rows.get(id);
          return !row || isBrainExcludedSource(w.excludedSources, row.source);
        })
      )
        continue;
      const at = Math.max(...docs.map((id) => Date.parse(rows.get(id)?.created ?? "")));
      if (Number.isFinite(at) && at <= w.now && at >= w.weekStart) active.set(ref, { docs, at });
    }
    if (!active.size) continue;
    const support = readQualifiedKnowledgeSupport(db, page.id, {
      now: w.now,
      allowSourceRead,
      capturedRefs: [...active.keys()],
    });
    check();
    for (const entry of support.verifiedSupport) {
      const item = active.get(entry.ref);
      const observation = orientationObservation(entry);
      if (!item || !observation) continue;
      result.push({
        kind: "update",
        at: item.at,
        text: observation.text,
        refs: ["wiki:" + page.id, ...item.docs.map((doc) => "source:" + doc)],
        status: ["recorded", observation.topic, observation.attribution]
          .filter(Boolean)
          .join(" · "),
        priority: 70,
        subject: entry.ref,
      });
    }
  }
  return result;
}
