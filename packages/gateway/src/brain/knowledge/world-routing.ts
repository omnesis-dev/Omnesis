// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { corroboratedReply } from "./reply-counterpart.js";
import { compareRoutedValues, routingTransition as transition } from "./routing-values.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { cueKey, isRoutingReference, routingReferences, routingTerms } from "./cue-index.js";
import { isKnowledgeNodeReadable } from "./storage-fence.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { routingLinks } from "./routing-links.js";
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

interface RankedMatch {
  priority: number;
  score: number;
  match: ReconciliationMatch;
  /** A bare reference needs a single readable evidence set. */
  reliesOn?: string;
  exactCurrentSubject?: boolean;
}

function byRelevance(a: RankedMatch, b: RankedMatch): number {
  return (
    b.priority - a.priority || b.score - a.score || a.match.nodeId.localeCompare(b.match.nodeId)
  );
}

interface ClaimRow {
  id: string;
  text: string;
  modality: string;
  epistemic_status: string;
  valid_from: number | null;
  valid_until: number | null;
}

// Use Unicode word edges. ASCII boundaries miss a trailing accented
// character and admit fragments inside words in other scripts.
const signals =
  /(?<!\p{L})(?:await(?:ing|s)?|pending|expected|unconfirmed|scheduled|proposed|planned|unknown|unresolved|unclear|not yet|no evidence|does not establish|remains? open|en attente|à confirmer|pendientes?|ausstehend|in attesa)(?!\p{L})|待确认|待確認|保留中/iu;
// A reply with no identifier can suggest a read. Require a concise outcome
// or corroboration across independent signals. A pronoun, "still", or the
// same two words in the subject cannot by itself schedule any work.
function replySignals(body: string) {
  const changed = transition.test(body);
  const uncertain =
    /(?<!\p{L})(?:outstanding|unresolved|pending|uncertain|unconfirmed|not yet|waiting for|no longer|to follow|provisional|unchanged|en attente|in attesa|pendiente|ausstehend|missing|unable)(?!\p{L})/iu.test(
      body,
    );
  const attributed =
    /(?<!\p{L})(?:from|told|says|sent|message|wrote|called|texted|reported|confirmed by|según|selon|laut)(?!\p{L})/iu.test(
      body,
    );
  const score =
    Number(changed) +
    Number(uncertain) +
    Number(
      /(?<!\p{L})(?:receipt|reply|acknowledged|thank you|thanks|decision|update|checked|tested|noted|received|acknowledge|merci|gracias|grazie|danke)(?!\p{L})/iu.test(
        body,
      ),
    ) +
    Number(
      /(?<!\p{L})(?:i|we|my|our|me|je|nous|yo|nosotros|io|noi|ich|wir)(?!\p{L})/iu.test(body),
    ) +
    Number(
      /(?<!\p{L})(?:still|stays?|same|remains?|carry on|instead|now|original|toujours|désormais|ancora|todavía|weiterhin)(?!\p{L})/iu.test(
        body,
      ),
    ) +
    Number(/(?<!\p{L})(?:i|we)['’](?:ve|ll|re|m)(?!\p{L})/iu.test(body));
  return {
    changed,
    strong: score >= 2 || (changed && body.trim().split(/\s+/u, 6).length <= 5),
    uncertain,
    attributed,
  };
}
const shared = (a: string[], b: Set<string>) => a.filter((term) => b.has(term));
const periods = (text: string) =>
  new Set(text.match(/(?<![\p{L}\p{N}])(?<!\p{L}[-_/‐])(?:19|20)\d{2}(?![\p{L}\p{N}])/gu) ?? []);

function routedFieldComparison(body: string, supplied: Set<string>, hasSubjectCode: boolean) {
  if (supplied.size > 1 || body.length > 320) return;
  const refs = routingReferences(body);
  if (!hasSubjectCode && supplied.size !== refs.size) return;
  const [code] = supplied;
  if (refs.size && (!code || refs.size !== 1 || !refs.has(code))) return;
  return compareRoutedValues(code && refs.has(code) ? body.replace(refs.get(code)!, "") : body);
}

/** Candidate generation only. A match can require review but never grants
 * evidence authority, rewrites a claim, or resolves a user-owned task. */
export function matchWorldChanges(db: Db, input: RoutingInput): ReconciliationMatch[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_cues'").get())
    return [];
  return db.transaction(() => {
    const type = db
      .prepare("SELECT 1 FROM pragma_table_info('documents') WHERE name='metadata'")
      .get()
      ? "json_extract(metadata,'$.documentType')"
      : "NULL";
    const source = db
      .prepare<
        [string, string],
        { title: string; body: string; sourceId: string; at: string | null; kind: string | null }
      >(
        `SELECT substr(title,1,4096) title,substr(content,1,4096) body,source_id sourceId,source_created_at at, ${type} kind FROM documents d WHERE id=? AND ${knowledgeSourceRevisionSql()}=?`,
      )
      .get(input.id, input.revision);
    if (
      !source ||
      isCognitionAuthoredDocument(source.sourceId, source.kind) ||
      isBrainExcludedSource(input.excluded, source.sourceId) ||
      !isKnowledgeEvidenceReadable(db, input.id)
    )
      return [];
    // Preserve the direction of an actual reply. Sharing a thread with a
    // source is weaker than replying directly to that source.
    const linked = new Map<string, Map<string, boolean>>();
    type Reference = { node_id: string; claim_id: string };
    const link = (ref: Reference, reply: boolean) => {
      const ids = linked.get(ref.node_id) ?? new Map<string, boolean>();
      ids.set(ref.claim_id, reply || !!ids.get(ref.claim_id));
      linked.set(ref.node_id, ids);
    };
    const parents = new Set<string>();
    const refs = db.prepare<
      [string],
      Reference
    >(`SELECT node_id,claim_id FROM knowledge_dependencies INDEXED BY knowledge_source_support
      WHERE target_kind='source' AND target_id=? AND relation='supports' LIMIT 24`);
    for (const { documentId, reply } of routingLinks(
      db,
      input.id,
      source.sourceId,
      input.excluded,
    )) {
      if (!isKnowledgeEvidenceReadable(db, documentId)) continue;
      if (reply) parents.add(documentId);
      for (const ref of refs.all(documentId)) link(ref, reply);
    }
    // An unanswered question uses its original as context. A direct reply
    // to that exact version can prompt a review without promoting the lead
    // to evidence. Preserve the support slots and bound the additional
    // dependency reads before filtering, even on a heavily cited original.
    if (parents.size) {
      const questions = db.prepare<[string], Reference>(`
        SELECT k.node_id,k.claim_id FROM (
          SELECT node_id,claim_id,target_id,relation,input_version_json FROM knowledge_dependencies
          WHERE target_kind='source' AND target_id=? LIMIT 24
        ) k CROSS JOIN knowledge_claims c ON c.node_id=k.node_id AND c.id=k.claim_id
        CROSS JOIN documents d ON d.id=k.target_id
        WHERE k.relation='context' AND c.modality='question' AND c.epistemic_status='unsupported'
          AND k.input_version_json=json_quote(${knowledgeSourceRevisionSql()})`);
      for (const parent of parents) for (const ref of questions.all(parent)) link(ref, true);
    }
    const title = routingTerms(source.title);
    const replySubject = source.title
      .replace(/^re:\s*/iu, "")
      .trim()
      .toLowerCase();
    const unquoted = source.body
      .split(/^(?:On .+ wrote:|-----Original Message-----)\s*$/imu, 1)[0]!
      .replace(/^[ \t]*>.*$/gmu, "");
    const body = routingTerms(unquoted);
    const terms = new Set([...title, ...body]);
    const termsInTitle = new Set(title);
    const subjectCodes = title.filter(isRoutingReference);
    // Quoted history can contain an older ticket. When the subject
    // identifies a matter, do not force reviews of all the quoted ones.
    const supplied = new Set(subjectCodes.length ? subjectCodes : body.filter(isRoutingReference));
    // One request can have a page, a task and an annotation. A count of
    // index entries cannot tell us how many distinct matters they name.
    const precise = new Set<string>();
    const witnesses = new Map<string, Set<string>>();
    const identityHits = new Set<string>();
    const termLookup = db.prepare<[string], { node_id: string }>(
      "SELECT node_id FROM knowledge_cues WHERE term=? LIMIT 33",
    );
    const votes = new Map<string, number>();
    for (const term of terms) {
      const hits = termLookup.all(cueKey(term));
      // Common terms must not turn a newsletter into an all-library review.
      if (hits.length > 32) continue;
      if (supplied.has(term) && hits.length <= 4 && identityHits.size + hits.length <= 16) {
        precise.add(term);
        for (const hit of hits) identityHits.add(hit.node_id);
      }
      const weight = precise.has(term) ? 4 : termsInTitle.has(term) ? 2 : 1;
      for (const { node_id: id } of hits) votes.set(id, (votes.get(id) ?? 0) + weight);
    }
    const lexical = [...votes]
      .filter(([, n]) => n >= 3)
      .sort(
        (a, b) =>
          Number(identityHits.has(b[0])) - Number(identityHits.has(a[0])) ||
          b[1] - a[1] ||
          a[0].localeCompare(b[0]),
      )
      .slice(0, 16)
      .map(([id]) => id);
    const candidates = new Set([...Array.from(linked.keys()).slice(0, 16), ...lexical]);
    if (!candidates.size) return [];
    const response = replySignals(unquoted);
    // A bare field is useful only with a single coherent identity or a
    // reply to the precise supporting record. Never compare quoted history.
    const plain = unquoted.replace(/“[^”]*”|"[^"]*"|«[^»]*»/gu, "");
    const compare = routedFieldComparison(plain, supplied, subjectCodes.length > 0);
    const matches: RankedMatch[] = [];
    const node = db.prepare<
      [string],
      { kind: KnowledgeNodeKind; title: string; revision: number; ownerId: string | null }
    >(`SELECT kind,title,revision,owner_id AS ownerId FROM knowledge_nodes WHERE id=? AND kind!='root'
      AND COALESCE(json_extract(fields_json,'$.withdrawn'),0)!=1`);
    const claims = db.prepare<
      [string, string],
      ClaimRow
    >(`SELECT id,substr(text,1,768) text,modality,epistemic_status,valid_from,valid_until
      FROM knowledge_claims WHERE node_id=?
      ORDER BY id IN (SELECT value FROM json_each(?)) DESC,
      (modality='question' OR epistemic_status!='asserted') DESC,span_start LIMIT 64`);
    const support = db.prepare<
      [string, string],
      { target_id: string; source_id: string | null }
    >(`SELECT k.target_id,d.source_id FROM knowledge_dependencies k LEFT JOIN documents d ON d.id=k.target_id
      WHERE k.node_id=? AND k.claim_id=? AND k.target_kind='source' LIMIT 65`);
    const readable = new Map<string, boolean>();
    function live(id: string): boolean {
      if (!readable.has(id)) readable.set(id, isKnowledgeEvidenceReadable(db, id));
      return readable.get(id)!;
    }
    const eventAt = Date.parse(source.at ?? "");
    const changed = response.changed || transition.test(source.title);
    const years = periods(source.title);
    const mentionedYears = periods(unquoted);
    for (const id of candidates) {
      const n = node.get(id);
      if (
        !n ||
        (!input.tasks && n.kind === "loop") ||
        !isKnowledgeNodeReadable(db, id) ||
        isHistoricalKnowledgeOwner(db, { ...n, id, canonicalFields: {} }, 0)
      )
        continue;
      const anchors = routingTerms(n.title);
      const exactSubject = n.title.trim().toLowerCase() === replySubject;
      const exact = shared(anchors, termsInTitle).length;
      const subject = shared(anchors, terms).length;
      const anchorCodes = anchors.filter(isRoutingReference);
      const scope = periods(n.title);
      // A reply may target a fact deep in a page with many open questions.
      // Give its structural matches first refusal inside the bounded scan.
      const start = matches.length;
      let echo = false;
      const replyCodes = new Set<string>();
      for (const c of claims.all(id, JSON.stringify([...(linked.get(id)?.keys() ?? [])]))) {
        const direct = !!linked.get(id)?.has(c.id);
        const open =
          c.modality === "question" || c.epistemic_status !== "asserted" || signals.test(c.text);
        const reply = !!linked.get(id)?.get(c.id);
        if (!open && !changed && !(compare && (reply || supplied.size))) continue;
        // A late document may correct an earlier event. Preserve a link
        // or matching ticket, but downgrade a text-only match outside
        // the claim interval to a suggestion.
        const contemporaneous =
          (c.valid_from === null || eventAt >= c.valid_from) &&
          (c.valid_until === null || eventAt < c.valid_until);
        const claimTerms = routingTerms(c.text);
        const explicit = claimTerms.filter(isRoutingReference);
        const identifiers = explicit.length ? explicit : anchorCodes;
        const matchedCode = identifiers.some((t) => supplied.has(t));
        const reference = identifiers.find((t) => precise.has(t));
        const preciseCode =
          !!reference && (subjectCodes.length > 0 || changed || response.strong || !!compare);
        // A thread can carry distinct tickets. An explicit reference wins
        // over a topic match, even when two documents share a thread.
        if (identifiers.length && supplied.size && !matchedCode) continue;
        const comparison = reply || reference ? compare?.(c.text) : undefined;
        const field = comparison === "different";
        // Retain other owners of a precise ticket until the ambiguity
        // check below, even if only one has a matching field.
        if (!open && !changed && !comparison && !reference) continue;
        if (!direct && years.size && scope.size && ![...scope].some((y) => years.has(y))) {
          if (!matchedCode || !(changed || field) || ![...scope].some((y) => mentionedYears.has(y)))
            continue;
        }
        const common = shared(claimTerms, terms);
        const sameSubject =
          exact >= 2 ||
          (subject >= 2 && common.length >= 2) ||
          common.length >= 4 ||
          (matchedCode && common.length >= 2);
        if (!direct && !sameSubject && !preciseCode) continue;
        const bodyOverlap = body.filter((t) => claimTerms.includes(t));
        const advisory =
          !direct &&
          !matchedCode &&
          (identifiers.length > 0 || !contemporaneous || bodyOverlap.length < 2);
        if (advisory) {
          if (exact < 2 || exact !== title.length || !title.every((t) => claimTerms.includes(t)))
            continue;
          const repeatedSubject = bodyOverlap.filter((t) => termsInTitle.has(t)).length;
          if (
            !response.strong &&
            !(response.uncertain && repeatedSubject > 0) &&
            !(response.attributed && repeatedSubject > 0 && bodyOverlap.length >= 2)
          )
            continue;
        } else if (
          !direct &&
          !open &&
          !preciseCode &&
          ((!matchedCode && exact < 2) || common.length < 2)
        )
          continue;
        const sources = support.all(id, c.id);
        if (
          sources.length > 64 ||
          sources.some(
            (s) =>
              s.target_id === input.id ||
              !s.source_id ||
              isBrainExcludedSource(input.excluded, s.source_id) ||
              !live(s.target_id),
          )
        )
          continue;
        if (preciseCode && reference) {
          const evidence = witnesses.get(reference) ?? new Set<string>();
          // Distinct claims on the same node can share this backing set.
          // With no source, never coalesce independent owners by accident.
          evidence.add(
            JSON.stringify(
              sources.length ? [...new Set(sources.map((s) => s.target_id))].sort() : { id },
            ),
          );
          witnesses.set(reference, evidence);
        }
        if (!open && comparison === "same") echo = true;
        if (field && reply && !supplied.size) for (const code of identifiers) replyCodes.add(code);
        if (!open && !changed && !field) continue;
        // A field comparison alone cannot disambiguate a reused reference.
        const needsUniqueOwner = field ? !reply : !direct && !sameSubject;
        // A long subject can contribute dozens of common terms. Keep
        // identity and direct links strictly ahead of lexical similarity.
        const candidate: RankedMatch = {
          ...(needsUniqueOwner && reference ? { reliesOn: reference } : {}),
          exactCurrentSubject: advisory && contemporaneous && exactSubject,
          priority:
            (field ? 4 : 0) +
            (direct ? 4 : matchedCode ? (explicit.length ? 3 : 2) : advisory ? 0 : 1),
          score: Number(contemporaneous) + Number(open) * 10 + exact * 2 + common.length,
          match: {
            nodeId: id,
            claimId: c.id,
            revision: n.revision,
            kind: n.kind,
            reason: advisory
              ? "possible_reply"
              : direct
                ? "linked_evidence"
                : open
                  ? "open_question"
                  : "subject_update",
          },
        };
        matches.push(candidate);
      }
      // A repeated fee is not news for the unrelated open questions on
      // its page. Nor can a bare reply choose between two named records.
      if (!changed && (echo || replyCodes.size > 1)) matches.length = start;
    }
    matches.sort(byRelevance);
    // Preserve the original breadth cap, then admit a few other affected
    // claims on each chosen page. Multiple related claims cost one review.
    // Never let several weak suggestions on one page crowd out a stronger
    // owner, and never select an ambiguous ticket by lexical tie-break.
    const owners = new Map<string, ReconciliationMatch[]>();
    const hints = new Map<string, RankedMatch>();
    const priority = new Map<string, number>();
    for (const candidate of matches) {
      const { match, reliesOn } = candidate;
      if (reliesOn && witnesses.get(reliesOn)?.size !== 1) continue;
      const page = owners.get(match.nodeId);
      if (match.reason === "possible_reply") {
        if (!page && !hints.has(match.nodeId)) hints.set(match.nodeId, candidate);
        continue;
      }
      if (page) {
        // An explicit ticket on one claim outranks a reference inherited
        // from the page heading. Keep peers at the strongest tier only.
        if (page.length < 4 && priority.get(match.nodeId) === candidate.priority) page.push(match);
      } else if (owners.size < 4) {
        owners.set(match.nodeId, [match]);
        priority.set(match.nodeId, candidate.priority);
      }
    }
    const [first, second] = hints.values();
    if (owners.size < 4 && first && first.score !== second?.score)
      owners.set(first.match.nodeId, [first.match]);
    if (!owners.size && first && !supplied.size) {
      const tied = matches.filter((m) => m.score === first.score);
      if (tied.every((m) => m.exactCurrentSubject)) {
        const hint = corroboratedReply(
          db,
          input.id,
          eventAt,
          tied.map((m) => m.match),
        );
        if (hint) return [hint];
      }
    }
    return [...owners.values()].flat();
  })();
}
