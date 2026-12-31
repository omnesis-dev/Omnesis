// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeLookup } from "./read-lookups.js";
import {
  isKnowledgeNodeReadable,
  knowledgeNodeFence,
  knowledgeNodeFences,
} from "./storage-fence.js";
import type Database from "better-sqlite3";
import type {
  KnowledgeChange,
  KnowledgeClaim,
  KnowledgeDependency,
  KnowledgeNode,
} from "./types.js";

type Db = Database.Database;
export interface KnowledgeNodeRow {
  id: string;
  kind: KnowledgeNode["kind"];
  owner_id: string | null;
  title: string;
  markdown: string;
  plain_text: string;
  revision: number;
  meaning_revision: number;
  meaning_hash: string;
  validity: KnowledgeNode["validity"];
  metadata_json: string;
  fields_json: string;
  created_at: number;
  updated_at: number;
}
export function readKnowledgeNodeRow(db: Db, id: string): KnowledgeNodeRow | undefined {
  return knowledgeLookup<[string], KnowledgeNodeRow>(
    db,
    "SELECT * FROM knowledge_nodes WHERE id=?",
  ).get(id);
}
// Reading a selector or route needs the stored header, never the body.
// Like readKnowledgeNodeRow this is internal. Check readability at the
// appropriate scope before using it.
type KnowledgeHeader = Pick<
  KnowledgeNodeRow,
  "id" | "kind" | "title" | "meaning_revision" | "validity" | "fields_json"
>;
export function readKnowledgeHeaderRow(db: Db, id: string) {
  return knowledgeLookup<[string], KnowledgeHeader>(
    db,
    "SELECT id,kind,title,meaning_revision,validity,fields_json FROM knowledge_nodes WHERE id=?",
  ).get(id);
}
function nodeFromRow(row: KnowledgeNodeRow): KnowledgeNode {
  return {
    id: row.id,
    kind: row.kind,
    ownerId: row.owner_id,
    title: row.title,
    markdown: row.markdown,
    plainText: row.plain_text,
    revision: row.revision,
    meaningRevision: row.meaning_revision,
    validity: row.validity,
    metadata: JSON.parse(row.metadata_json) as KnowledgeNode["metadata"],
    canonicalFields: JSON.parse(row.fields_json) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function visibleRow<T extends Pick<KnowledgeNodeRow, "id" | "validity">>(
  db: Db,
  row: T | undefined,
): T | null {
  if (!row) return null;
  const fence = knowledgeNodeFence(db, row.id);
  if (fence.hidden) return null;
  return fence.stale ? { ...row, validity: "stale" } : row;
}
export function getKnowledgeNode(db: Db, id: string): KnowledgeNode | null {
  const row = visibleRow(db, readKnowledgeNodeRow(db, id));
  return row ? nodeFromRow(row) : null;
}
export function getKnowledgePageRoute(db: Db, id: string) {
  const row = visibleRow(db, readKnowledgeHeaderRow(db, id));
  if (
    !row ||
    row.kind !== "wiki" ||
    row.validity !== "current" ||
    JSON.parse(row.fields_json).withdrawn
  )
    return null;
  return { ref: "wiki:" + row.id, title: row.title };
}
/**
 * A readable node without its effective validity, for callers that read its
 * content, identity or revision. Judging validity walks everything the node
 * cites, which none of those depend on.
 */
export function getKnowledgeNodeContent(
  db: Db,
  id: string,
): Omit<KnowledgeNode, "validity"> | null {
  const row = readKnowledgeNodeRow(db, id);
  if (!row || !isKnowledgeNodeReadable(db, id)) return null;
  const { validity: _stored, ...content } = nodeFromRow(row);
  return content;
}
interface KnowledgeListOptions {
  kind?: KnowledgeNode["kind"];
  afterId?: string;
  limit?: number;
  excludeLoops?: boolean;
}
type KnowledgeDirectoryEntry = Pick<
  KnowledgeNode,
  "id" | "kind" | "title" | "revision" | "validity" | "ownerId" | "meaningRevision"
>;

export function listKnowledgeDirectory(db: Db, options: KnowledgeListOptions = {}) {
  return listVisibleRows<KnowledgeDirectoryEntry>(
    db,
    options,
    "id,kind,title,revision,validity,owner_id AS ownerId,meaning_revision AS meaningRevision",
  );
}
export function listKnowledgeNodes(db: Db, options: KnowledgeListOptions = {}): KnowledgeNode[] {
  return listVisibleRows<KnowledgeNodeRow>(db, options, "*").map(nodeFromRow);
}
function listVisibleRows<T extends Pick<KnowledgeNodeRow, "id" | "validity">>(
  db: Db,
  options: KnowledgeListOptions,
  columns: string,
): T[] {
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const result: T[] = [];
  let after = options.afterId ?? "";
  // Named outright when given, so SQLite reads that kind through its index
  // instead of every node in the graph.
  const kind = options.kind ? "kind=? AND " : "";
  const statement = db.prepare<unknown[], T>(
    `SELECT ${columns} FROM knowledge_nodes WHERE ${kind}(?=0 OR kind!='loop') AND id>? ORDER BY id LIMIT ?`,
  );
  while (result.length < limit) {
    const rows = statement.all(
      ...(options.kind ? [options.kind] : []),
      Number(options.excludeLoops === true),
      after,
      limit - result.length,
    );
    if (!rows.length) break;
    const fences = knowledgeNodeFences(db, rows);
    for (const [index, row] of rows.entries()) {
      after = row.id;
      const fence = fences[index]!;
      if (!fence.hidden) result.push(fence.stale ? { ...row, validity: "stale" } : row);
    }
  }
  return result;
}
export function getKnowledgeClaims(db: Db, nodeId: string): KnowledgeClaim[] {
  if (!isKnowledgeNodeReadable(db, nodeId)) return [];
  const claims = readStoredKnowledgeClaims(db, nodeId, getKnowledgeDependencies(db, nodeId));
  const fences = knowledgeNodeFences(
    db,
    claims.map((claim) => ({ id: nodeId, selector: { kind: "claim", id: claim.id } })),
  );
  return claims.map((claim, index) =>
    fences[index]!.stale ? { ...claim, verification: "stale" } : claim,
  );
}
/**
 * A node's claims with the verification last recorded for each. A claim whose
 * support has moved since still reads as recorded, so a caller judges its fence.
 */
export function readStoredKnowledgeClaims(
  db: Db,
  nodeId: string,
  dependencies: readonly KnowledgeDependency[],
): KnowledgeClaim[] {
  const refs = new Map<string, string[]>();
  for (const { claimId, ref } of dependencies) {
    const known = refs.get(claimId);
    if (known) known.push(ref);
    else refs.set(claimId, [ref]);
  }
  const rows = knowledgeLookup<
    [string],
    {
      id: string;
      node_id: string;
      text: string;
      parent_id: string | null;
      span_start: number;
      span_end: number;
      support_logic: KnowledgeClaim["supportLogic"];
      attribution: string | null;
      modality: KnowledgeClaim["modality"];
      epistemic_status: KnowledgeClaim["epistemicStatus"];
      verification: KnowledgeClaim["verification"];
      verifier: string | null;
      fingerprint: string;
      witness_refs_json: string;
      meaning_revision: number;
      valid_from: number | null;
      valid_until: number | null;
    }
  >(db, "SELECT * FROM knowledge_claims WHERE node_id=? ORDER BY span_start").all(nodeId);
  return rows.map((r) => ({
    id: r.id,
    meaningRevision: r.meaning_revision,
    nodeId: r.node_id,
    text: r.text,
    parentId: r.parent_id,
    start: r.span_start,
    end: r.span_end,
    refs: refs.get(r.id) ?? [],
    supportLogic: r.support_logic,
    attribution: r.attribution,
    modality: r.modality,
    epistemicStatus: r.epistemic_status,
    verification: r.verification,
    verifier: r.verifier,
    fingerprint: r.fingerprint,
    witnessRefs: JSON.parse(r.witness_refs_json),
    validFrom: r.valid_from,
    validUntil: r.valid_until,
  }));
}
export function getKnowledgeDependencies(db: Db, nodeId: string): KnowledgeDependency[] {
  return knowledgeLookup<
    [string],
    {
      node_id: string;
      claim_id: string;
      ref: string;
      target_id: string;
      target_kind: "source" | "node";
      relation: KnowledgeDependency["relation"];
      input_version_json: string;
    }
  >(db, "SELECT * FROM knowledge_dependencies WHERE node_id=? ORDER BY claim_id,ref")
    .all(nodeId)
    .map((r) => ({
      nodeId: r.node_id,
      claimId: r.claim_id,
      ref: r.ref,
      targetId: r.target_id,
      targetKind: r.target_kind,
      relation: r.relation,
      inputVersion: JSON.parse(r.input_version_json) as string | number,
    }));
}
export function listKnowledgeChanges(
  db: Db,
  options: { afterSeq?: number; limit?: number } = {},
): KnowledgeChange[] {
  return db
    .prepare<
      [number, number],
      {
        seq: number;
        kind: KnowledgeChange["kind"];
        entity_id: string;
        revision: string;
        at: number;
      }
    >("SELECT * FROM knowledge_changes WHERE seq>? ORDER BY seq LIMIT ?")
    .all(options.afterSeq ?? 0, Math.max(1, Math.min(1000, options.limit ?? 100)))
    .map((r) => ({
      seq: r.seq,
      kind: r.kind,
      entityId: r.entity_id,
      revision: r.revision,
      at: r.at,
    }));
}
/** Only acknowledge a contiguous prefix once its durable downstream work exists. */
export function ackKnowledgeChanges(db: Db, throughSeq: number): void {
  db.prepare("DELETE FROM knowledge_changes WHERE seq<=?").run(throughSeq);
}
export function appendKnowledgeChange(db: Db, change: Omit<KnowledgeChange, "seq">): void {
  db.prepare("INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES(?,?,?,?)").run(
    change.kind,
    change.entityId,
    change.revision,
    change.at,
  );
}
