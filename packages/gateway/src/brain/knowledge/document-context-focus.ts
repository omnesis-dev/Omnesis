// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isRoutingReference, routingReferences, routingTerms } from "./cue-index.js";
import { claimWindow, scopedClaimWindow } from "./evidence-chronology.js";
import type Database from "better-sqlite3";

export const MAX_KNOWLEDGE_FOCUS_CHARS = 640;
export const CLAIM_EXCERPT_CHARS = 500;
export const PROVENANCE_CHARS = 4000;

interface Candidate {
  id: string;
  parentId: string | null;
  excerpt: string;
  validFrom: number | null;
  validUntil: number | null;
  disputed: number;
  rows: number;
}

const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Score only the bounded text of a page that has already passed its read
 * fence. A rare matching word should beat several generic ones. Scope and
 * disputes break ties. An explicit date prioritizes applicable groups before
 * text overlap. A match is a lead and never confers verification. */
export function focusClaimGroups(
  db: Database.Database,
  nodeId: string,
  question: string | undefined,
  at: number,
  limit: number,
  historical = question === undefined,
  minimumOverlap = 1,
  check?: () => void,
) {
  const dateOnly = question === undefined;
  const maxClaims = dateOnly ? limit : 8;
  const query = question?.slice(0, MAX_KNOWLEDGE_FOCUS_CHARS) ?? "";
  const tokens = routingTerms(query);
  const codes = new Set(tokens.filter(isRoutingReference));
  const terms = new Set(tokens.filter((term) => !codes.has(term)).map(fold));
  // A year or acronym is useful within a single page even when too ambiguous
  // for cross-page routing.
  for (const token of query.match(
    /(?<![\p{L}\p{N}#/_‐-])(?:[A-Z]{2,3}|\d{1,4})(?![\p{L}\p{N}/_‐-])/gu,
  ) ?? [])
    terms.add(token.toLowerCase());
  const words = [...terms]
    .slice(0, 24)
    .map((term) =>
      /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Thai}]/u.test(term)
        ? term
        : ` ${term} `,
    );
  // One node, bounded by the parser's 1,024 claims and 64 references each.
  // Count before fetching pointers so the cutoff never splits a joint proof.
  const claims = db
    .prepare<[string], Candidate>(
      `SELECT c.id, c.parent_id AS parentId, substr(c.text,1,${CLAIM_EXCERPT_CHARS}) AS excerpt,
       c.valid_from AS validFrom, c.valid_until AS validUntil,
       (c.epistemic_status='disputed' OR max(coalesce(d.relation='contradicts',0))) AS disputed,
       count(*) AS rows
     FROM knowledge_claims c LEFT JOIN knowledge_dependencies d
       ON c.node_id=d.node_id AND c.id=d.claim_id
     WHERE c.node_id=? GROUP BY c.id ORDER BY c.id LIMIT 1024`,
    )
    .all(nodeId);
  const frequency = new Map<string, number>();
  const byId = new Map(claims.map((claim) => [claim.id, claim]));
  const scopeAt = (claim: Candidate) => {
    const window = historical
      ? scopedClaimWindow(claim, at, byId, maxClaims)
      : claimWindow(claim, at);
    return window === "active" ? 2 : window === "undated" ? 1 : 0;
  };
  const ranked = claims
    .flatMap((claim) => {
      check?.();
      // A date-only read has no lexical signal. Only active intervals can
      // seed a group. Enclosing qualifications still travel with it.
      if (dateOnly) return scopeAt(claim) === 2 ? [{ claim, exact: [], shared: [], scope: 2 }] : [];
      const refs =
        codes.size && /\p{N}/u.test(claim.excerpt) ? routingReferences(claim.excerpt) : undefined;
      const exact = refs ? [...refs.keys()].filter((key) => codes.has(key)) : [];
      if (refs?.size && !exact.length) return [];
      const text = ` ${fold(claim.excerpt).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
      const shared = words.filter((term) => text.includes(term));
      if (!exact.length && shared.length < minimumOverlap) return [];
      for (const word of shared) frequency.set(word, (frequency.get(word) ?? 0) + 1);
      return [{ claim, exact, shared, scope: scopeAt(claim) }];
    })
    .map(({ claim, exact, shared, scope }) => ({
      claim,
      exact,
      scope,
      score: shared.reduce(
        (score, term) => score + Math.log1p(claims.length / frequency.get(term)!),
        0,
      ),
    }))
    .sort(
      (a, b) =>
        (historical ? b.scope - a.scope : 0) ||
        b.exact.length - a.exact.length ||
        b.score - a.score ||
        b.scope - a.scope ||
        b.claim.disputed - a.claim.disputed,
    );

  // A question keeps its eight-claim focus. A date alone can use the whole
  // ordinary row and excerpt budget, reserving enclosing claims as a unit.
  const selected = new Set<string>();
  let remaining = limit;
  let characters = PROVENANCE_CHARS;
  const include = (claim: Candidate) => {
    check?.();
    const group = new Map<string, Candidate>();
    let current: Candidate | undefined = claim;
    let cost = 0;
    let excerpts = 0;
    while (current && !selected.has(current.id) && !group.has(current.id)) {
      group.set(current.id, current);
      cost += current.rows;
      excerpts += current.excerpt.length;
      if (!current.parentId) break;
      current = byId.get(current.parentId);
    }
    if (
      !current ||
      (current.parentId && group.has(current.parentId)) ||
      selected.size + group.size > maxClaims ||
      (dateOnly && excerpts > characters) ||
      cost > remaining
    )
      return false;
    for (const id of group.keys()) selected.add(id);
    remaining -= cost;
    characters -= excerpts;
    return true;
  };
  // Compare separate references before spending the budget on repeated
  // mentions of just one. Oversized groups don't count as coverage.
  const missing = new Set(codes);
  for (const { claim, exact } of ranked) {
    if (!missing.size || selected.size >= maxClaims || !remaining) break;
    if (exact.some((key) => missing.has(key)) && include(claim))
      for (const key of exact) missing.delete(key);
  }
  for (const { claim } of ranked) {
    if (selected.size >= maxClaims || !remaining) break;
    if (!selected.has(claim.id)) include(claim);
  }
  return {
    ids: [...selected],
    truncated: selected.size < claims.length,
    missingReference: missing.size > 0,
    omittedMatch: ranked.some(({ claim }) => !selected.has(claim.id)),
  };
}
