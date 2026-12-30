// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { knowledgeLookup } from "./read-lookups.js";
import { knowledgeSourceRevisionSql } from "./source-revision.js";
import { proofPolicyCurrentSql } from "./proof-policy.js";
import type Database from "better-sqlite3";

/**
 * A record is hidden only when it is itself gone or being erased. Losing an
 * ancestor, a deleted source or a deleted owner it cited, makes a record stale
 * for review, never hidden.
 */
const HIDDEN_RECORD_CONDITION = `
  n.id IS NULL OR t.id IS NOT NULL
  OR EXISTS (SELECT 1 FROM knowledge_cascade_jobs j
             WHERE j.kind='purge' AND j.target_kind='node' AND j.target_id=a.id)`;

/**
 * An observation attached to a deleted loop is erased with it, so it is hidden
 * from the moment the loop is, before its own physical cascade.
 */
function relatedLoopPrivacyEdges(db: Database.Database, ownerColumn: string): string {
  if (
    !knowledgeLookup(
      db,
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='observation_related_loops'",
    ).get()
  )
    return "";
  return `UNION SELECT brl.loop_id FROM observation_related_loops brl
    WHERE brl.observation_id=${ownerColumn}
      AND (EXISTS (SELECT 1 FROM knowledge_nodes known_loop WHERE known_loop.id=brl.loop_id)
        OR EXISTS (SELECT 1 FROM knowledge_node_tombstones tomb_loop WHERE tomb_loop.id=brl.loop_id))`;
}

/**
 * A correlated owner fence, applied before LIMIT so hidden rows cannot swallow
 * a serving page. The ID expression is a trusted SQL column supplied by stores.
 * Owners without a knowledge mirror retain their existing serving rules.
 */
export function knowledgeOwnerReadPredicate(db: Database.Database, idColumn: string): string {
  if (
    !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='knowledge_nodes'").get()
  )
    return "1";
  return `NOT EXISTS (
    WITH records(id) AS (
      SELECT ${idColumn}
        WHERE EXISTS (SELECT 1 FROM knowledge_nodes known WHERE known.id=${idColumn})
           OR EXISTS (SELECT 1 FROM knowledge_node_tombstones tomb WHERE tomb.id=${idColumn})
      ${relatedLoopPrivacyEdges(db, idColumn)}
    )
    SELECT 1 FROM records a
      LEFT JOIN knowledge_nodes n ON n.id=a.id
      LEFT JOIN knowledge_node_tombstones t ON t.id=a.id
      WHERE ${HIDDEN_RECORD_CONDITION}
  )`;
}

export function isKnowledgeOwnerReadable(db: Database.Database, id: string): boolean {
  return !!db
    .prepare<[string], { readable: number }>(
      `SELECT ${knowledgeOwnerReadPredicate(db, "candidate.id")} AS readable
       FROM (SELECT ? AS id) candidate`,
    )
    .get(id)?.readable;
}

/**
 * The recursive steps from a node to the dependencies it currently reads
 * through, each with the version it observed. A claim selector narrows a node to
 * that claim's dependencies, and a selected claim also reads its enclosing
 * claim. `carried` names a leading column every step passes on unchanged.
 */
function ancestorSteps(table: string, carried?: string, followProof = false): string {
  const lead = carried ? `a.${carried},` : "";
  // Keep even an unused alternative in the ordinary erasure and version
  // walk. An unresolved correction only travels through selected support.
  const chosen = followProof
    ? `(a.chosen AND d.relation='supports' AND NOT EXISTS (
    SELECT 1 FROM knowledge_claims branch WHERE branch.node_id=d.node_id AND branch.id=d.claim_id
    AND branch.support_logic='any' AND json_array_length(branch.witness_refs_json)>0
    AND d.ref NOT IN (SELECT value FROM json_each(branch.witness_refs_json))
  )),`
    : "";
  return `UNION
      SELECT ${lead}${chosen}d.target_kind,d.target_id,
        CASE WHEN instr(d.ref,'#claim:')>0 THEN 'claim' WHEN instr(d.ref,'#field:')>0 THEN 'field' ELSE NULL END,
        CASE WHEN instr(d.ref,'#claim:')>0 THEN substr(d.ref,instr(d.ref,'#claim:')+7) WHEN instr(d.ref,'#field:')>0 THEN substr(d.ref,instr(d.ref,'#field:')+7) ELSE NULL END,
        d.input_version_json,0
      FROM knowledge_dependencies d JOIN ${table} a ON a.kind='node' AND d.node_id=a.id
      WHERE d.relation!='context' AND (a.selector_kind IS NULL OR (a.selector_kind='claim' AND d.claim_id=a.selector_id))
      UNION
      SELECT ${lead}${followProof ? "a.chosen," : ""}'node',a.id,'claim',c.parent_id,NULL,1
      FROM ${table} a JOIN knowledge_claims c ON c.node_id=a.id AND c.id=a.selector_id
      JOIN knowledge_nodes context_node ON context_node.id=a.id
      WHERE a.kind='node' AND a.selector_kind='claim' AND c.parent_id IS NOT NULL
        AND context_node.kind IN ('wiki','root','loop','doc_annotation','person_annotation')`;
}

/** One node's current ancestors. Binds: node id, selector kind, selector id. */
const CURRENT_ANCESTORS_CTE = `current_ancestors(kind,id,selector_kind,selector_id,observed_version,context_parent) AS (
      SELECT 'node', ?, ?, ?, NULL,0 ${ancestorSteps("current_ancestors")}
    )`;

/** Joins that let the stale conditions read a current ancestor `a`. */
const STALE_ANCESTOR_JOINS = `
        LEFT JOIN documents doc ON a.kind='source' AND doc.id=a.id
        LEFT JOIN knowledge_source_revisions tombstone ON a.kind='source' AND tombstone.document_id=a.id AND tombstone.deleted=1
        LEFT JOIN knowledge_nodes n ON a.kind='node' AND n.id=a.id
        LEFT JOIN knowledge_claims c ON a.kind='node' AND a.selector_kind='claim' AND c.node_id=a.id AND c.id=a.selector_id`;

const OWNER_UPDATE_PENDING = `EXISTS(SELECT 1 FROM knowledge_owner_changes o WHERE o.owner_id=a.id AND o.operation IN ('update','review'))`;

/**
 * A current ancestor that changed since the node observed it: a source document
 * whose revision moved or which is gone, a claim or node that changed meaning or
 * was deleted, a claim that is itself stale, or an owner with an update not yet
 * mirrored.
 */
const CHANGED_ANCESTOR_CONDITION = `(a.kind='source' AND (doc.id IS NULL OR tombstone.document_id IS NOT NULL OR ${knowledgeSourceRevisionSql("doc")} IS NOT json_extract(a.observed_version,'$')))
          OR (a.kind='node' AND a.selector_kind='claim' AND (c.id IS NULL OR c.verification='stale' OR (a.context_parent=1 AND (c.verification!='verified' OR c.epistemic_status!='asserted' OR NOT ${proofPolicyCurrentSql("mixed")})) OR (a.observed_version IS NOT NULL AND c.meaning_revision IS NOT json_extract(a.observed_version,'$'))))
          OR (a.kind='node' AND a.selector_kind IS NOT 'claim' AND a.observed_version IS NOT NULL AND n.meaning_revision IS NOT json_extract(a.observed_version,'$'))
          OR (a.kind='node' AND n.id IS NULL)
          OR (a.kind='node' AND ${OWNER_UPDATE_PENDING})`;

/** A whole node stored stale: it makes every node that reads it stale, except itself. */
const STORED_STALE_ANCESTOR_CONDITION = `(a.kind='node' AND a.selector_kind IS NULL AND n.validity='stale')`;

/** Binds: the candidate node's id, which is never stale on account of its own validity. */
const STALE_ANCESTOR_CONDITION = `${CHANGED_ANCESTOR_CONDITION}
          OR (${STORED_STALE_ANCESTOR_CONDITION} AND n.id!=?)`;

/** Whether the node a trusted SQL column names is hidden; a missing node is. */
function hiddenNodeSql(db: Database.Database, idColumn: string): string {
  return `EXISTS (
      WITH records(id) AS (SELECT ${idColumn} ${relatedLoopPrivacyEdges(db, idColumn)})
      SELECT 1 FROM records a LEFT JOIN knowledge_nodes n ON n.id=a.id
        LEFT JOIN knowledge_node_tombstones t ON t.id=a.id
        WHERE ${HIDDEN_RECORD_CONDITION})`;
}

/**
 * Whether one node is hidden (itself deleted or being erased) and whether it is
 * stale: a current ancestor, scoped to the selected claim or field, changed or
 * was deleted since the node observed it.
 */
export function knowledgeNodeFence(
  db: Database.Database,
  id: string,
  selector?: { kind: "claim" | "field"; id: string },
): { hidden: boolean; stale: boolean } {
  const result = knowledgeLookup<
    [string, string, string | null, string | null, string],
    { hidden: number; stale: number }
  >(
    db,
    `
    WITH RECURSIVE candidate(id) AS (SELECT ?),
    ${CURRENT_ANCESTORS_CTE} SELECT
      (SELECT ${hiddenNodeSql(db, "candidate.id")} FROM candidate) AS hidden,
      EXISTS(SELECT 1 FROM current_ancestors a ${STALE_ANCESTOR_JOINS}
        WHERE ${STALE_ANCESTOR_CONDITION})
 AS stale
  `,
  ).get(id, id, selector?.kind ?? null, selector?.id ?? null, id)!;
  return { hidden: !!result.hidden, stale: !!result.stale };
}

/** A node, or one claim or field of it, whose fence is asked for. */
export interface KnowledgeFenceTarget {
  id: string;
  selector?: { kind: "claim" | "field"; id: string };
}

// Page hints can be omitted. A full read or review must always run the
// complete walk, including on a wiki with many generations of ancestors.
const PAGE_HINT_ANCESTORS = 4096;

/**
 * {@link knowledgeNodeFence} for each target, in order, read in one statement.
 * Each distinct ancestor is judged once however many targets reach it, so the
 * claims of one page, or a list of pages, cost one pass over what they cite.
 */
export function knowledgeNodeFences(
  db: Database.Database,
  targets: readonly KnowledgeFenceTarget[],
  mode?: "page-hint" | { allowHint: (id: string, claim: string | null) => boolean },
): Array<{ hidden: boolean; stale: boolean }> {
  if (targets.length === 0) return [];
  // A truncated walk proves nothing about any member of its batch. Mark
  // the entire batch hidden if SQLite admits the extra sentinel row.
  const bounded = mode !== undefined;
  const guard = typeof mode === "object" ? mode.allowHint : undefined;
  const cap = bounded ? `LIMIT ${PAGE_HINT_ANCESTORS + 1}` : "";
  const overflow = bounded
    ? `EXISTS(SELECT 1 FROM reached LIMIT 1 OFFSET ${PAGE_HINT_ANCESTORS}) OR`
    : "";
  // Group only selected support paths. The entire graph above the limit
  // stays hidden, so a truncated path can never authorize a highlight.
  const routed = guard
    ? `, support_paths AS MATERIALIZED (
        SELECT target,json_group_array(json_array(id,selector_id)) paths
        FROM reached WHERE chosen AND kind='node' AND selector_kind IS NOT 'field'
        GROUP BY target
      )`
    : "";
  return knowledgeLookup<[string], { hidden: number; stale: number; paths?: string | null }>(
    db,
    `
    WITH RECURSIVE
    wanted(target,node_id,selector_kind,selector_id) AS MATERIALIZED (
      SELECT key,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?)
    ),
    reached(target,${guard ? "chosen," : ""}kind,id,selector_kind,selector_id,observed_version,context_parent) AS MATERIALIZED (
      SELECT target,${guard ? "1," : ""}'node',node_id,selector_kind,selector_id,NULL,0 FROM wanted ${ancestorSteps("reached", "target", !!guard)}
      ${cap}
    ),
    judged AS MATERIALIZED (
      SELECT a.*,
        COALESCE(${CHANGED_ANCESTOR_CONDITION},0) AS changed,
        COALESCE(${STORED_STALE_ANCESTOR_CONDITION},0) AS stored_stale
      FROM (SELECT DISTINCT kind,id,selector_kind,selector_id,observed_version,context_parent FROM reached) a
        ${STALE_ANCESTOR_JOINS}
    ),
    stale(target) AS MATERIALIZED (
      SELECT r.target FROM judged j JOIN reached r ON r.id=j.id AND r.kind=j.kind
        AND r.context_parent=j.context_parent AND r.selector_kind IS j.selector_kind
        AND r.selector_id IS j.selector_id AND r.observed_version IS j.observed_version
      JOIN wanted w ON w.target=r.target
      WHERE j.changed OR (j.stored_stale AND r.id!=w.node_id)
    )
    ${routed}
    SELECT ${overflow} ${hiddenNodeSql(db, "w.node_id")} AS hidden,
      w.target IN (SELECT target FROM stale) AS stale ${guard ? ",support_paths.paths" : ""}
    FROM wanted w ${guard ? "LEFT JOIN support_paths ON support_paths.target=w.target" : ""}
    ORDER BY w.target`,
  )
    .all(
      JSON.stringify(
        targets.map(({ id, selector }) => [id, selector?.kind ?? null, selector?.id ?? null]),
      ),
    )
    .map(({ hidden, stale, paths }) => {
      if (!guard || hidden || stale || !paths) return { hidden: !!hidden, stale: !!stale };
      const checks = JSON.parse(paths) as [string, string | null][];
      return {
        hidden: false,
        stale: checks.length > 64 || checks.some(([id, claim]) => !guard(id, claim)),
      };
    });
}

export type KnowledgeStaleAncestorCause =
  "source_changed" | "source_deleted" | "node_changed" | "owner_changed";

/**
 * The current ancestors that make a node stale, by the same rule as
 * {@link knowledgeNodeFence}: sources first, then knowledge nodes, each once,
 * with the number found before the limit.
 */
export function knowledgeNodeStaleAncestors(
  db: Database.Database,
  id: string,
  limit: number,
): {
  total: number;
  items: Array<{ kind: "source" | "node"; id: string; cause: KnowledgeStaleAncestorCause }>;
} {
  const rows = db
    .prepare<
      [string, null, null, string, number],
      { kind: "source" | "node"; id: string; cause: KnowledgeStaleAncestorCause; total: number }
    >(
      `
    WITH RECURSIVE ${CURRENT_ANCESTORS_CTE},
    stale(kind,id,cause) AS (
      SELECT a.kind,a.id,
        CASE
          WHEN a.kind='source' AND (doc.id IS NULL OR tombstone.document_id IS NOT NULL) THEN 'source_deleted'
          WHEN a.kind='source' THEN 'source_changed'
          WHEN ${OWNER_UPDATE_PENDING} THEN 'owner_changed'
          ELSE 'node_changed'
        END
      FROM current_ancestors a ${STALE_ANCESTOR_JOINS}
      WHERE ${STALE_ANCESTOR_CONDITION}
    )
    SELECT kind,id,MIN(cause) AS cause,COUNT(*) OVER () AS total FROM stale
    GROUP BY kind,id ORDER BY kind='node',id LIMIT ?`,
    )
    .all(id, null, null, id, limit);
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((row) => ({ kind: row.kind, id: row.id, cause: row.cause })),
  };
}

/**
 * Not hidden, by the same rule as {@link knowledgeNodeFence}, without walking
 * the node's ancestors for staleness, which readability never depends on.
 */
export function isKnowledgeNodeReadable(db: Database.Database, id: string): boolean {
  return !knowledgeLookup<[string], { hidden: number }>(
    db,
    `SELECT ${hiddenNodeSql(db, "candidate.id")} AS hidden FROM (SELECT ? AS id) candidate`,
  ).get(id)!.hidden;
}
