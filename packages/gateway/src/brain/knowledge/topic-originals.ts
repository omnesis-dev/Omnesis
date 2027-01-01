// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { MAX_AUTO_READ_BYTES, storedDocumentBytesSql } from "../cognition-authored.js";
import { unresolvedAnswerRoute } from "./cue-index.js";
import { joinedKnowledgeSourceRevisionSql } from "./source-revision.js";
import { focusClaimGroups } from "./document-context-focus.js";
import { resolveKnowledgeDocumentAlias, unwithdrawnNodeSql } from "./document-context.js";
import { knowledgeLookup } from "./read-lookups.js";
import { proofPolicyCurrentSql } from "./proof-policy.js";
import { knowledgeDocumentsReadable } from "./retrieval-fence.js";
import type Database from "better-sqlite3";

export interface TopicRoute {
  nodeId: string;
  revision: number;
  sources: string[];
  strong: string[];
}

function topicPage(
  db: Database.Database,
  from: string,
  expected?: { nodeId: string; revision: number },
) {
  const roots = db
    .prepare<[string], { node_id: string }>(
      `SELECT node_id FROM knowledge_dependencies INDEXED BY knowledge_source_support
       WHERE target_kind='source' AND target_id=? AND relation='supports' LIMIT 2`,
    )
    .all(from);
  if (roots.length !== 1) return;
  const nodeId = roots[0]!.node_id;
  if (expected && nodeId !== expected.nodeId) return;
  const row = db
    .prepare<[string], { revision: number }>(
      `
    SELECT n.revision FROM knowledge_nodes n WHERE n.id=? AND n.kind='wiki'
      AND n.validity='current' AND ${unwithdrawnNodeSql}
      AND NOT EXISTS (SELECT 1 FROM knowledge_cue_pending p WHERE p.node_id=n.id)`,
    )
    .get(nodeId);
  if (!row || (expected && row.revision !== expected.revision)) return;
  // Bound the whole subject before checking visibility. No recursive
  // placement, dated or attributed claim, shared or partial evidence.
  const pairs = db
    .prepare<[string], { id: string; doc: string; ok: number }>(
      `SELECT c.id,d.target_id AS doc, (
         c.verification='verified' AND ${proofPolicyCurrentSql("contextual")}
         AND c.parent_id IS NULL AND c.valid_from IS NULL AND c.valid_until IS NULL
         AND c.attribution IS NULL AND c.epistemic_status='asserted' AND c.modality='observation'
         AND d.target_kind='source' AND d.relation='supports' AND d.ref='source:'||d.target_id
       ) AS ok
       FROM knowledge_claims c LEFT JOIN knowledge_dependencies d ON d.node_id=c.node_id AND d.claim_id=c.id
       WHERE c.node_id=? LIMIT 25`,
    )
    .all(nodeId);
  if (pairs.length < 2 || pairs.length > 24 || pairs.some((p) => !p.ok)) return;
  const byClaim = new Map(pairs.map((p) => [p.id, p.doc]));
  const sources = [...byClaim.values()];
  if (
    byClaim.size !== pairs.length ||
    new Set(sources).size !== pairs.length ||
    !sources.includes(from)
  )
    return;
  // A fresh correction can precede the next wiki review. Do not let
  // the old statement push it out of the result. Count superseded
  // generations against the cap as well, so long histories are a
  // reason to use the original ranking, never to scan the backlog.
  const challenges = db
    .prepare<[string], { claim_id: string; source_id: string; live: number }>(
      `SELECT h.claim_id,h.source_id, (coalesce(r.deleted,0)=0 AND
      h.source_revision=${joinedKnowledgeSourceRevisionSql()}) AS live
    FROM knowledge_routing_hints h INDEXED BY knowledge_answer_routes
    LEFT JOIN documents d ON d.id=h.source_id
    LEFT JOIN knowledge_source_revisions r ON r.document_id=h.source_id
    WHERE h.node_id=? AND ${unresolvedAnswerRoute} LIMIT 25`,
    )
    .all(nodeId);
  if (
    challenges.length > 24 ||
    challenges.some((h) => h.live && byClaim.get(h.claim_id) !== h.source_id)
  )
    return;
  const documentId = resolveKnowledgeDocumentAlias(db, "wiki:" + nodeId);
  // A readable stale mirror is fine for a deliberate owner read. Never
  // use it to replace a search hit without the owner's intervention.
  if (
    !documentId ||
    !db
      .prepare<[string]>(
        `
    SELECT 1 FROM documents WHERE id=?
    AND CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.extra.knowledgeValidity')='current' END
    `,
      )
      .get(documentId) ||
    !knowledgeDocumentsReadable(db, [{ documentId }], "page-hint")[0]
  )
    return;
  return { nodeId, revision: row.revision, sources, byClaim };
}

function fits(db: Database.Database, id: string) {
  return knowledgeLookup<[string, number]>(
    db,
    `SELECT 1 FROM documents WHERE id=? AND ${storedDocumentBytesSql}<=?`,
  ).get(id, MAX_AUTO_READ_BYTES);
}

/** Check before opening the new record and again before delivery. */
export function topicCurrent(
  db: Database.Database,
  from: string,
  nodeId: string,
  revision: number,
  candidate: string,
) {
  // Metadata can grow without changing the revision used for the proof.
  return db.transaction(() => {
    const page = topicPage(db, from, { nodeId, revision });
    return (
      !!page && candidate !== from && page.sources.includes(candidate) && !!fits(db, candidate)
    );
  })();
}

/** Only the first search hit can suggest a subject. Match a different
 * claim on that page independently against the original question. The page
 * and its claims never reach the reader or earn any citation rights. */
export function topicRoute(
  db: Database.Database,
  from: string,
  question: string,
  at: number,
  check?: () => void,
): TopicRoute | undefined {
  check?.();
  const page = topicPage(db, from);
  if (!page) return;
  const { nodeId, revision, sources, byClaim } = page;
  check?.();
  const focus = focusClaimGroups(db, nodeId, question, at, 6, false, 1, check);
  const matches = focus.ids.map((id) => byClaim.get(id)!);
  if (!matches.includes(from)) return;
  // Do not trade a readable search hit for a guaranteed retry. The
  // fetch port still applies the cap to the actual document it opens.
  const strong = focus.multiple
    .map((id) => byClaim.get(id)!)
    .filter((id) => id !== from && fits(db, id));
  if (!strong.length) return;
  return { nodeId, revision, sources, strong };
}
