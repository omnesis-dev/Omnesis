// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isRoutingReference, routingReferences, routingTerms } from "./cue-index.js";
import { claimWindow } from "./evidence-chronology.js";
import type Database from "better-sqlite3";

export const MAX_KNOWLEDGE_FOCUS_CHARS = 640;

interface Candidate {
  id: string;
  parent: string | null;
  excerpt: string;
  validFrom: number | null;
  validUntil: number | null;
  disputed: number;
  rows: number;
}

const fold = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

/** Score only the bounded text of a page that has already passed its read
 * fence. A rare matching word should beat several generic ones. Scope and
 * disputes break ties. A match is a lead and never confers verification. */
export function focusClaimGroups(
  db: Database.Database,
  nodeId: string,
  question: string,
  at: number,
  limit: number,
) {
  const query = question.slice(0, MAX_KNOWLEDGE_FOCUS_CHARS);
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
      `SELECT c.id, c.parent_id AS parent, substr(c.text,1,500) AS excerpt,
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
  const ranked = claims
    .flatMap((claim) => {
      const refs =
        codes.size && /\p{N}/u.test(claim.excerpt) ? routingReferences(claim.excerpt) : undefined;
      const exact = refs ? [...refs.keys()].filter((key) => codes.has(key)) : [];
      if (refs?.size && !exact.length) return [];
      const text = ` ${fold(claim.excerpt).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
      const shared = words.filter((term) => text.includes(term));
      if (!exact.length && !shared.length) return [];
      for (const word of shared) frequency.set(word, (frequency.get(word) ?? 0) + 1);
      const window = claimWindow(claim, at);
      return [
        { claim, exact, shared, scope: window === "active" ? 2 : window === "undated" ? 1 : 0 },
      ];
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
        b.exact.length - a.exact.length ||
        b.score - a.score ||
        b.scope - a.scope ||
        b.claim.disputed - a.claim.disputed,
    );

  // Reserve room for enclosing qualifications as a unit. Eight excerpts of
  // at most 500 characters fit the ordinary 4,000 character provenance budget.
  const selected = new Set<string>();
  let remaining = limit;
  const include = (claim: Candidate) => {
    const group = new Map<string, Candidate>();
    let current: Candidate | undefined = claim;
    let cost = 0;
    while (current && !selected.has(current.id) && !group.has(current.id)) {
      group.set(current.id, current);
      cost += current.rows;
      if (!current.parent) break;
      current = byId.get(current.parent);
    }
    if (
      !current ||
      (current.parent && group.has(current.parent)) ||
      selected.size + group.size > 8 ||
      cost > remaining
    )
      return false;
    for (const id of group.keys()) selected.add(id);
    remaining -= cost;
    return true;
  };
  // Compare separate references before spending the budget on repeated
  // mentions of just one. Oversized groups don't count as coverage.
  const missing = new Set(codes);
  for (const { claim, exact } of ranked) {
    if (!missing.size || !exact.length || selected.size >= 8 || !remaining) break;
    if (exact.some((key) => missing.has(key)) && include(claim))
      for (const key of exact) missing.delete(key);
  }
  for (const { claim } of ranked) {
    if (selected.size >= 8 || !remaining) break;
    if (!selected.has(claim.id)) include(claim);
  }
  return {
    ids: [...selected],
    truncated: selected.size < claims.length,
    missingReference: missing.size > 0,
    omittedMatch: ranked.some(({ claim }) => !selected.has(claim.id)),
  };
}
