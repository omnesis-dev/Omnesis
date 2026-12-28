// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isBrainExcludedSource } from "../source-exclusion.js";
import { routingTerms } from "./cue-index.js";
import { ownerRouteLookup } from "./page-directory.js";
import { orientationPages } from "./orientation-pages.js";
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
export function wikiCandidates(
  db: Database.Database,
  w: OrientationWindow,
  check: () => void,
  canOpen = ownerRouteLookup(db).canOpen,
) {
  if (isBrainExcludedSource(w.excludedSources, KNOWLEDGE_SOURCE_ID)) return [];
  const pages = orientationPages(db, w, check);
  if (!pages.length) return [];
  type Claim = { id: string; logic: string; text: string };
  // A parent's text includes every child, whose qualifications and proof
  // are separate. Exclude parents before the shortlist. The independent
  // subquery collects parent IDs once per page, not once per claim.
  const eligible = `SELECT id,support_logic logic,text FROM knowledge_claims
      WHERE node_id=? AND parent_id IS NULL
        AND id NOT IN (SELECT parent_id FROM knowledge_claims WHERE node_id=? AND parent_id IS NOT NULL)
        AND verification='verified' AND verifier=?
        AND modality='observation' AND epistemic_status='asserted' AND length(text)<=180
        AND (valid_from IS NULL OR valid_from<=?) AND (valid_until IS NULL OR valid_until>?)`;
  const claims = db.prepare<[string, string, string, number, number, number], Claim>(
    eligible + " ORDER BY id LIMIT ?",
  );
  const targeted = db.prepare<[string, string, string, number, number, string], Claim>(
    eligible + " AND id IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 4",
  );
  const terms = new Set(routingTerms(w.query.slice(0, 1024)));
  const matches = (row: Claim) => routingTerms(row.text).filter((t) => terms.has(t)).length;
  function shortlist({ id, cued, hints }: (typeof pages)[number]) {
    const params = [id, id, CONTEXTUAL_VERIFIER, w.now, w.now] as const;
    const likely = hints.size ? targeted.all(...params, JSON.stringify([...hints])) : [];
    const pool = claims.all(...params, cued ? 48 : 8);
    if (cued && pool.length > 8) {
      const overlap = new Map(pool.map((c) => [c.id, matches(c)]));
      pool.sort((a, b) => overlap.get(b.id)! - overlap.get(a.id)!);
    }
    const rows = cued ? [...pool.slice(0, 4), ...likely, ...pool] : [...likely, ...pool];
    return [...new Map(rows.map((c) => [c.id, c])).values()].slice(0, 8);
  }
  const dependencies = db.prepare<
    [string, string],
    { id: string; kind: string; relation: string }
  >(`
    SELECT target_id id,target_kind kind,relation FROM knowledge_dependencies WHERE node_id=? AND claim_id=?
    ORDER BY ref LIMIT 5`);
  const groups = pages.map((page) => {
    check();
    // Hidden pages cannot spend the shared proof budget ahead of visible ones.
    if (!canOpen("wiki:" + page.id)) return { id: page.id, candidates: [] };
    const candidates = shortlist(page).flatMap((claim) => {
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
      const { validFrom, validUntil } = observation;
      if (
        [validFrom, validUntil].some(
          (at) => at !== undefined && !Number.isFinite(new Date(at).getTime()),
        )
      )
        continue;
      result.push({
        kind: "update",
        at: item.at,
        text: observation.text,
        refs: ["wiki:" + page.id, ...item.docs.map((doc) => "source:" + doc)],
        status: [
          "recorded",
          observation.topic,
          observation.attribution,
          validFrom === undefined ? null : `valid from ${new Date(validFrom).toISOString()}`,
          validUntil === undefined ? null : `valid before ${new Date(validUntil).toISOString()}`,
        ]
          .filter(Boolean)
          .join(" · "),
        priority: 70,
        subject: entry.ref,
      });
    }
  }
  return result;
}
