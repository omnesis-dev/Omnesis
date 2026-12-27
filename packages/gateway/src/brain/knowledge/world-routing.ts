// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expandOneHop } from "../../domain/DocumentGraphService.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { cueKey, cueTerms } from "./cue-index.js";
import { isKnowledgeNodeReadable } from "./storage-fence.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import type { KnowledgeNodeKind } from "./types.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
export interface RoutingInput {
  id: string;
  revision: string;
  excluded: readonly string[];
  tasks: boolean;
}

export interface ReconciliationMatch {
  nodeId: string;
  claimId: string;
  revision: number;
  kind: KnowledgeNodeKind;
  reason: "linked_evidence" | "open_question" | "subject_update" | "possible_reply";
}

interface ClaimRow {
  id: string;
  text: string;
  modality: string;
  epistemic_status: string;
  valid_from: number | null;
  valid_until: number | null;
}

const referenceCode = (term: string) => term.length >= 5 && /\d/.test(term) && /\p{L}/u.test(term);
const signals =
  /\b(?:await(?:ing|s)?|pending|expected|unconfirmed|scheduled|proposed|planned|unknown|unresolved|unclear|not yet|no evidence|does not establish|remain[s]? open|en attente|à confirmer)\b/iu;
// A state-bearing reply is worth inspecting even when the sender
// drops the ticket number. A shared subject alone is not enough.
const response =
  /\b(?:i|we|our|us|you|your|remain[s]?|still|now|waiting|signed|approved|confirmed|accepted|agreed|permission|decision|receipt|resolved|pending|outstanding|updated|revised|replacement|instead|cancelled|no longer|yet|désormais|nous|vous|toujours|attente)\b/iu;
const transition =
  /\b(?:approved|confirmed|accepted|declined|rejected|completed|cancelled|canceled|postponed|rescheduled|moved|corrected|replaced|reversed|submitted|resolved|final|closed|paid|refunded|shipped|delivered|annulé|confirmé|terminé|reporté)\b/iu;
const structural = new Set(["part-of-thread", "replies-to", "contains"]);
const shared = (a: string[], b: Set<string>) => a.filter((term) => b.has(term));
const periods = (text: string) => new Set(text.match(/\b(?:19|20)\d{2}\b/g) ?? []);

/** Candidate generation only. A match can require review but never grants
 * evidence authority, rewrites a claim, or resolves a user-owned task. */
export function matchWorldChanges(db: Db, input: RoutingInput): ReconciliationMatch[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_cues'").get())
    return [];
  return db.transaction(() => {
    const source = db
      .prepare<
        [string, string],
        { title: string; body: string; sourceId: string; at: string | null }
      >(
        `SELECT title,substr(content,1,4096) body,source_id sourceId,source_created_at at FROM documents d WHERE id=? AND ${knowledgeSourceRevisionSql()}=?`,
      )
      .get(input.id, input.revision);
    if (
      !source ||
      isBrainExcludedSource(input.excluded, source.sourceId) ||
      !isKnowledgeEvidenceReadable(db, input.id)
    )
      return [];
    const neighbors = expandOneHop(db, input.id, {
      fanout: 12,
      policy: {
        linkTypes: structural,
        excludes: (id) => isBrainExcludedSource(input.excluded, id),
      },
    }).neighbors;
    const linked = new Map<string, Set<string>>();
    const refs = db.prepare<
      [string],
      { node_id: string; claim_id: string }
    >(`SELECT node_id,claim_id FROM knowledge_dependencies
      WHERE target_kind='source' AND target_id=? AND relation='supports' LIMIT 24`);
    for (const neighbor of neighbors) {
      if (
        !structural.has(neighbor.edgeType) ||
        !isKnowledgeEvidenceReadable(db, neighbor.documentId)
      )
        continue;
      for (const ref of refs.all(neighbor.documentId)) {
        const ids = linked.get(ref.node_id) ?? new Set<string>();
        ids.add(ref.claim_id);
        linked.set(ref.node_id, ids);
      }
    }
    const title = cueTerms(source.title);
    const body = cueTerms(source.body);
    const terms = new Set([...title, ...body]);
    const termsInTitle = new Set(title);
    const suppliedCode = [...terms].some(referenceCode);
    const termLookup = db.prepare<[string], { node_id: string }>(
      "SELECT node_id FROM knowledge_cues WHERE term=? LIMIT 33",
    );
    const votes = new Map<string, number>();
    for (const term of terms) {
      const hits = termLookup.all(cueKey(term));
      // Common terms must not turn a newsletter into an all-library review.
      if (hits.length > 32) continue;
      const weight = referenceCode(term) && hits.length === 1 ? 4 : termsInTitle.has(term) ? 2 : 1;
      for (const { node_id: id } of hits) votes.set(id, (votes.get(id) ?? 0) + weight);
    }
    const lexical = [...votes]
      .filter(([, n]) => n >= 3)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 16)
      .map(([id]) => id);
    const candidates = new Set([...Array.from(linked.keys()).slice(0, 16), ...lexical]);
    const matches: Array<{ score: number; match: ReconciliationMatch }> = [];
    const node = db.prepare<
      [string],
      { kind: KnowledgeNodeKind; title: string; revision: number; ownerId: string | null }
    >(`SELECT kind,title,revision,owner_id AS ownerId FROM knowledge_nodes WHERE id=? AND kind!='root'
      AND COALESCE(json_extract(fields_json,'$.withdrawn'),0)!=1`);
    const claims = db.prepare<
      [string],
      ClaimRow
    >(`SELECT id,substr(text,1,768) text,modality,epistemic_status,valid_from,valid_until
      FROM knowledge_claims WHERE node_id=? ORDER BY (modality='question' OR epistemic_status!='asserted') DESC,span_start LIMIT 64`);
    const support = db.prepare<
      [string, string],
      { target_id: string; source_id: string | null }
    >(`SELECT k.target_id,d.source_id FROM knowledge_dependencies k LEFT JOIN documents d ON d.id=k.target_id
      WHERE k.node_id=? AND k.claim_id=? AND k.target_kind='source' LIMIT 65`);
    const eventAt = Date.parse(source.at ?? "");
    const changed = transition.test(source.title + " " + source.body.slice(0, 1000));
    const years = periods(source.title);
    for (const id of candidates) {
      const n = node.get(id);
      if (
        !n ||
        (!input.tasks && n.kind === "loop") ||
        !isKnowledgeNodeReadable(db, id) ||
        isHistoricalKnowledgeOwner(db, { ...n, id, canonicalFields: {} }, 0)
      )
        continue;
      const anchors = cueTerms(n.title);
      const exact = shared(anchors, termsInTitle).length;
      const subject = shared(anchors, terms).length;
      let best: { score: number; match: ReconciliationMatch } | undefined;
      for (const c of claims.all(id)) {
        const direct = !!linked.get(id)?.has(c.id);
        const open =
          c.modality === "question" || c.epistemic_status !== "asserted" || signals.test(c.text);
        if (!open && !changed) continue;
        // The document timestamp can be much later than the event. Treat
        // it as a ranking signal only, particularly for corrections.
        const contemporaneous =
          eventAt >= (c.valid_from ?? -Infinity) && eventAt < (c.valid_until ?? Infinity);
        const scope = periods(n.title);
        if (!direct && years.size && scope.size && ![...scope].some((y) => years.has(y))) continue;
        const claimTerms = cueTerms(c.text);
        const identifiers = claimTerms.filter(referenceCode);
        const matchedCode = identifiers.some((t) => terms.has(t));
        // Silence about a reference is different from naming another one.
        // Surface a narrowly scoped title match for inspection on an already
        // admitted source. Never let it reserve work or bypass the worth gate.
        const missingCode = !direct && identifiers.length > 0 && !matchedCode;
        if (
          missingCode &&
          ((!changed && !response.test(source.body)) ||
            suppliedCode ||
            !open ||
            exact < 2 ||
            exact !== title.length ||
            !title.every((t) => claimTerms.includes(t)))
        )
          continue;
        const common = shared(claimTerms, terms);
        const code = common.some((t) => t.length >= 5 && /\d/.test(t));
        const sameSubject =
          (open && matchedCode && termsInTitle.size === 1) ||
          exact >= 2 ||
          (subject >= 2 && common.length >= 2) ||
          common.length >= 4 ||
          (code && common.length >= 2);
        if (!direct && !sameSubject) continue;
        if (!direct && !open && ((!code && exact < 2) || common.length < 2)) continue;
        const sources = support.all(id, c.id);
        if (
          sources.length > 64 ||
          sources.some(
            (s) =>
              s.target_id === input.id ||
              !s.source_id ||
              isBrainExcludedSource(input.excluded, s.source_id),
          )
        )
          continue;
        const score =
          (missingCode ? -100 : 0) +
          Number(contemporaneous) +
          Number(direct) * 20 +
          Number(open) * 10 +
          Number(code) * 4 +
          exact * 2 +
          common.length;
        if (!best || best.score < score)
          best = {
            score,
            match: {
              nodeId: id,
              claimId: c.id,
              revision: n.revision,
              kind: n.kind,
              reason: missingCode
                ? "possible_reply"
                : direct
                  ? "linked_evidence"
                  : open
                    ? "open_question"
                    : "subject_update",
            },
          };
      }
      if (best) matches.push(best);
    }
    return matches
      .sort((a, b) => b.score - a.score || a.match.nodeId.localeCompare(b.match.nodeId))
      .slice(0, 4)
      .map(({ match }) => match);
  })();
}
