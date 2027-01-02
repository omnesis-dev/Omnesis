// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isBrainExcludedSource } from "../source-exclusion.js";
import { cuePrefix, isRoutingReference } from "./routing-terms.js";
import { common, descriptiveConnection, words } from "./orientation-openings.js";
import { ownerRouteLookup } from "./page-directory.js";
import { orientationPages } from "./orientation-pages.js";
import { updatePriority, type DisplayedOverview } from "./orientation-updates.js";
import { proofPolicyCurrentSql } from "./proof-policy.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { liveOriginals } from "./related-originals.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { orientationObservation, orientationSourceBudget } from "./orientation-claims.js";
import type { KnowledgeProofInputs } from "./reference-reader.js";
import type { OrientationCandidate, OrientationWindow, UpdateRoom } from "./orientation-types.js";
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
  calendar: readonly OrientationCandidate[] = [],
  inputs?: KnowledgeProofInputs,
  overview?: DisplayedOverview,
) {
  const current: OrientationCandidate[] = [];
  if (isBrainExcludedSource(w.excludedSources, KNOWLEDGE_SOURCE_ID)) return { current };
  const pages = orientationPages(db, w, check);
  if (!pages.length) return { current };
  type Claim = { id: string; logic: string; text: string };
  // A parent's text includes every child, whose qualifications and proof
  // are separate. Exclude parents before the shortlist. The independent
  // subquery collects parent IDs once per page, not once per claim.
  const eligible = `SELECT id,support_logic logic,text FROM knowledge_claims c
      WHERE node_id=? AND parent_id IS NULL
        AND id NOT IN (SELECT parent_id FROM knowledge_claims WHERE node_id=? AND parent_id IS NOT NULL)
        AND verification='verified' AND ${proofPolicyCurrentSql("contextual")}
        AND modality='observation' AND epistemic_status='asserted'
        AND (valid_from IS NULL OR valid_from<=?) AND (valid_until IS NULL OR valid_until>?)`;
  const short = eligible + " AND length(text)<=180";
  const extended = db.prepare<[string, string, number, number, number], Claim>(
    eligible + " AND length(text) BETWEEN 181 AND 360 ORDER BY id LIMIT ?",
  );
  const claims = db.prepare<[string, string, number, number, number], Claim>(
    short + " ORDER BY id LIMIT ?",
  );
  const targeted = db.prepare<[string, string, number, number, string], Claim>(
    eligible +
      " AND length(text)<=360 AND id IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 4",
  );
  const terms = words(cuePrefix(w.query, 1024));
  const references = new Set([...terms].filter(isRoutingReference));
  const matches = (text: string) => {
    if (!terms.size) return 0;
    const tokens = words(text);
    // A shared identifier outranks any number of ordinary matches.
    // This only orders the small pool before the usual support checks.
    return common(terms, tokens) + terms.size * common(references, tokens);
  };
  function shortlist({ id, cued, hints }: (typeof pages)[number]) {
    const params = [id, id, w.now, w.now] as const;
    const linked = hints.size ? targeted.all(...params, JSON.stringify([...hints])) : [];
    const likely = linked.filter((c) => c.text.length <= 180);
    const pool = claims.all(...params, cued ? 48 : 8);
    if (cued && pool.length > 8) {
      const overlap = new Map(pool.map((c) => [c.id, matches(c.text)]));
      pool.sort((a, b) => overlap.get(b.id)! - overlap.get(a.id)!);
    }
    const rows = cued ? [...pool.slice(0, 4), ...likely, ...pool] : [...likely, ...pool];
    const selected = [...new Map(rows.map((c) => [c.id, c])).values()].slice(0, 8);
    // Keep all short candidates first, including old facts useful for context.
    // Only borrow unfilled places within the same eight claims per page.
    const limit = Math.min(4, 8 - selected.length);
    if (!limit) return selected;
    const extra = linked.filter((c) => c.text.length > 180);
    if (extra.length < limit) extra.push(...extended.all(...params, limit));
    return [...new Map([...selected, ...extra].map((c) => [c.id, c])).values()].slice(
      0,
      selected.length + limit,
    );
  }
  const dependencies = db.prepare<
    [string, string],
    { id: string; kind: string; relation: string; ref: string }
  >(`
    SELECT target_id id,target_kind kind,relation,ref FROM knowledge_dependencies WHERE node_id=? AND claim_id=?
    ORDER BY ref LIMIT 5`);
  const groups = pages.map((page) => {
    check();
    // Hidden pages cannot spend the shared proof budget ahead of visible ones.
    if (!canOpen("wiki:" + page.id)) return { id: page.id, candidates: [], cued: false };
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
          // Match only for shortlisting. The verified view still supplies
          // the actual passage, its date and any validity conditions.
          text: claim.text,
          // Selectors and contextual references must not turn into authority
          // to open the surrounding text as part of this group.
          joint:
            !!w.proposeExcerpts &&
            claim.logic === "all" &&
            docs.length >= 2 &&
            docs.length <= 3 &&
            docs.length === deps.length &&
            deps.every((d) => d.ref === "source:" + d.id),
          all: deps.map((d) => d.id),
        },
      ];
    });
    return { id: page.id, candidates, cued: page.cued };
  });
  const rows = liveOriginals(
    db,
    groups.flatMap((page) => page.candidates.flatMap((item) => item.all)),
  );
  const allowSourceRead = orientationSourceBudget(db, check, w.excludedSources);
  type Witnesses = Map<string, { docs: string[]; at: number; joint?: boolean }>;
  const spare: { id: string; ref: string; docs: string[]; at: number; text: string }[] = [];
  const background: { id: string; prior: Witnesses }[] = [];
  const indirect: typeof background = [];
  // A current notice can supply a place or name absent from the question.
  // Consider only a few matching bookings and verified same-page updates.
  const historyLimit = 4;
  let bookings: OrientationCandidate[] | undefined;
  for (const page of groups) {
    check();
    const active: Witnesses = new Map();
    const possible = [];
    for (const { ref, docs, all, text, joint } of page.candidates) {
      if (
        all.some((id) => {
          const row = rows.get(id);
          return !row || isBrainExcludedSource(w.excludedSources, row.source);
        })
      )
        continue;
      const at = Math.max(...docs.map((id) => Date.parse(rows.get(id)?.created ?? "")));
      if (!Number.isFinite(at) || at > w.now) continue;
      if (text.length > 180) {
        if (text.length <= 360 && at >= w.weekStart)
          spare.push({ id: page.id, ref, docs, at, text });
        continue;
      }
      if (at >= w.weekStart) active.set(ref, { docs, at, joint });
      else if (terms.size >= 3 && docs.length === 1) possible.push({ ref, docs, at, text });
    }
    const before = current.length;
    if (active.size) append(current, page.id, active, "update");
    if (!possible.length || background.length >= historyLimit) continue;
    const relevantPage = page.cued || current.length > before;
    if (!relevantPage && !calendar.length) continue;
    bookings ??= calendar
      .filter((entry) => entry.kind === "scheduled")
      .map((entry) => ({ entry, hits: common(terms, words(entry.text)) }))
      .filter(({ hits }) => hits >= 2)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 4)
      .map(({ entry }) => entry);
    const updates = current
      .slice(before)
      .filter((entry) => entry.refs.length === 2 && common(terms, words(entry.text)) >= 2);
    const anchors = [...bookings, ...updates];
    const prior: Witnesses = new Map();
    const linked: Witnesses = new Map();
    for (const { ref, docs, at, text } of possible) {
      const direct = common(terms, words(text)) > 0;
      if (!direct && background.length + indirect.length >= historyLimit) continue;
      if (
        (direct && relevantPage) ||
        anchors.some(
          (entry) =>
            !entry.refs.includes("source:" + docs[0]) &&
            descriptiveConnection(text, entry.text, terms),
        )
      )
        (direct ? prior : linked).set(ref, { docs, at });
    }
    if (prior.size) background.push({ id: page.id, prior });
    if (linked.size) indirect.push({ id: page.id, prior: linked });
  }
  // Do not spend the budget for current claims on older context. A small
  // second pass can explain how an unfamiliar project connects to an
  // activity in the question. Never relabel it as news from this week.
  // Direct hits spend the four proof lookups first, even within one page.
  // Read this part only if a current highlight and a spare slot survive
  // ranking. The caller still owns the same synchronous read snapshot.
  return {
    current,
    // Verify only after ranking short updates, originals and Earlier. Use
    // the same snapshot and whatever remains of its proof budget.
    spareUpdates: spare.length || current.length ? spareUpdates : undefined,
    earlier() {
      const facts: OrientationCandidate[] = [];
      for (const { id, prior } of [...background, ...indirect].slice(0, historyLimit)) {
        check();
        append(facts, id, prior, "fact");
      }
      return facts;
    },
  };

  function spareUpdates(fits: UpdateRoom, wide: readonly OrientationCandidate[] = []) {
    if (!spare.length && !wide.length) return [];
    const priority = updatePriority(db, w.query, terms, overview);
    const eligible = spare
      .filter(({ id, docs, at }) => fits(at, links(id, docs)))
      .map((c) => ({ ...c, priority: priority(c.id, c.text) }))
      .filter((c) => c.priority)
      .sort((a, b) => b.priority - a.priority || b.at - a.at);
    const updates: OrientationCandidate[] = [...wide];
    for (const { id, ref, docs, at } of eligible.slice(0, 4)) {
      check();
      append(updates, id, new Map([[ref, { docs, at }]]), "update");
    }
    return updates
      .map((item) => ({
        ...item,
        priority: priority(item.refs[0]!.slice("wiki:".length), item.text),
      }))
      .filter((i) => i.priority);
  }

  function links(id: string, docs: string[]) {
    return ["wiki:" + id, ...docs.map((doc) => "source:" + doc)];
  }

  function append(
    result: OrientationCandidate[],
    pageId: string,
    active: Witnesses,
    kind: "update" | "fact",
  ) {
    const support = readQualifiedKnowledgeSupport(db, pageId, {
      now: w.now,
      allowSourceRead,
      capturedRefs: [...active.keys()],
      inputs,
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
        kind,
        at: item.at,
        text: observation.text,
        refs: links(pageId, item.docs),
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
        ...(item.joint ? { joint: true as const } : {}),
        ...(validUntil === undefined ? {} : { validUntil }),
      });
    }
  }
}
