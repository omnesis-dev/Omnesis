// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { excludedDocumentIds } from "../source-exclusion.js";
import {
  advanceRouteReview,
  pendingRouteReview,
  queueRouteReview,
  routeSlice,
  routeVersions,
  ROUTE_PAGE_SIZE,
  type RouteKey,
  type RoutePage,
  type RouteReview,
  type RouteVersions,
} from "./route-pages.js";
import { prepareKnowledgeEvidenceRevision } from "./storage-source-fence.js";
import { KnowledgeStorageError, type SaveKnowledgeNodeInput } from "./types.js";
import type Database from "better-sqlite3";

export const routeReasons = [
  "different_scope",
  "earlier_state",
  "already_reflected",
  "insufficient_evidence",
] as const;
export type RouteReason = (typeof routeReasons)[number];
export interface RouteExplanation {
  sourceId: string;
  claimId: string;
  reason: RouteReason;
}
export interface RouteRead extends RouteExplanation {
  sourceRevision: string;
}

interface Pair {
  disposition: "defer" | "preserve" | "revise" | null;
  status: "pending" | "unchanged" | "changed" | "skipped" | "deferred";
  present: number;
  disputed: number;
  cited: number;
}

const witnessed = `EXISTS(SELECT 1 FROM knowledge_dependencies d
        WHERE d.node_id=h.node_id AND d.claim_id=h.claim_id AND d.target_kind='source'
          AND d.target_id=h.source_id AND d.relation='supports'
          AND json_extract(d.input_version_json,'$')=h.source_revision
          AND (c.support_logic='all' OR EXISTS (
            SELECT 1 FROM json_each(c.witness_refs_json) w WHERE w.value=d.ref)))`;

// Keep word boundaries, case and internal punctuation (codes, decimals,
// negatives). Only spacing and a single declarative sentence stop can vary.
function spaced(text: string) {
  const spaces = [9, 10, 11, 12, 13, 160, 8239, 12288]; // ASCII whitespace, NBSPs, ideographic space
  return `trim(${spaces.reduce((sql, code) => `replace(${sql},char(${code}),' ')`, text)})`;
}

function statement(column: "prior" | "revised") {
  return `CASE WHEN substr(${column},-1) IN ('.','!','。','！')
    THEN rtrim(substr(${column},1,length(${column})-1)) ELSE ${column} END`;
}

/** A reference or context edit advances meaning_revision too. Compare
 * the statement itself on an explicit review, just as on the answer path.
 * Each step halves runs of spaces within this one matched pair. Missing,
 * NUL-containing or oversized history leaves the challenge open. */
export function routedStatementReplacedSql(mode: "current" | "bound") {
  const incoming = mode === "current";
  const collapsed = "instr(prior,'  ')=0 AND instr(revised,'  ')=0";
  return `(SELECT CASE WHEN octet_length(old.claims_json)<=262144 THEN
      (SELECT (WITH RECURSIVE pair(prior,revised) AS (
         SELECT ${spaced("json_extract(value,'$.text')")},${spaced(incoming ? "c.text" : "?")}
         UNION ALL
         SELECT replace(prior,'  ',' '),replace(revised,'  ',' ') FROM pair WHERE NOT (${collapsed}))
       SELECT ${statement("prior")} <> ${statement("revised")} FROM pair
       WHERE ${collapsed} AND instr(prior,char(0))=0 AND instr(revised,char(0))=0)
       FROM json_each(old.claims_json)
       WHERE json_extract(value,'$.id')=${incoming ? "h.claim_id" : "?"} LIMIT 1) END
    FROM knowledge_revisions old WHERE old.node_id=${incoming ? "h.node_id" : "?"}
      AND old.revision=${incoming ? "coalesce(h.result_revision,h.node_revision)" : "?"})`;
}

const stillRelevant = `CASE
  WHEN coalesce(h.result_revision,h.node_revision)>=c.meaning_revision THEN 1
  ELSE ${routedStatementReplacedSql("current")} IS NOT 1 END`;

/** Older assertions require an explicit review of the same statement.
 * Committing a later edit must not move a sibling's historical challenge. */
export function reviewableRouteSql(at: "discovery" | "offer"): string {
  const page = at === "discovery" ? "n.revision" : "?";
  return `coalesce(h.result_revision,h.node_revision)<=${page}
    AND ((h.disposition IS NULL AND h.node_revision>=c.meaning_revision)
      OR ((h.disposition IS NULL OR h.disposition='defer' OR h.basis='source_cited')
         AND EXISTS(
        SELECT 1 FROM knowledge_work w WHERE w.batch_id=? AND w.reason='review'
          AND w.status='batched' AND w.subject_kind='node' AND w.subject_id=h.node_id)
        AND NOT ${witnessed} AND ${stillRelevant}))`;
}

/** The page and its dependencies have already changed. Check eligibility
 * against the original claim outcome and the exact source key. Replays skip
 * any pair already written at this revision. */
function projectOutcome(db: Database.Database, review: RouteReview) {
  const read = db.prepare<
    [string, string, string, string, string, string, number, number, number],
    Pair
  >(
    `SELECT h.disposition,o.status,
      c.id IS NOT NULL present,c.epistemic_status='disputed' disputed,
      ${witnessed} cited
    FROM knowledge_routing_hints h
    CROSS JOIN knowledge_claim_outcomes o ON o.batch_id=? AND o.node_id=h.node_id
      AND o.input_fingerprint=? AND o.claim_id=h.claim_id
    LEFT JOIN knowledge_claims c ON c.node_id=h.node_id AND c.id=h.claim_id
    WHERE h.source_id=? AND h.source_revision=? AND h.node_id=? AND h.claim_id=?
      AND coalesce(h.result_revision,h.node_revision)<?
      AND ((h.disposition IS NULL AND h.node_revision>=o.input_claim_revision)
        OR (? AND (h.disposition IS NULL OR h.disposition='defer' OR h.basis='source_cited')
          AND ((h.disposition='defer' AND h.result_revision>=o.input_claim_revision) OR ?)))`,
  );
  return (key: RouteKey, note?: RouteRead, restricted = false) => {
    const row = read.get(
      review.batchId,
      review.inputFingerprint,
      key.sourceId,
      key.sourceRevision,
      review.nodeId,
      key.claimId,
      review.revision,
      Number(review.review),
      Number(!!note),
    );
    if (!row || row.status === "skipped" || row.status === "deferred") return;
    if (row.status === "pending") {
      // A partial edit carries the unanswered pair to the next frontier.
      if (row.disposition === null && !note)
        return { nodeRevision: review.revision, disposition: null, basis: null, result: null };
      return;
    }
    if (note && (row.status !== "unchanged" || row.disputed || row.cited))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Give reasons only for reviewed unchanged claims without new support or a dispute",
      );
    // Nothing new was learned. A missed or truncated offer cannot revoke
    // a deferral, even when the next explicit review omits this pair.
    if (
      row.disposition === "defer" &&
      row.status === "unchanged" &&
      !note &&
      !row.disputed &&
      (!row.cited || restricted) &&
      row.present
    )
      return;
    // A source that became unavailable in the gap between slices cannot
    // settle an assertion. Keep the check bound to the accepted edit.
    const [disposition, basis] = !row.present
      ? ["retire", "claim_removed"]
      : row.disputed
        ? ["conflict", "marked_disputed"]
        : row.cited && !restricted
          ? [row.status === "changed" ? "revise" : "preserve", "source_cited"]
          : note
            ? [note.reason === "insufficient_evidence" ? "defer" : "preserve", note.reason]
            : ["defer", row.status === "changed" ? "unattributed_change" : "unexplained_review"];
    return { nodeRevision: review.revision - 1, disposition, basis, result: review.revision };
  };
}

function applyOutcomes(db: Database.Database, review: RouteReview) {
  const project = projectOutcome(db, review);
  const update = db.prepare(`UPDATE knowledge_routing_hints
    SET node_revision=?,disposition=?,basis=?,result_revision=?
    WHERE source_id=? AND source_revision=? AND node_id=? AND claim_id=?`);
  return (key: RouteKey, note?: RouteRead, restricted = false) => {
    const outcome = project(key, note, restricted);
    if (outcome)
      update.run(
        outcome.nodeRevision,
        outcome.disposition,
        outcome.basis,
        outcome.result,
        key.sourceId,
        key.sourceRevision,
        review.nodeId,
        key.claimId,
      );
    else if (note)
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Explain a current offered pair and include its claim in reviewedClaimIds",
      );
  };
}

/** Explicit explanations are part of the original transaction and never
 * delegated to a later writer. Bound the remaining automatic work by raw
 * pair count, including on a replay of a source with a different shortlist. */
export function recordRouteOutcomes(
  db: Database.Database,
  input: SaveKnowledgeNodeInput,
  revision: number,
  offered?: RouteVersions,
) {
  const maintenance = input.maintenance;
  if (!maintenance) return;
  const { batchId, inputFingerprint, routeReads = [] } = maintenance;
  if (
    !routeReads.length &&
    !db.prepare("SELECT 1 FROM knowledge_discovery_targets WHERE node_id=? LIMIT 1").get(input.id)
  )
    return;
  const review: RouteReview = {
    nodeId: input.id,
    batchId,
    inputFingerprint,
    revision,
    review: !!db
      .prepare(
        `SELECT 1 FROM knowledge_work WHERE batch_id=? AND reason='review'
      AND status='batched' AND subject_kind='node' AND subject_id=?`,
      )
      .get(batchId, input.id),
  };
  const versions = offered ?? routeVersions(db, review);
  const apply = applyOutcomes(db, review);
  const notes = new Set<string>();
  for (const note of routeReads) {
    const id = JSON.stringify([note.sourceId, note.claimId]);
    if (notes.size >= 16 || notes.has(id) || !routeReasons.includes(note.reason))
      throw new KnowledgeStorageError(
        "claim_invalid",
        "Use one explanation for each offered reconciliation pair",
      );
    notes.add(id);
    if (versions["source:" + note.sourceId] !== note.sourceRevision)
      throw new KnowledgeStorageError(
        "revision_conflict",
        "Read the current routed source before explaining a review",
      );
    apply(note, note);
  }
  const { keys, next } = routeSlice(db, input.id, versions, ROUTE_PAGE_SIZE - notes.size);
  for (const key of keys) apply(key);
  if (next) queueRouteReview(db, { ...review, cursor: next });
}

/** One transaction per writer call. A duplicate delivery, a concurrent
 * writer or a purge can only discard a stale page, never skip ahead. */
export function continueRouteOutcomes(
  db: Database.Database,
  page: RoutePage,
  excluded: readonly string[],
) {
  return db.transaction(() => {
    if (!labFeatureEnabled(db, "brain")) return false;
    if (!advanceRouteReview(db, page)) return true;
    const apply = applyOutcomes(db, page.pending);
    const blocked = excludedDocumentIds(
      db,
      excluded,
      page.keys.map((key) => key.sourceId),
    );
    const readable = new Map<string, boolean>();
    const sourceRevision = prepareKnowledgeEvidenceRevision(db);
    for (const key of page.keys) {
      const source = key.sourceId;
      if (!readable.has(source))
        readable.set(source, !blocked.has(source) && sourceRevision(source) === key.sourceRevision);
      apply(key, undefined, !readable.get(source));
    }
    return true;
  })();
}

/** An offline copy discards work. Project the exact effects still pending
 * on its input, before reconstructing negative checks in the destination. */
export function restoringRouteOutcomes(db: Database.Database, nodeId: string) {
  const pending = pendingRouteReview(db, nodeId);
  if (!pending) return;
  const versions = routeVersions(db, pending);
  const project = projectOutcome(db, pending);
  return (key: RouteKey) => {
    if (versions["source:" + key.sourceId] !== key.sourceRevision) return;
    return project(key);
  };
}
