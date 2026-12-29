// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { boundedOriginalHeaderSql, isCognitionAuthoredDocument } from "../cognition-authored.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { originalVisibilityClause } from "./storage-source-fence.js";
import { prepareMessageParents } from "./message-replies.js";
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

/** Both a resolved link and a newly published message profile can expose a
 * parent without changing either document's revision. Only identifiers
 * cross the reader boundary. Unresolved graph edges still consume a slot. */
function ticket(read: ReplyRead | undefined, id: string, parent: string | null): string | null {
  const targets = read
    ?.all(id, LINK_WINDOW)
    .flatMap((row) => (row.target_doc_id === null ? [] : [row.target_doc_id]));
  return parent || targets?.length ? JSON.stringify([parent, targets ?? []]) : null;
}

export function replyTicket(
  db: Database.Database,
  id: string,
  excluded: readonly string[] = [],
): string | null {
  // One seed and its entire thread always fit within the shared budget.
  return ticket(replyRead(db), id, prepareMessageParents(db, excluded)(id) ?? null);
}

export function replyTicketsCurrent(
  db: Database.Database,
  ids: readonly string[],
  expected?: ReadonlyMap<string, string>,
): boolean {
  const read = replyRead(db);
  const resolve = prepareMessageParents(db);
  return ids.every((id) => {
    const parent = resolve(id);
    return parent !== undefined && ticket(read, id, parent) === (expected?.get(id) ?? null);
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
      SELECT node_id,claim_id,target_id,relation,input_version_json FROM knowledge_dependencies
      WHERE target_kind='source' AND target_id=? LIMIT 24
    ) k CROSS JOIN knowledge_claims c ON c.node_id=k.node_id AND c.id=k.claim_id
    CROSS JOIN documents d ON d.id=k.target_id
    WHERE k.relation='context' AND c.modality='question' AND c.epistemic_status='unsupported'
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
          WHERE name IN ('knowledge_source_support','knowledge_discovery_coverage')`,
        )
        .pluck()
        .get() !== 2 ||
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
