// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { originalVisibilityClause } from "./storage-source-fence.js";
import { prepareMessageParents, type MessageParent } from "./message-replies.js";
import { joinedKnowledgeSourceRevisionSql, knowledgeSourceRevisionSql } from "./source-revision.js";
import type Database from "better-sqlite3";

export const LINK_WINDOW = 12;
type ReplyRead = Database.Statement<[string, number], { target_doc_id: string | null }>;
const replyReads = new WeakMap<Database.Database, ReplyRead>();

export function replyRead(db: Database.Database): ReplyRead | undefined {
  const cached = replyReads.get(db);
  if (cached) return cached;
  // Some replay stores have no graph. Never fall back to scanning a table.
  if (
    db
      .prepare(
        `SELECT COUNT(*) FROM sqlite_schema WHERE type='index' AND
        name IN ('idx_document_links_target_type','idx_document_links_source_type')`,
      )
      .pluck()
      .get() !== 2
  )
    return;
  const read = db.prepare<[string, number], { target_doc_id: string | null }>(
    `SELECT target_doc_id FROM document_links INDEXED BY idx_document_links_source_type
      WHERE source_doc_id=? AND link_type='replies-to' ORDER BY id DESC LIMIT ?`,
  );
  replyReads.set(db, read);
  return read;
}

export interface ReplyTicket {
  parent?: string;
  targets: string[];
  deferred?: DeferredQuestion;
  /** Absent for ordinary text. False means a new declaration could reveal a short reply. */
  declared?: boolean;
}

/** Unresolved graph edges still consume a slot. Never pass message text
 * or the source's metadata to the writer to recheck a match. */
function ticket(
  db: Database.Database,
  read: ReplyRead | undefined,
  id: string,
  parent: MessageParent | null,
  declared?: boolean,
  excluded: readonly string[] = [],
): ReplyTicket | null {
  const targets = read
    ?.all(id, LINK_WINDOW)
    .flatMap((row) => (row.target_doc_id === null ? [] : [row.target_doc_id]));
  return parent || targets?.length || declared !== undefined
    ? {
        parent: parent?.id,
        targets: targets ?? [],
        deferred: deferredQuestion(db, id, parent, excluded),
        declared,
      }
    : null;
}

export function replyTicket(
  db: Database.Database,
  id: string,
  excluded: readonly string[] = [],
  declared?: boolean,
): ReplyTicket | null {
  // One seed and its entire thread always fit within the shared budget.
  const parent = prepareMessageParents(db, excluded)(id) ?? null;
  return ticket(db, replyRead(db), id, parent, declared, excluded);
}

export function replyTicketsCurrent(
  db: Database.Database,
  ids: readonly string[],
  expected?: ReadonlyMap<string, ReplyTicket>,
): boolean {
  const read = replyRead(db);
  const resolve = prepareMessageParents(db);
  return ids.every((id) => {
    const prior = expected?.get(id) ?? null;
    const parent = resolve(id, prior?.declared);
    return (
      parent !== undefined &&
      isDeepStrictEqual(ticket(db, read, id, parent, prior?.declared), prior)
    );
  });
}

type Reference = { node_id: string; claim_id: string };

export function replySupports(db: Database.Database): Database.Statement<[string], Reference> {
  return db.prepare<[string], Reference>(`SELECT node_id,claim_id FROM knowledge_dependencies
    INDEXED BY knowledge_source_support
    WHERE target_kind='source' AND target_id=? AND relation='supports' LIMIT 24`);
}

/** A question uses the exact original as context, never as proof of its
 * answer. Bound these additional reads before filtering for questions. */
export function replyQuestions(db: Database.Database): Database.Statement<[string], Reference> {
  return db.prepare<[string], Reference>(`
    SELECT k.node_id,k.claim_id FROM (
      SELECT node_id,claim_id,target_id,input_version_json FROM knowledge_dependencies
      INDEXED BY knowledge_source_context
      WHERE target_kind='source' AND target_id=? AND relation='context' LIMIT 24
    ) k CROSS JOIN knowledge_claims c ON c.node_id=k.node_id AND c.id=k.claim_id
    CROSS JOIN documents d ON d.id=k.target_id
    WHERE c.modality='question' AND c.epistemic_status='unsupported'
      AND k.input_version_json=json_quote(${knowledgeSourceRevisionSql()})`);
}

export function originalHeader(db: Database.Database, excluded: readonly string[] = []) {
  const removals = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='removed_sources'").get();
  const endpoint = db.prepare<
    [string],
    { source: string; kind: string | null; revision: string }
  >(`SELECT d.source_id AS source,json_extract(d.metadata,'$.documentType') AS kind,
      ${joinedKnowledgeSourceRevisionSql()} AS revision
    FROM documents d LEFT JOIN knowledge_source_revisions r ON r.document_id=d.id
    WHERE d.id=? AND COALESCE(r.deleted,0)=0 AND ${boundedOriginalHeaderSql}${originalVisibilityClause(db)}
    ${removals ? "AND NOT EXISTS(SELECT 1 FROM removed_sources x WHERE x.id=d.source_id)" : ""}`);
  return (id: string) => {
    const row = endpoint.get(id);
    return row &&
      !isBrainExcludedSource(excluded, row.source) &&
      !isCognitionAuthoredDocument(row.source, row.kind)
      ? row
      : null;
  };
}

function prepareReconsideration(db: Database.Database) {
  // Even with the Brain off, a sync page can declare many replies. Probe
  // one key before opening either endpoint or looking up dependencies.
  const tracked = db.prepare<[string]>(
    "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id=? LIMIT 1",
  );
  const supports = replySupports(db);
  const questions = replyQuestions(db);
  const header = originalHeader(db);
  const due = db.prepare(
    `UPDATE knowledge_discovery_coverage SET reconsider_at=0
      WHERE subject_id=? AND input_revision=? AND phase='organization' AND policy_version=?
        AND status='gated' AND reconsider_at IS NOT 0`,
  );
  return (id: string, target: string) => {
    if (!tracked.get(id)) return;
    const read = replyRead(db);
    if (!read) return;
    const linked = () => read.all(id, LINK_WINDOW).some((row) => row.target_doc_id === target);
    if (linked() || (!supports.get(target) && !questions.get(target))) return;
    const current = header(id)?.revision;
    if (!current || !header(target)) return;
    return () => {
      if (linked()) due.run(id, current, KNOWLEDGE_DISCOVERY_POLICY);
    };
  };
}

const reconsiderations = new WeakMap<
  Database.Database,
  ReturnType<typeof prepareReconsideration>
>();

/** Capture before the declaration and apply after it, in the same writer
 * transaction. Only a newly reachable parent can bring a gated reply's
 * deadline forward. Ordinary organization admission checks visibility,
 * current revision and budget when the Brain next runs. */
export function prepareReplyPromotion(db: Database.Database, id: string, target: string) {
  if (id === target) return;
  let prepare = reconsiderations.get(db);
  if (!prepare) {
    if (
      db
        .prepare(
          `SELECT COUNT(*) FROM sqlite_schema
          WHERE name IN ('knowledge_source_support','knowledge_source_context','knowledge_discovery_coverage')`,
        )
        .pluck()
        .get() !== 3 ||
      db
        .prepare(
          "SELECT COUNT(*) FROM pragma_table_info('documents') WHERE name IN ('title','source_id','metadata','content_hash')",
        )
        .pluck()
        .get() !== 4
    )
      return;
    prepare = prepareReconsideration(db);
    reconsiderations.set(db, prepare);
  }
  return prepare(id, target);
}

/** The old review identifies a single question the editor left open
 * after reading the middle message. Include its exact decision and
 * both generations in the gate ticket. Only indexed key checks here,
 * never message text. An independent graph declaration is ambiguous. */
export function deferredQuestion(
  db: Database.Database,
  id: string,
  parent: MessageParent | null | undefined,
  excluded: readonly string[] = [],
) {
  if (!parent?.opening) return;
  const graph = replyRead(db);
  if (!graph) return;
  const header = originalHeader(db, excluded);
  const via = header(parent.id);
  if (!via) return;
  const rows = db
    .prepare<
      [string, string],
      {
        nodeId: string;
        claimId: string;
        revision: number | null;
        reason: string;
        disposition: string | null;
        basis: string | null;
      }
    >(
      `SELECT node_id nodeId,claim_id claimId,result_revision revision,reason,disposition,basis
      FROM knowledge_routing_hints WHERE source_id=? AND source_revision=? LIMIT 2`,
    )
    .all(parent.id, via.revision);
  const prior = rows[0];
  if (
    rows.length !== 1 ||
    !prior ||
    prior.reason !== "linked_evidence" ||
    prior.disposition !== "defer" ||
    prior.basis !== "insufficient_evidence" ||
    prior.revision === null
  )
    return;
  if (graph.get(id, 1) || graph.get(parent.id, 1) || graph.get(parent.opening, 1)) return;
  const inbound = db.prepare(
    "SELECT 1 FROM document_links INDEXED BY idx_document_links_target_type WHERE target_doc_id=? AND link_type='replies-to' LIMIT 1",
  );
  if (inbound.get(id) || inbound.get(parent.id) || inbound.get(parent.opening)) return;
  const opening = header(parent.opening);
  if (!opening) return;
  return {
    nodeId: prior.nodeId,
    claimId: prior.claimId,
    revision: prior.revision,
    via: parent.id,
    viaRevision: via.revision,
    opening: parent.opening,
    openingRevision: opening.revision,
  };
}
export type DeferredQuestion = NonNullable<ReturnType<typeof deferredQuestion>>;
