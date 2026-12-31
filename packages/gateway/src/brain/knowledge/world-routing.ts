// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { isDeclaredMessage } from "./message-replies.js";
import { shortReplyText } from "./reply-content.js";
import { corroboratedReply } from "./reply-counterpart.js";
import { routedFieldComparison, routingTransition as transition } from "./routing-values.js";
import { isHistoricalKnowledgeOwner } from "./owner-maintenance.js";
import { knowledgeCueLookup, isRoutingReference, routingTerms } from "./cue-index.js";
import { isKnowledgeNodeReadable } from "./storage-fence.js";
import { isKnowledgeEvidenceReadable } from "./storage-source-fence.js";
import { replyQuestions, replySupports, type DeferredQuestion } from "./reply-links.js";
import { followUp } from "./reply-follow-up.js";
import { routingLinks } from "./routing-links.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import type { KnowledgeNodeKind } from "./types.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
const CANDIDATE_WINDOW = 16;
const MAX_OWNERS = 4;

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
  followUp?: DeferredQuestion;
  /** Only a complete rendered reply depends on the source's message declaration. */
  declared?: boolean;
  reason: "linked_evidence" | "open_question" | "subject_update" | "possible_reply";
}

interface RankedMatch {
  priority: number;
  score: number;
  directQuestion: boolean;
  match: ReconciliationMatch;
  /** A bare reference needs a single readable evidence set. */
  reliesOn?: string;
  exactCurrentSubject?: boolean;
}

function byRelevance(a: RankedMatch, b: RankedMatch): number {
  return (
    b.priority - a.priority ||
    b.score - a.score ||
    Number(b.directQuestion) - Number(a.directQuestion) ||
    a.match.nodeId.localeCompare(b.match.nodeId)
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
/** Includes a provisional statement, even when the page asserts it
 * accurately. A later reply can settle what was pending at the time. */
export function unresolvedForRouting(text: string, modality: string, epistemicStatus: string) {
  return modality === "question" || epistemicStatus !== "asserted" || signals.test(text);
}

/** Show the same phrase the router tests, in the author's original wording. */
export function provisionalWording(text: string): string | undefined {
  return signals.exec(text)?.[0];
}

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

/** Candidate generation only. A match can require review but never grants
 * evidence authority, rewrites a claim, or resolves a user-owned task. */
export function matchWorldChanges(
  db: Db,
  input: RoutingInput,
  observeDeclaration?: (declared: boolean) => void,
): ReconciliationMatch[] {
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
        {
          title: string;
          body: string;
          bytes: number;
          sourceId: string;
          at: string | null;
          kind: string | null;
        }
      >(
        `SELECT substr(title,1,4096) title,substr(content,1,4096) body,octet_length(content) bytes,source_id sourceId,source_created_at at, ${type} kind FROM documents d WHERE id=? AND ${knowledgeSourceRevisionSql()}=?`,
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
    type Link = "neighbor" | "reply" | "question";
    const linked = new Map<string, Map<string, Link>>();
    type Reference = { node_id: string; claim_id: string };
    const link = (ref: Reference, kind: Link) => {
      const ids = linked.get(ref.node_id) ?? new Map<string, Link>();
      if (kind !== "neighbor" || !ids.has(ref.claim_id)) ids.set(ref.claim_id, kind);
      linked.set(ref.node_id, ids);
    };
    const parents = new Set<string>();
    const refs = replySupports(db);
    const { linked: related, parent: messageParent } = routingLinks(
      db,
      input.id,
      source.sourceId,
      input.excluded,
    );
    for (const { documentId, reply } of related) {
      if (!isKnowledgeEvidenceReadable(db, documentId)) continue;
      if (reply) parents.add(documentId);
      for (const ref of refs.all(documentId)) link(ref, reply ? "reply" : "neighbor");
    }
    const questionOwners = new Set<string>();
    if (parents.size) {
      const questions = replyQuestions(db);
      for (const parent of parents) {
        for (const ref of questions.all(parent)) {
          link(ref, "question");
          questionOwners.add(ref.node_id);
        }
      }
    }
    const title = routingTerms(source.title);
    const replySubject = source.title
      .replace(/^re:\s*/iu, "")
      .trim()
      .toLowerCase();
    // Do not turn a cut prefix into an apparent one-word decision.
    const replyBody =
      source.body.startsWith("# ") && Buffer.byteLength(source.body) === source.bytes
        ? shortReplyText(source.title, source.body)
        : undefined;
    const declared = replyBody ? isDeclaredMessage(db, input.id) : undefined;
    if (declared !== undefined) observeDeclaration?.(declared);
    const text = declared && replyBody ? replyBody : source.body;
    const unquoted = text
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
    const termLookup = knowledgeCueLookup(db);
    const votes = new Map<string, number>();
    for (const term of terms) {
      const hits = termLookup(term);
      // Common terms must not turn a newsletter into an all-library review.
      if (hits.length > 32) continue;
      if (supplied.has(term) && hits.length <= 4 && identityHits.size + hits.length <= 16) {
        precise.add(term);
        for (const id of hits) identityHits.add(id);
      }
      const weight = precise.has(term) ? 4 : termsInTitle.has(term) ? 2 : 1;
      for (const id of hits) votes.set(id, (votes.get(id) ?? 0) + weight);
    }
    const lexical = [...votes]
      .filter(([, n]) => n >= 3)
      .sort(
        (a, b) =>
          Number(identityHits.has(b[0])) - Number(identityHits.has(a[0])) ||
          b[1] - a[1] ||
          a[0].localeCompare(b[0]),
      )
      .slice(0, CANDIDATE_WINDOW)
      .map(([id]) => id);
    const candidates = new Set([
      ...Array.from(linked.keys()).slice(0, CANDIDATE_WINDOW),
      ...lexical,
    ]);
    // A terse reply often leaves the lexical window empty. Spend spare
    // capacity on explicit questions without displacing either shortlist.
    const limit = Math.min(candidates.size + MAX_OWNERS, 2 * CANDIDATE_WINDOW);
    for (const id of questionOwners) {
      if (candidates.size >= limit) break;
      candidates.add(id);
    }
    // A lexical hit can fail a scope check or produce only an advisory
    // hint. Neither should hide an independently established deferral.
    const previousQuestion = () =>
      !messageParent?.opening || linked.size || supplied.size
        ? []
        : followUp(db, input.id, messageParent, input.excluded);
    if (!candidates.size) return previousQuestion();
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
      let replyEcho = false;
      const replyChanges: RankedMatch[] = [];
      const replyCodes = new Set<string>();
      for (const c of claims.all(id, JSON.stringify([...(linked.get(id)?.keys() ?? [])]))) {
        const relation = linked.get(id)?.get(c.id);
        const direct = relation !== undefined;
        const open = unresolvedForRouting(c.text, c.modality, c.epistemic_status);
        const reply = relation === "reply" || relation === "question";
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
        if (!open && comparison === "same") {
          echo = true;
          // The direct link index samples only the first 24 claims. The
          // matching value may occur later on the very same document.
          if (reply || sources.some((s) => parents.has(s.target_id))) replyEcho = true;
        }
        if (field && reply && !supplied.size) for (const code of identifiers) replyCodes.add(code);
        if (!open && !changed && !field) continue;
        // A field comparison alone cannot disambiguate a reused reference.
        const needsUniqueOwner = field ? !reply : !direct && !sameSubject;
        // A long subject can contribute dozens of common terms. Keep
        // identity and direct links strictly ahead of lexical similarity.
        const candidate: RankedMatch = {
          ...(needsUniqueOwner && reference ? { reliesOn: reference } : {}),
          exactCurrentSubject: advisory && contemporaneous && exactSubject,
          directQuestion: relation === "question",
          priority:
            (field ? 4 : 0) +
            (direct ? 4 : matchedCode ? (explicit.length ? 3 : 2) : advisory ? 0 : 1),
          score: Number(contemporaneous) + Number(open) * 10 + exact * 2 + common.length,
          match: {
            nodeId: id,
            claimId: c.id,
            revision: n.revision,
            kind: n.kind,
            ...(declared !== undefined && { declared }),
            reason: advisory
              ? "possible_reply"
              : direct
                ? "linked_evidence"
                : open
                  ? "open_question"
                  : "subject_update",
          },
        };
        if (reply && field) replyChanges.push(candidate);
        matches.push(candidate);
      }
      // A repeated fee is not news for the unrelated open questions on
      // its page. Nor can a bare reply choose between two named records.
      if (!changed && (echo || replyCodes.size > 1)) {
        matches.length = start;
        // A direct reply can correct one price to the amount independently
        // quoted for another item. Only keep the unambiguous target. A repeat
        // of a field on the original itself still cancels the whole match.
        if (echo && !replyEcho && replyCodes.size <= 1 && replyChanges.length === 1)
          matches.push(replyChanges[0]!);
      }
    }
    if (!matches.length) return previousQuestion();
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
      } else if (owners.size < MAX_OWNERS) {
        owners.set(match.nodeId, [match]);
        priority.set(match.nodeId, candidate.priority);
      }
    }
    if (!owners.size) {
      const deferred = previousQuestion();
      if (deferred.length) return deferred;
    }
    const [first, second] = hints.values();
    if (owners.size < MAX_OWNERS && first && first.score !== second?.score)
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
