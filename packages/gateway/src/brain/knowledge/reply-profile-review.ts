// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceTypeOf } from "@omnesis/types";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import { earlierReplyWriter, MAX_EARLIER_REPLIES, type EarlierReply } from "./earlier-replies.js";
import { messageReplies } from "./message-replies.js";
import { originalHeader } from "./reply-links.js";
import {
  consumeReplyProfile,
  refreshReplyProfile,
  type ReplyProfileChange,
} from "./reply-profile-change.js";
import { matchWorldChanges } from "./world-routing.js";
import type Database from "better-sqlite3";

type Db = Database.Database;
export interface ReplyProfileReview {
  change: ReplyProfileChange;
  generation: number;
  replies: (EarlierReply & { node: string; claim: string; source: string })[];
}

// Stop at the index before opening any document. This is a one-time
// acceleration for recent decisions, not a catch-up scan of the archive.
const RECENT_GATES = 128;
const MAX_PROBES = 8;
const GATES = `
  SELECT g.*,d.source_id AS source FROM (
    SELECT subject_id AS id,input_revision AS revision,reviewed_at AS reviewed,reconsider_at AS due
    FROM knowledge_discovery_coverage INDEXED BY knowledge_coverage_organization
    WHERE phase='organization' AND policy_version=? AND status='gated' AND reviewed_at<=?
    ORDER BY reviewed_at DESC,subject_id DESC LIMIT ?
  ) g CROSS JOIN documents d ON d.id=g.id WHERE g.due IS NOT 0`;

// A thread may lead to several claims. Only a current citation of the
// particular parent can authorize accelerating the ordinary review.
function linkedClaim(db: Db) {
  return db.prepare<[string, string, string, string, string, string], { revision: number }>(
    `SELECT n.revision FROM knowledge_dependencies k
     CROSS JOIN knowledge_claims c ON c.node_id=k.node_id AND c.id=k.claim_id
     CROSS JOIN knowledge_nodes n ON n.id=k.node_id
     WHERE k.node_id=? AND k.claim_id=? AND k.ref=? AND k.input_version_json=json_quote(?)
       AND (k.relation='supports' OR
         (k.relation='context' AND c.modality='question' AND c.epistemic_status='unsupported'))
       AND n.kind='wiki' AND n.validity='current'
       AND json_extract(n.fields_json, '$.withdrawn') IS NOT 1
       AND NOT EXISTS (SELECT 1 FROM knowledge_discovery_targets t
         WHERE t.source_id=? AND t.source_revision=? AND t.node_id=k.node_id)`,
  );
}

/** Read worker. Only open eligible envelopes from the changed source type.
 * Require the ordinary router to agree, including its permission cuts. */
export function selectReplyProfileReview(
  db: Db,
  change: ReplyProfileChange,
  excluded: readonly string[],
): ReplyProfileReview {
  return db.transaction(() => {
    const result: ReplyProfileReview = {
      change,
      generation: decisionPayloadErasureGeneration(db),
      replies: [],
    };
    if (isBrainExcludedSource(excluded, change.sourceType)) return result;
    const recent = db
      .prepare<
        [string, number, number],
        { id: string; revision: string; reviewed: number; due: number | null; source: string }
      >(GATES)
      .all(KNOWLEDGE_DISCOVERY_POLICY, change.through, RECENT_GATES);
    const header = originalHeader(db, excluded);
    const cited = db.prepare<[string]>(
      "SELECT 1 FROM knowledge_dependencies WHERE target_kind='source' AND target_id=? LIMIT 1",
    );
    const linked = linkedClaim(db);
    let probes = 0;
    for (const { source, id, revision, reviewed, due } of recent) {
      if (sourceTypeOf(source) !== change.sourceType || isBrainExcludedSource(excluded, source))
        continue;
      if (probes++ >= MAX_PROBES) break;
      if (header(id)?.revision !== revision) continue;
      const parent = messageReplies(db, source, id, undefined, {}).find(
        (p) => p.direction === "outbound",
      )?.documentId;
      if (!parent || !cited.get(parent)) continue;
      const parentRevision = header(parent)?.revision;
      if (!parentRevision) continue;
      const match = matchWorldChanges(db, { id, revision, excluded, tasks: false }).find(
        (m) =>
          m.kind === "wiki" &&
          m.reason === "linked_evidence" &&
          linked.get(m.nodeId, m.claimId, "source:" + parent, parentRevision, id, revision),
      );
      if (!match) continue;
      result.replies.push({
        node: match.nodeId,
        claim: match.claimId,
        pageRevision: match.revision,
        via: "profile",
        source,
        id,
        revision,
        parent,
        parentRevision,
        reviewed,
        due,
      });
      if (result.replies.length === MAX_EARLIER_REPLIES) break;
    }
    return result;
  })();
}

/** Background writer. Consume exactly the observed declaration even if no
 * match survives. Never create work or change a verdict at publication. */
export function reconsiderReplyProfile(
  db: Db,
  proposal: ReplyProfileReview,
  excluded: readonly string[],
) {
  const { change, replies, generation } = proposal;
  if (replies.length > MAX_EARLIER_REPLIES) throw new Error("Oversized reply profile review");
  db.transaction(() => {
    if (!replies.length || generation !== decisionPayloadErasureGeneration(db)) {
      consumeReplyProfile(db, change.id, change.token);
      return;
    }
    const linked = linkedClaim(db);
    const current = [];
    for (const r of replies) {
      if (
        r.via !== "profile" ||
        sourceTypeOf(r.source) !== change.sourceType ||
        isBrainExcludedSource(excluded, r.source)
      )
        continue;
      const page = linked.get(
        r.node,
        r.claim,
        "source:" + r.parent,
        r.parentRevision,
        r.id,
        r.revision,
      );
      if (!page) continue;
      if (page.revision === r.pageRevision) current.push(r);
      else if (refreshReplyProfile(db, change.id, change.token)) return;
    }
    if (!consumeReplyProfile(db, change.id, change.token) || !current.length) return;
    const apply = earlierReplyWriter(db, excluded);
    for (const r of current) apply(r.node, r, r.source);
  })();
}
