// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readCaptionVisibility } from "../../data/document-captions.js";
import { isRoutingReference, routingReferences, routingTerms } from "./cue-index.js";
import { claimWindow, scopedClaimWindow } from "./evidence-chronology.js";
import { placementOnlySql } from "./nested-claims.js";
import type { KnowledgeProvenance } from "./document-context.js";
import type Database from "better-sqlite3";

export const MAX_KNOWLEDGE_FOCUS_CHARS = 640;
export const CLAIM_EXCERPT_CHARS = 500;
export const PROVENANCE_CHARS = 4000;
const FOCUS_LIMIT = 8;

/** A link identifies a premise even when the question and that statement
 * share no words. Walk only its enclosing claims, in this same page. A cycle,
 * missing parent or oversized group cannot supply a partial reading. */
export function linkedClaimGroup(db: Database.Database, nodeId: string, claimId: string) {
  const read = db.prepare<
    [string, string],
    { parent_id: string | null; meaning_revision: number; placement: number }
  >(
    `SELECT parent_id,meaning_revision,${placementOnlySql} AS placement FROM knowledge_claims c WHERE node_id=? AND id=?`,
  );
  const first = read.get(nodeId, claimId);
  // The parent's excerpt contains its children. When those children
  // carry additional qualifications it cannot stand in for them. The
  // reverse direction still needs the enclosing conditions for a leaf.
  if (!first || first.placement) return;
  const ids = [claimId];
  let parent = first.parent_id;
  while (parent !== null) {
    if (ids.length === FOCUS_LIMIT) return;
    const enclosing = read.get(nodeId, parent);
    if (!enclosing) return;
    ids.push(parent);
    parent = enclosing.parent_id;
  }
  const truncated = !!db
    .prepare("SELECT 1 FROM knowledge_claims WHERE node_id=? LIMIT 1 OFFSET ?")
    .get(nodeId, ids.length);
  return {
    ids,
    truncated,
    missingReference: false,
    omittedMatch: false,
    linkedClaim: { claimId, currentVersion: first.meaning_revision },
  };
}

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

function questionTerms(query: string) {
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
  return { codes, words };
}

function hits(input: string, words: string[]) {
  const text = ` ${fold(input).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return words.filter((term) => text.includes(term));
}

/** Preserve the original three's coverage and break ties by input order.
 * With at most eight pointers, at most 56 triples compete. */
function coverQuestion(ids: string[], matches: ReadonlyMap<string, ReadonlySet<string>>) {
  const terms = (group: string[]) => new Set(group.flatMap((id) => [...matches.get(id)!]));
  let best = ids.slice(0, 3);
  const needed = terms(best);
  let covered = needed.size;
  for (let i = 0; i < ids.length - 2; i++) {
    for (let j = i + 1; j < ids.length - 1; j++) {
      for (let k = j + 1; k < ids.length; k++) {
        const group = [ids[i]!, ids[j]!, ids[k]!];
        const found = terms(group);
        if (found.size <= covered || !needed.isSubsetOf(found)) continue;
        covered = found.size;
        best = group;
      }
    }
  }
  return best;
}

function independentOriginals(page: KnowledgeProvenance, focus: KnowledgeProvenance) {
  const pairs = new Map(page.items.map((item) => [item.claimId, item.documentId]));
  if (
    page.truncated ||
    page.claims.length !== page.items.length ||
    pairs.size !== page.items.length ||
    new Set(pairs.values()).size !== pairs.size ||
    focus.claims.length !== focus.items.length ||
    new Set(focus.claims.map((c) => c.id)).size !== focus.claims.length ||
    focus.claims.some(
      (claim, index) =>
        focus.items[index]!.claimId !== claim.id ||
        pairs.get(claim.id) !== focus.items[index]!.documentId,
    )
  )
    return false;
  return page.claims.every((claim, index) => {
    const item = page.items[index]!;
    return (
      item.claimId === claim.id &&
      !item.stale &&
      item.relation === "supports" &&
      item.ref === `source:${item.documentId}` &&
      !claim.parentId &&
      !claim.incomplete &&
      !claim.truncated &&
      claim.validFrom === null &&
      claim.validUntil === null &&
      claim.verification === "verified" &&
      claim.verificationScope === "page_context" &&
      claim.epistemicStatus === "asserted" &&
      claim.modality === "observation" &&
      claim.attribution === null
    );
  });
}

/** Only literal overlap survives the ordinary proof read. An original can
 * suggest a place to look, never change which assertions qualify. */
export function originalCues(
  db: Database.Database,
  question: string,
  pointers: ReadonlyMap<string, { title: string | null }>,
) {
  const { words, codes } = questionTerms(question.slice(0, MAX_KNOWLEDGE_FOCUS_CHARS));
  if (codes.size || !words.length) return;
  const bodies = new Map<string, string[]>();
  return {
    observe(id: string, body: string) {
      if (words.length < 2) return;
      const pointer = pointers.get(id);
      if (!pointer || (pointer.title?.length ?? 0) >= 300 || bodies.size >= 32 || bodies.has(id))
        return;
      if (typeof body === "string" && body.length + (pointer.title?.length ?? 0) <= 512) {
        const found = hits(body, words);
        if (found.length) bodies.set(id, found);
      }
    },
    order(
      page: KnowledgeProvenance,
      focus: KnowledgeProvenance,
      qualified: (id: string) => boolean,
    ) {
      if (!independentOriginals(page, focus)) return;
      // A single word can use compact delivery without changing the order.
      if (words.length < 2) return { ordinary: undefined };
      // A device description in stored text may have been replaced in
      // the visible original. Check only qualifying bodies that matched.
      const matchesBody = page.items.filter(
        (item) => bodies.has(item.documentId) && qualified(item.claimId),
      );
      if (matchesBody.length) {
        for (const id of readCaptionVisibility(
          db,
          matchesBody.map((item) => item.documentId),
        ).keys())
          bodies.delete(id);
      }
      const frequency = new Map<string, number>();
      const entries = [];
      for (const [index, claim] of page.claims.entries()) {
        const item = page.items[index]!;
        // The title preview may end in the middle of a word at its cap.
        const title = item.title && item.title.length < 300 ? item.title : "";
        const summary = new Set(hits(claim.excerpt, words));
        const source = new Set([
          ...hits(title, words),
          ...(qualified(claim.id) ? (bodies.get(item.documentId) ?? []) : []),
        ]);
        const shared = new Set([...summary, ...source]);
        for (const term of shared) frequency.set(term, (frequency.get(term) ?? 0) + 1);
        entries.push({ claim, item, summary, source, shared });
      }
      if (!entries.some((e) => e.source.size > 0)) return { ordinary: undefined };
      const scores = new Map<string, number>();
      for (const { claim, summary, source, shared } of entries) {
        let score = 0;
        for (const term of shared) {
          const weight = Math.log1p(entries.length / frequency.get(term)!);
          score += summary.has(term) && source.has(term) ? 1.2 * weight : weight;
        }
        scores.set(claim.id, score);
      }
      const compare = (a: string, b: string) => scores.get(b)! - scores.get(a)!;
      const selected = new Set(focus.claims.map((claim) => claim.id));
      // Require two terms unique to this original before suggesting an
      // additional lead. It never enters the set of qualified assertions.
      let ordinary: KnowledgeProvenance | undefined;
      if (selected.size < FOCUS_LIMIT) {
        const extra = entries
          .filter(
            ({ claim, source }) =>
              !selected.has(claim.id) &&
              qualified(claim.id) &&
              [...source].filter((term) => frequency.get(term) === 1).length >= 2,
          )
          .sort((a, b) => compare(a.claim.id, b.claim.id))[0];
        if (extra) {
          ordinary = { ...focus, claims: focus.claims.slice(), items: focus.items.slice() };
          focus.claims.push({ ...extra.claim, verification: "unverified" });
          focus.items.push(extra.item);
        }
      }
      const matches = new Map(entries.map((e) => [e.claim.id, e.shared]));
      // If a cap displaces the extra pointer, rank the surviving
      // evidence exactly as it would have been ranked on its own.
      function order(view: KnowledgeProvenance) {
        const best = coverQuestion(
          view.claims.map((c) => c.id),
          matches,
        ).sort(compare);
        const rank = (id: string) => (best.includes(id) ? best.indexOf(id) : best.length);
        view.claims.sort((a, b) => rank(a.id) - rank(b.id));
        view.items.sort((a, b) => rank(a.claimId) - rank(b.claimId));
      }
      order(focus);
      if (ordinary) order(ordinary);
      return { ordinary };
    },
  };
}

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
  const maxClaims = dateOnly ? limit : FOCUS_LIMIT;
  const { words, codes } = questionTerms(question?.slice(0, MAX_KNOWLEDGE_FOCUS_CHARS) ?? "");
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
      const shared = hits(claim.excerpt, words);
      if (!exact.length && shared.length < minimumOverlap) return [];
      for (const word of shared) frequency.set(word, (frequency.get(word) ?? 0) + 1);
      return [{ claim, exact, shared, scope: scopeAt(claim) }];
    })
    .map(({ claim, exact, shared, scope }) => ({
      claim,
      exact,
      scope,
      shared,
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
    multiple: ranked
      .filter(({ claim, shared }) => selected.has(claim.id) && shared.length >= 2)
      .map(({ claim }) => claim.id),
    truncated: selected.size < claims.length,
    missingReference: missing.size > 0,
    omittedMatch: ranked.some(({ claim }) => !selected.has(claim.id)),
  };
}
